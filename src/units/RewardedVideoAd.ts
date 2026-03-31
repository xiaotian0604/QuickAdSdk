/**
 * RewardedVideoAd.ts —— 激励视频广告（全局单例 + 五态状态机）
 *
 * 【模块职责】
 * 管理激励视频广告的加载和展示。
 * 激励视频是最重要的广告形式（eCPM 最高），也是实现最复杂的。
 *
 * 【为什么用单例模式？】
 * 激励视频在同一时刻只能有一个在播放（快应用平台限制 + 产品设计）。
 * 如果允许创建多个实例：
 * - 回调错乱：多个实例的 onReward 回调无法区分是哪个视频触发的
 * - 奖励重复：两个视频同时播放，可能触发两次奖励发放
 * - 平台异常：快应用底层不支持同时播放多个视频
 * 全局单例从根源上杜绝了这些并发问题。
 *
 * 【五态状态机设计】
 *
 * 为什么需要状态机？
 * - 激励视频的操作是异步的（load 需要等网络，show 需要等播放完成）
 * - 用户可能在任意时刻重复调用 load() 或 show()
 * - 状态机确保只有合法的状态转移才能执行，非法操作直接 throw
 *
 * 状态转移图：
 * ```
 *              load()
 * ┌────────┐ ─────────► ┌─────────┐ 加载成功 ┌───────┐
 * │  IDLE  │             │ LOADING │ ───────► │ READY │
 * └────────┘             └─────────┘          └───────┘
 *      ▲                      │ 失败              │ show()
 *      │ reset()              ▼                  ▼
 *      │                 ┌───────┐          ┌─────────┐
 *      └──────────────── │ ERROR │          │ PLAYING │
 *           reset()      └───────┘          └─────────┘
 *      ▲                                         │ 播完/关闭
 * ┌────────┐                                     │
 * │ CLOSED │ ◄───────────────────────────────────┘
 * └────────┘
 * ```
 */

import type { AdConfig, ReadyAdInstance } from '../types/ad.types';
import { AdType } from '../types/ad.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import { AdInstancePool } from '../pool/AdInstancePool';
import { Reporter } from '../reporter/Reporter';
import { EventBus } from '../core/EventBus';
import { PreloadQueue } from '../pool/PreloadQueue';
import type { AppStateGate } from '../core/AppStateGate';

/**
 * 激励视频状态枚举
 *
 * 五个状态覆盖了激励视频从创建到销毁的完整生命周期。
 * 每个状态都有明确的含义和允许的转移目标。
 */
export enum RewardedVideoState {
  /** 空闲状态：初始状态 / 上一次播放结束后重置到的状态 */
  IDLE    = 'IDLE',
  /** 加载中：正在走竞价 + 素材加载链路 */
  LOADING = 'LOADING',
  /** 就绪：广告实例已加载完成，随时可以展示 */
  READY   = 'READY',
  /** 播放中：广告正在展示 */
  PLAYING = 'PLAYING',
  /** 错误：加载或播放过程中发生错误 */
  ERROR   = 'ERROR',
  /** 已关闭：用户关闭了广告 */
  CLOSED  = 'CLOSED',
}

export class RewardedVideoAd {
  // ═══════════════════════════════════════════════════════════
  // 单例模式
  // ═══════════════════════════════════════════════════════════

  /** 全局唯一实例 */
  private static _instance: RewardedVideoAd | null = null;

  /**
   * 获取单例实例
   *
   * 使用懒加载：首次调用时创建实例，后续调用返回同一实例。
   * 在调用前必须先通过 initDependencies 注入依赖。
   */
  static getInstance(): RewardedVideoAd {
    if (!RewardedVideoAd._instance) {
      RewardedVideoAd._instance = new RewardedVideoAd();
    }
    return RewardedVideoAd._instance;
  }

  /** 私有构造函数，禁止外部 new 创建实例 */
  private constructor() {}

  // ═══════════════════════════════════════════════════════════
  // 依赖注入
  // ═══════════════════════════════════════════════════════════

  /** 填充策略（由 AdCore 注入） */
  private strategy: IFillStrategy | null = null;

  /** 实例池（由 AdCore 注入） */
  private pool: AdInstancePool | null = null;

  /** 上报模块（由 AdCore 注入） */
  private reporter: Reporter | null = null;

  /** 事件总线（由 AdCore 注入） */
  private eventBus: EventBus | null = null;

  /** 预加载队列（由 AdCore 注入） */
  private preloadQueue: PreloadQueue | null = null;

  /** 广告位配置获取函数（由 AdCore 注入） */
  private getSlotsFn: ((slotId: string) => AdConfig['slots']) | null = null;

  /** 前后台门禁 */
  private gate: AppStateGate | null = null;

  /**
   * 注入依赖
   *
   * 由 AdCore 在 SDK 初始化时调用，注入所有需要的模块引用。
   * 使用依赖注入而非直接 import，使得 RewardedVideoAd 可以被单独测试。
   */
  initDependencies(deps: {
    strategy: IFillStrategy;
    pool: AdInstancePool;
    reporter: Reporter;
    eventBus: EventBus;
    preloadQueue: PreloadQueue;
    gate: AppStateGate;
    getSlots: (slotId: string) => AdConfig['slots'];
  }): void {
    this.strategy = deps.strategy;
    this.pool = deps.pool;
    this.reporter = deps.reporter;
    this.eventBus = deps.eventBus;
    this.preloadQueue = deps.preloadQueue;
    this.gate = deps.gate;
    this.getSlotsFn = deps.getSlots;
  }

  // ═══════════════════════════════════════════════════════════
  // 状态机
  // ═══════════════════════════════════════════════════════════

  /** 当前状态 */
  private state = RewardedVideoState.IDLE;

  /** 持有的就绪广告实例 */
  private readyInstance: ReadyAdInstance | null = null;

  /**
   * 状态转移合法性表
   *
   * 定义每个状态允许转移到的目标状态列表。
   * 任何不在此表中的转移都是非法的，会被 transition() 方法拒绝。
   *
   * 例如：IDLE 只能转到 LOADING（不能直接跳到 PLAYING）
   */
  private readonly transitions: Record<RewardedVideoState, RewardedVideoState[]> = {
    [RewardedVideoState.IDLE]:    [RewardedVideoState.LOADING],
    [RewardedVideoState.LOADING]: [RewardedVideoState.READY, RewardedVideoState.ERROR],
    [RewardedVideoState.READY]:   [RewardedVideoState.PLAYING, RewardedVideoState.IDLE],
    [RewardedVideoState.PLAYING]: [RewardedVideoState.CLOSED, RewardedVideoState.ERROR],
    [RewardedVideoState.ERROR]:   [RewardedVideoState.IDLE],
    [RewardedVideoState.CLOSED]:  [RewardedVideoState.IDLE],
  };

  /**
   * 执行状态转移
   *
   * 核心保障：只有合法的状态转移才能执行。
   * 非法转移直接 throw Error，将并发 bug 在编码阶段暴露。
   *
   * 每次状态变化都通过 EventBus 广播，便于外部监控。
   *
   * @param next - 目标状态
   * @throws 非法状态转移时抛出 Error
   */
  private transition(next: RewardedVideoState): void {
    const allowed = this.transitions[this.state];
    if (!allowed.includes(next)) {
      throw new Error(`非法状态转移: ${this.state} → ${next}`);
    }

    const prev = this.state;
    this.state = next;

    // 通过事件总线广播状态变化，便于外部监听
    this.eventBus?.emit('rewarded_video:state_change', { prev, next });
  }

  // ═══════════════════════════════════════════════════════════
  // 公开 API
  // ═══════════════════════════════════════════════════════════

  /**
   * 加载激励视频
   *
   * 【调用时机】
   * 建议在用户触发展示之前调用（如进入关卡时），实现预加载。
   * 这样用户点击「看广告得奖励」时可以立即展示。
   *
   * 【执行流程】
   * 1. 幂等检查：READY 状态不重复加载；LOADING 状态不重入
   * 2. 状态转移：IDLE → LOADING
   * 3. 优先从实例池取就绪实例（0 延迟路径）
   * 4. 池中无实例 → 走完整竞价链路
   * 5. 成功：状态转移到 READY；失败：状态转移到 ERROR
   *
   * @param slotId - 广告位分组 ID
   */
  async load(slotId: string): Promise<void> {
    this.gate?.ensureForeground('RewardedVideoAd.load');

    // 幂等：已就绪则不重复加载
    if (this.state === RewardedVideoState.READY)   return;
    // 防重入：正在加载中则不重复触发
    if (this.state === RewardedVideoState.LOADING) return;
    if (this.state === RewardedVideoState.PLAYING) {
      throw new Error('激励视频播放中，不能再次加载');
    }

    if (
      this.state === RewardedVideoState.ERROR ||
      this.state === RewardedVideoState.CLOSED
    ) {
      this.reset();
    }

    this.transition(RewardedVideoState.LOADING);

    try {
      // ① 优先从实例池取（最优路径：0 延迟）
      const pooled = this.pool?.consume(AdType.REWARDED_VIDEO, slotId);
      if (pooled) {
        this.readyInstance = pooled.instance;
        this.transition(RewardedVideoState.READY);

        // 消费后触发补充预加载
        this.preloadQueue?.enqueue({
          slotId,
          adType: AdType.REWARDED_VIDEO,
          priority: pooled.ecpm,
        });
        return;
      }

      // ② 池中无就绪实例，走竞价链路
      if (!this.strategy) throw new Error('策略未初始化');

      const slots = this.getSlotsFn?.(slotId) ?? [{ id: slotId, estimatedEcpm: 0 }];
      const result = await this.strategy.fill({
        adType: AdType.REWARDED_VIDEO,
        slots,
        context: { source: 'direct_load' },
      });

      if (!result) throw new Error('fill_failed');

      this.readyInstance = result.instance;
      this.transition(RewardedVideoState.READY);
    } catch (err) {
      this.clearReadyInstance();
      this.transition(RewardedVideoState.ERROR);
      this.reporter?.track('rewarded_load_error', {
        extra: { error: (err as Error).message },
      });
      throw err;
    }
  }

  /**
   * 展示激励视频
   *
   * 【前置条件】
   * 必须先调用 load() 并等待加载完成（状态为 READY），否则 throw Error。
   *
   * 【展示过程的回调】
   * - onReward：用户看完视频，应发放奖励（通过 EventBus 通知业务层）
   * - onClose：视频关闭，重置状态为 IDLE
   * - onError：展示过程中出错，转移到 ERROR 状态
   *
   * @throws 状态不为 READY 时抛出 Error
   */
  show(): void {
    this.gate?.ensureForeground('RewardedVideoAd.show');

    if (this.state !== RewardedVideoState.READY) {
      throw new Error(`激励视频未就绪（当前状态: ${this.state}），请先调用 load()`);
    }

    const instance = this.readyInstance;
    if (!instance) {
      throw new Error('激励视频实例不存在，请重新加载');
    }

    this.transition(RewardedVideoState.PLAYING);

    instance.show({
      onReward: () => {
        this.reporter?.track('rewarded_grant');
        this.eventBus?.emit('rewarded_video:reward', {});
      },
      onClose: () => {
        this.clearReadyInstance();
        this.transition(RewardedVideoState.CLOSED);
        this.reset();
      },
      onError: (e: Error) => {
        this.clearReadyInstance();
        this.transition(RewardedVideoState.ERROR);
        this.reporter?.track('rewarded_show_error', {
          extra: { error: e.message },
        });
      },
    });
  }

  /**
   * 获取当前状态
   *
   * 业务方可以通过此方法判断激励视频是否已就绪，
   * 从而决定是否显示「看广告得奖励」按钮。
   */
  getState(): RewardedVideoState {
    return this.state;
  }

  /**
   * 重置状态
   *
   * 清空就绪实例引用，状态回到 IDLE，准备下一次加载。
   * 在广告关闭（CLOSED）或错误恢复时调用。
   */
  private reset(): void {
    this.clearReadyInstance();

    // CLOSED → IDLE 或 ERROR → IDLE
    if (this.state !== RewardedVideoState.IDLE) {
      this.transition(RewardedVideoState.IDLE);
    }
  }

  private clearReadyInstance(destroy = true): void {
    if (!this.readyInstance) return;

    if (destroy) {
      this.readyInstance.destroy();
    }

    this.readyInstance = null;
  }

  /**
   * 销毁单例（SDK 卸载时调用）
   */
  static destroyInstance(): void {
    if (RewardedVideoAd._instance) {
      RewardedVideoAd._instance.readyInstance?.destroy();
      RewardedVideoAd._instance.readyInstance = null;
      RewardedVideoAd._instance = null;
    }
  }
}
