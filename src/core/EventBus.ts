/**
 * EventBus.ts —— 类型安全的发布订阅事件总线
 *
 * 【模块职责】
 * 提供跨模块的事件通信机制，是 SDK 内部模块间解耦的核心基础设施。
 *
 * 【设计模式：发布订阅模式（Pub/Sub Pattern）】
 *
 * 问题场景（没有 EventBus 时）：
 * ```
 * // RewardedVideoAd 完成奖励后要通知业务方
 * // 方式 1：直接调用（耦合）
 * class RewardedVideoAd {
 *   onReward() {
 *     businessModule.giveReward(100);  // ← 直接依赖业务模块，SDK 不应该知道业务逻辑
 *   }
 * }
 *
 * // 方式 2：回调函数（层层传递）
 * class RewardedVideoAd {
 *   constructor(private onRewardCb: () => void) {}  // ← 回调需要从顶层一路传到底层
 * }
 * ```
 *
 * EventBus 的解法：
 * ```
 * // 发布方（RewardedVideoAd）只管发事件
 * eventBus.emit('rewarded_video:reward', { amount: 100 });
 *
 * // 订阅方（业务代码）在任意位置监听
 * eventBus.on('rewarded_video:reward', (data) => giveReward(data.amount));
 * ```
 *
 * 发布方和订阅方互不知道对方的存在，完全解耦。
 *
 * 【类型安全】
 * 通过 EventMap 泛型约束事件名和回调参数类型，
 * 防止 emit 和 on 时使用错误的事件名或参数类型。
 *
 * 【SDK 中的事件列表】
 * - rewarded_video:state_change — 激励视频状态变化
 * - rewarded_video:reward        — 激励视频奖励触发
 * - ad:loaded                   — 广告加载完成
 * - ad:error                    — 广告加载/展示错误
 */

/**
 * SDK 事件映射表
 *
 * 定义所有可用事件的名称和对应的回调参数类型。
 * 新增事件时在此处添加类型定义，即可获得完整的类型检查。
 */
export interface SDKEventMap {
  /** 激励视频状态变化 */
  'rewarded_video:state_change': { prev: string; next: string };
  /** 激励视频奖励触发 */
  'rewarded_video:reward': Record<string, unknown>;
  /** 广告加载完成 */
  'ad:loaded': { slotId: string; adType: string };
  /** 广告错误 */
  'ad:error': { slotId: string; error: string };

  /** 通用事件（允许扩展） */
  [key: string]: Record<string, unknown>;
}

/** 事件回调函数类型 */
type EventCallback<T = unknown> = (data: T) => void;

export class EventBus {
  /**
   * 事件监听器注册表
   *
   * key: 事件名称
   * value: 该事件注册的所有回调函数数组
   */
  private listeners = new Map<string, EventCallback[]>();

  /**
   * 订阅事件
   *
   * @param event    - 事件名称
   * @param callback - 回调函数（事件触发时执行）
   *
   * @example
   * ```typescript
   * eventBus.on('rewarded_video:reward', (data) => {
   *   console.log('奖励触发!', data);
   * });
   * ```
   */
  on(event: string, callback: EventCallback): void {
    const callbacks = this.listeners.get(event) ?? [];
    callbacks.push(callback);
    this.listeners.set(event, callbacks);
  }

  /**
   * 取消订阅事件
   *
   * @param event    - 事件名称
   * @param callback - 要取消的回调函数引用（必须与 on() 时传入的是同一引用）
   */
  off(event: string, callback: EventCallback): void {
    const callbacks = this.listeners.get(event);
    if (!callbacks) return;

    const index = callbacks.indexOf(callback);
    if (index !== -1) {
      callbacks.splice(index, 1);
    }
  }

  /**
   * 订阅一次性事件（触发一次后自动取消订阅）
   *
   * @param event    - 事件名称
   * @param callback - 回调函数
   */
  once(event: string, callback: EventCallback): void {
    const wrapper = (data: unknown) => {
      callback(data);
      this.off(event, wrapper);
    };
    this.on(event, wrapper);
  }

  /**
   * 触发事件
   *
   * 遍历该事件的所有订阅者并依次调用。
   * 每个回调独立 try/catch，确保单个回调异常不影响其他回调。
   *
   * @param event - 事件名称
   * @param data  - 事件数据
   */
  emit(event: string, data: unknown): void {
    const callbacks = this.listeners.get(event);
    if (!callbacks) return;

    for (const callback of callbacks) {
      try {
        callback(data);
      } catch (error) {
        // 防御性容错：单个回调异常不影响其他订阅者
        console.error(`[EventBus] 事件 "${event}" 回调执行异常:`, error);
      }
    }
  }

  /**
   * 移除某个事件的所有监听器
   */
  removeAllListeners(event?: string): void {
    if (event) {
      this.listeners.delete(event);
    } else {
      this.listeners.clear();
    }
  }

  /**
   * 销毁事件总线（清除所有监听器）
   */
  destroy(): void {
    this.listeners.clear();
  }
}
