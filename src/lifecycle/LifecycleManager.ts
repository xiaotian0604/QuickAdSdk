/**
 * LifecycleManager.ts —— 广告生命周期管理器
 *
 * 【模块职责】
 * 统一管理所有广告实例的生命周期状态，并在阶段转换时广播事件。
 * 是 LifecycleDecorator 和 Reporter 之间的桥梁。
 *
 * 【工作流程】
 * ```
 * LifecycleDecorator（装饰器自动触发）
 *       │
 *       ▼
 * LifecycleManager.notify()（收集事件数据）
 *       │
 *       ├──► 广播给注册的回调（业务方自定义监听）
 *       └──► Reporter.track()（自动埋点上报）
 * ```
 *
 * 【为什么要有这个中间层？】
 * - 解耦：装饰器不直接依赖 Reporter，LifecycleManager 负责分发
 * - 可扩展：业务方可以注册自定义回调（如日志、告警等）
 * - 可观测：集中管理所有广告的生命周期状态，便于调试和监控
 */

import type { LifecycleEvent, LifecycleCallback } from '../types/lifecycle.types';
import { LifecyclePhase } from '../types/lifecycle.types';
import { Reporter } from '../reporter/Reporter';

export class LifecycleManager {
  /**
   * 生命周期回调注册表
   *
   * key: LifecyclePhase 枚举值
   * value: 该阶段注册的所有回调函数数组
   *
   * 使用 Map 而非普通对象，确保遍历顺序与注册顺序一致。
   */
  private listeners = new Map<LifecyclePhase, LifecycleCallback[]>();

  /** Reporter 实例引用，用于自动埋点上报 */
  private reporter: Reporter;

  constructor(reporter: Reporter) {
    this.reporter = reporter;
  }

  /**
   * 注册生命周期回调
   *
   * 业务方可以监听特定阶段的事件，用于自定义逻辑。
   *
   * @param phase    - 要监听的生命周期阶段
   * @param callback - 回调函数
   *
   * @example
   * ```typescript
   * lifecycleManager.on(LifecyclePhase.ERROR, (event) => {
   *   // 广告错误告警
   *   alertService.notify(`广告错误: ${event.errorCode}`);
   * });
   * ```
   */
  on(phase: LifecyclePhase, callback: LifecycleCallback): void {
    const callbacks = this.listeners.get(phase) ?? [];
    callbacks.push(callback);
    this.listeners.set(phase, callbacks);
  }

  /**
   * 取消注册生命周期回调
   *
   * @param phase    - 生命周期阶段
   * @param callback - 要取消的回调函数引用
   */
  off(phase: LifecyclePhase, callback: LifecycleCallback): void {
    const callbacks = this.listeners.get(phase);
    if (!callbacks) return;

    const index = callbacks.indexOf(callback);
    if (index !== -1) {
      callbacks.splice(index, 1);
    }
  }

  /**
   * 通知生命周期事件
   *
   * 当广告实例的生命周期发生转换时调用。
   * 此方法会：
   * 1. 将事件广播给所有注册的回调
   * 2. 自动通过 Reporter 上报埋点
   *
   * 每个回调独立 try/catch，确保单个回调异常不影响其他回调和上报。
   *
   * @param event - 生命周期事件数据
   */
  notify(event: LifecycleEvent): void {
    // 1. 广播给注册的回调
    const callbacks = this.listeners.get(event.phase) ?? [];
    for (const callback of callbacks) {
      try {
        callback(event);
      } catch (error) {
        // 防御性容错：单个回调异常不影响其他回调
        console.error('[LifecycleManager] 回调执行异常:', error);
      }
    }

    // 2. 自动上报埋点
    this.reporter.track(`ad_${event.phase}`, {
      slotId: event.slotId,
      adType: event.adType,
      durationMs: event.durationMs,
      errorCode: event.errorCode,
      extra: event.extra,
    });
  }

  /**
   * 销毁生命周期管理器
   *
   * 清空所有注册的回调，释放内存。
   * 在 AdSDK.destroy() 时调用。
   */
  destroy(): void {
    this.listeners.clear();
  }
}
