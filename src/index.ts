/**
 * index.ts —— SDK 对外入口（门面模式）
 *
 * 【模块职责】
 * 这是整个 AD SDK 对外暴露的唯一入口。
 * 业务方只需通过 AdSDK 这一个类就能完成所有广告操作。
 *
 * 【设计模式：门面模式（Facade Pattern）】
 *
 * SDK 内部有十几个模块（AdCore, AdScheduler, AdInstancePool, EventBus...），
 * 如果直接暴露给业务方，使用门槛极高：
 * ```
 * // 没有门面的情况（业务方需要了解内部模块）
 * const core = new AdCore();
 * await core.init(config);
 * const scheduler = core.getScheduler();
 * const instance = await scheduler.schedule({ adType, slotId });
 * instance.show();
 * ```
 *
 * 门面模式封装后：
 * ```
 * // 有门面的情况（业务方只需要知道 AdSDK）
 * await AdSDK.init(config);
 * const rewarded = RewardedVideoAd.getInstance();
 * await rewarded.load('main_rewarded');
 * rewarded.show();
 * ```
 *
 * 门面模式的价值：
 * - 降低使用复杂度：业务方无需了解内部架构
 * - 控制访问：只暴露必要的 API，隐藏内部实现细节
 * - 统一入口：所有操作通过同一个类完成，易于文档编写和维护
 *
 * 【导出内容】
 * - AdSDK：门面类（核心）
 * - AdType：广告类型枚举（业务方需要用来指定广告类型）
 * - RewardedVideoAd：激励视频单例（需要直接访问状态和 show 方法）
 * - EventBus 实例：通过 AdSDK.getEventBus() 获取（业务方需要监听事件）
 * - 类型定义：业务方可能需要的接口类型
 */

import { AdCore } from './core/AdCore';
import type {
  SDKInitConfig,
  AdRequest,
  ReadyAdInstance,
} from './types/ad.types';
import { AdType } from './types/ad.types';
import type { IAdAdapter } from './types/adapter.types';
import { RewardedVideoAd } from './units/RewardedVideoAd';
import { InterstitialAd } from './units/InterstitialAd';
import { BannerAd, type BannerAdConfig } from './units/BannerAd';
import { NativeAd } from './units/NativeAd';
import type { EventBus } from './core/EventBus';

/**
 * AD SDK 门面类
 *
 * 对外的唯一接口，封装了所有内部模块的初始化和操作。
 *
 * @example
 * ```typescript
 * // 1. 初始化
 * await AdSDK.init({
 *   appId: 'app_001',
 *   userId: 'user_12345',
 *   debug: true,
 *   mock: true,
 *   reportUrl: 'https://your-analytics.com/ad/report',
 *   slotGroups: {
 *     'main_rewarded': [
 *       { id: 'slot_001', estimatedEcpm: 120 },
 *       { id: 'slot_002', estimatedEcpm: 85 },
 *     ],
 *   },
 * });
 *
 * // 2. 加载激励视频
 * const rewarded = RewardedVideoAd.getInstance();
 * await rewarded.load('main_rewarded');
 *
 * // 3. 监听奖励事件
 * AdSDK.getEventBus().on('rewarded_video:reward', () => {
 *   giveUserReward(100);
 * });
 *
 * // 4. 展示
 * rewarded.show();
 * ```
 */
class AdSDK {
  /** SDK 核心实例 */
  private static core: AdCore = new AdCore();

  /**
   * 初始化 SDK
   *
   * 必须在调用任何其他方法之前完成初始化。
   * 初始化过程是异步的（需要拉取 AB 实验配置）。
   *
   * 【零副作用】init 阶段不会发出任何广告请求，
   * 仅完成模块装配和配置拉取。广告请求在 loadAd() 时才触发。
   *
   * @param config  - SDK 配置
   * @param adapter - 可选的自定义广告适配器（测试用）
   */
  static async init(config: SDKInitConfig, adapter?: IAdAdapter): Promise<void> {
    await AdSDK.core.init(config, adapter);

    // 初始化激励视频单例的依赖
    const rewarded = RewardedVideoAd.getInstance();
    rewarded.initDependencies({
      strategy: AdSDK.core.getABExperiment().getDefaultStrategy(),
      pool: AdSDK.core.getPool(),
      reporter: AdSDK.core.getReporter(),
      eventBus: AdSDK.core.getEventBus(),
      preloadQueue: AdSDK.core.getPreloadQueue(),
      gate: AdSDK.core.getAppStateGate(),
      getSlots: (slotId) => AdSDK.core.getScheduler().getSlots(slotId),
    });
  }

  /**
   * 加载广告
   *
 * 通过 AdScheduler 调度加载流程：
 * 实例池命中 → Hybrid/Bidding/Waterfall 策略选择 → 返回就绪实例
   *
   * @param adType - 广告类型
   * @param slotId - 广告位分组 ID
   * @returns 已就绪的广告实例
   */
  static async loadAd(adType: AdType, slotId: string): Promise<ReadyAdInstance> {
    AdSDK.ensureInitialized();

    const request: AdRequest = { adType, slotId };
    return AdSDK.core.getScheduler().schedule(request);
  }

  /**
   * 创建插屏广告实例
   *
   * 返回的实例已注入所有依赖，可直接调用 load() 和 show()。
   *
   * @param slotId - 广告位 ID
   */
  static createInterstitialAd(slotId: string): InterstitialAd {
    AdSDK.ensureInitialized();

    const ad = new InterstitialAd({ slotId });
    ad.initDependencies({
      strategy: AdSDK.core.getABExperiment().getStrategy(AdType.INTERSTITIAL),
      pool: AdSDK.core.getPool(),
      preloadQueue: AdSDK.core.getPreloadQueue(),
      gate: AdSDK.core.getAppStateGate(),
      getSlots: (id) => AdSDK.core.getScheduler().getSlots(id),
    });
    return ad;
  }

  /**
   * 创建 Banner 广告实例
   *
   * @param config - Banner 配置（slotId + 尺寸）
   */
  static createBannerAd(config: BannerAdConfig): BannerAd {
    AdSDK.ensureInitialized();

    const ad = new BannerAd(config);
    ad.initDependencies({
      strategy: AdSDK.core.getABExperiment().getStrategy(AdType.BANNER),
      pool: AdSDK.core.getPool(),
      preloadQueue: AdSDK.core.getPreloadQueue(),
      gate: AdSDK.core.getAppStateGate(),
      getSlots: (id) => AdSDK.core.getScheduler().getSlots(id),
    });
    return ad;
  }

  /**
   * 创建原生广告 2.0 实例
   *
   * Native 2.0 采用“数据预加载 + 业务自渲染 + 显式曝光/点击上报”模型，
   * 因此这里返回的不是传统 show 型广告单元，而是一个数据型单元。
   */
  static createNativeAd(slotId: string): NativeAd {
    AdSDK.ensureInitialized();

    const ad = new NativeAd({ slotId });
    ad.initDependencies({
      strategy: AdSDK.core.getABExperiment().getStrategy(AdType.NATIVE),
      pool: AdSDK.core.getPool(),
      preloadQueue: AdSDK.core.getPreloadQueue(),
      reporter: AdSDK.core.getReporter(),
      gate: AdSDK.core.getAppStateGate(),
      getSlots: (id) => AdSDK.core.getScheduler().getSlots(id),
    });
    return ad;
  }

  /**
   * 宿主前后台状态挂点
   *
   * 快应用官方文档要求广告能力不要在后台继续执行。
   * 这个方法让业务方可以在页面生命周期中显式通知 SDK。
   */
  static setAppForeground(isForeground: boolean): void {
    AdSDK.ensureInitialized();
    AdSDK.core.setAppForeground(isForeground);
  }

  /**
   * 获取事件总线
   *
   * 业务方通过 EventBus 监听 SDK 事件：
   * - rewarded_video:reward（激励视频奖励）
   * - rewarded_video:state_change（激励视频状态变化）
   * - ad:loaded（广告加载完成，预留扩展）
   * - ad:error（广告错误，预留扩展）
   */
  static getEventBus(): EventBus {
    AdSDK.ensureInitialized();
    return AdSDK.core.getEventBus();
  }

  /**
   * 销毁 SDK
   *
   * 释放所有资源：销毁广告实例、停止定时器、清除事件监听。
   * 页面销毁时务必调用，防止内存泄漏。
   */
  static destroy(): void {
    RewardedVideoAd.destroyInstance();
    AdSDK.core.destroy();
  }

  /**
   * 确保 SDK 已初始化
   *
   * 所有公开方法的前置检查，未初始化时给出明确错误提示。
   */
  private static ensureInitialized(): void {
    if (!AdSDK.core.isInitialized()) {
      throw new Error('AdSDK 未初始化，请先调用 AdSDK.init()');
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 统一导出
// ═══════════════════════════════════════════════════════════════

export {
  AdSDK,
  AdType,
  RewardedVideoAd,
  InterstitialAd,
  BannerAd,
  NativeAd,
};

export type {
  SDKInitConfig,
  AdRequest,
  ReadyAdInstance,
  BannerAdConfig,
  IAdAdapter,
};

export type {
  AdSlot,
  BidResult,
  FillResult,
  AdConfig,
  AdCallbacks,
  NativeAdAsset,
  NativeReadyAdInstance,
  BannerReadyAdInstance,
  BannerStyle,
  MockProfileName,
} from './types/ad.types';
export type { LifecycleEvent, LifecycleCallback } from './types/lifecycle.types';
export { LifecyclePhase } from './types/lifecycle.types';
export { ReportEventName } from './reporter/ReportSchema';
export type { ReportRecord } from './reporter/ReportSchema';
export { RewardedVideoState } from './units/RewardedVideoAd';
