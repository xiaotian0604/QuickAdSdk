/**
 * AdCore.ts —— SDK 核心初始化与模块装配
 *
 * 【模块职责】
 * SDK 的「心脏」——负责初始化所有子模块并建立它们之间的依赖关系。
 * AdCore 是整个 SDK 启动流程的起点，确保所有模块按正确顺序初始化。
 *
 * 【模块装配顺序（依赖关系决定了顺序）】
 * ```
 * 1. Reporter（依赖 transport）
 * 2. EventBus（无依赖）
 * 3. AppStateGate（前后台门禁）
 * 4. AdInstancePool（依赖 Reporter）
 * 5. Adapter（根据 mock 配置选择 QuickAppAdapter 或 MockAdAdapter）
 * 6. ABExperiment（依赖 Adapter, Reporter）
 * 7. PreloadQueue（依赖 AdInstancePool, AppStateGate）
 * 8. AdScheduler（依赖 Pool, PreloadQueue, ABExperiment, Reporter, AppStateGate）
 * 9. LifecycleManager（依赖 Reporter）
 * 10. LifecycleDecorator（注入 Reporter 引用）
 * ```
 *
 * 【零副作用初始化原则】
 * init() 阶段不发任何广告请求（ABExperiment.fetchConfig 除外，因为这是配置请求）。
 * 所有广告网络请求延迟到 loadAd() 触发时才发出。
 *
 * 【设计原则】
 * - AdCore 负责「组装」，不负责「使用」
 * - 组装完成后，通过 getXxx() 方法对外暴露子模块引用
 * - 上层 AdSDK（门面类）通过 AdCore 获取子模块，组合完成业务操作
 */

import type { AdSlot, SDKInitConfig } from '../types/ad.types';
import type { IAdAdapter } from '../types/adapter.types';
import { Reporter } from '../reporter/Reporter';
import { EventBus } from './EventBus';
import { AdInstancePool } from '../pool/AdInstancePool';
import { PreloadQueue } from '../pool/PreloadQueue';
import { ABExperiment } from './ABExperiment';
import { AdScheduler } from './AdScheduler';
import { LifecycleManager } from '../lifecycle/LifecycleManager';
import { setReporterInstance } from '../lifecycle/LifecycleDecorator';
import { EcpmSorter } from '../strategy/EcpmSorter';
import { createDefaultTransport } from '../network/createDefaultTransport';
import { AppStateGate } from './AppStateGate';

export class AdCore {
  /** SDK 配置 */
  private config!: SDKInitConfig;

  /** 是否已初始化 */
  private initialized = false;

  // ═══════════════════════════════════════════════════════════
  // 子模块实例
  // ═══════════════════════════════════════════════════════════

  private reporter!: Reporter;
  private eventBus!: EventBus;
  private pool!: AdInstancePool;
  private preloadQueue!: PreloadQueue;
  private adapter!: IAdAdapter;
  private abExperiment!: ABExperiment;
  private scheduler!: AdScheduler;
  private lifecycleManager!: LifecycleManager;
  private appStateGate!: AppStateGate;

  /**
   * 初始化 SDK 核心
   *
   * 按依赖顺序初始化所有子模块，建立模块间的引用关系。
   * 此方法应且只应被调用一次。
   *
   * @param config  - SDK 初始化配置
   * @param adapter - 可选的自定义适配器（用于测试时注入 MockAdAdapter）
   */
  async init(config: SDKInitConfig, adapter?: IAdAdapter): Promise<void> {
    if (this.initialized) {
      console.warn('[AdCore] SDK 已初始化，忽略重复调用');
      return;
    }

    this.config = config;

    // ── 1. 初始化基础设施 ─────────────────────────────────────

    // Reporter：上报模块（最先初始化，其他模块都依赖它上报事件）
    this.reporter = new Reporter();
    this.reporter.init(config.reportUrl, config.debug, createDefaultTransport());

    // EventBus：事件总线（无依赖）
    this.eventBus = new EventBus();

    // AppStateGate：前后台门禁
    this.appStateGate = new AppStateGate();

    // ── 2. 初始化广告适配器 ───────────────────────────────────

    // 根据 mock 配置选择适配器
    if (adapter) {
      this.adapter = adapter;
    } else if (config.mock) {
      // 动态导入 MockAdAdapter，避免生产包中包含 mock 代码
      // 注意：在 Rollup Tree-shaking 中，如果 config.mock 恒为 false，
      // 这段代码和 MockAdAdapter 模块都会被移除
      const { MockAdAdapter } = await import('../../mock/MockAdAdapter');
      this.adapter = new MockAdAdapter(config.mockProfile);
    } else {
      const { QuickAppAdapter } = await import('../adapter/QuickAppAdapter');
      this.adapter = new QuickAppAdapter();
    }

    // ── 3. 初始化实例池和预加载队列 ──────────────────────────

    this.pool = new AdInstancePool(this.reporter);
    this.preloadQueue = new PreloadQueue(this.pool, this.appStateGate);

    // ── 4. 初始化 AB 实验并拉取远程配置 ──────────────────────

    this.abExperiment = new ABExperiment(this.adapter, this.reporter);
    await this.abExperiment.fetchConfig(config.userId);

    // 将默认策略注入到预加载队列
    this.preloadQueue.setStrategy(this.abExperiment.getDefaultStrategy());
    this.preloadQueue.setSlotResolver((slotId) => this.resolveSlots(slotId));

    // ── 5. 初始化调度器 ──────────────────────────────────────

    this.scheduler = new AdScheduler({
      pool: this.pool,
      preloadQueue: this.preloadQueue,
      abExperiment: this.abExperiment,
      reporter: this.reporter,
      sdkConfig: config,
      gate: this.appStateGate,
    });

    // ── 6. 初始化生命周期管理 ────────────────────────────────

    this.lifecycleManager = new LifecycleManager(this.reporter);

    // 将 Reporter 实例注入到装饰器模块
    setReporterInstance(this.reporter);

    // ── 初始化完成 ───────────────────────────────────────────

    this.initialized = true;

    if (config.debug) {
      console.log('[AdCore] SDK 初始化完成', {
        appId: config.appId,
        mock: config.mock,
        slotGroups: Object.keys(config.slotGroups),
      });
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 对外暴露子模块的 getter
  // ═══════════════════════════════════════════════════════════

  getReporter(): Reporter { return this.reporter; }
  getEventBus(): EventBus { return this.eventBus; }
  getPool(): AdInstancePool { return this.pool; }
  getPreloadQueue(): PreloadQueue { return this.preloadQueue; }
  getAdapter(): IAdAdapter { return this.adapter; }
  getABExperiment(): ABExperiment { return this.abExperiment; }
  getScheduler(): AdScheduler { return this.scheduler; }
  getLifecycleManager(): LifecycleManager { return this.lifecycleManager; }
  getAppStateGate(): AppStateGate { return this.appStateGate; }
  getConfig(): SDKInitConfig { return this.config; }
  isInitialized(): boolean { return this.initialized; }

  /**
   * 更新宿主前后台状态
   *
   * 当前仅用于广告与预加载门禁。
   */
  setAppForeground(isForeground: boolean): void {
    this.appStateGate.setForeground(isForeground);
    if (isForeground) {
      this.preloadQueue.resume();
    }
  }

  /**
   * 销毁 SDK 核心
   *
   * 按照与初始化相反的顺序销毁所有子模块，释放资源。
   * 确保不留下任何定时器、事件监听器或未释放的广告实例。
   */
  destroy(): void {
    if (!this.initialized) return;

    this.preloadQueue.destroy();
    this.pool.destroy();
    this.lifecycleManager.destroy();
    this.eventBus.destroy();
    this.reporter.destroy();
    setReporterInstance(null);
    EcpmSorter.clear();

    this.initialized = false;
  }

  private resolveSlots(slotId: string): AdSlot[] {
    return this.config.slotGroups[slotId] ?? [{ id: slotId, estimatedEcpm: 0 }];
  }
}
