/**
 * AdInstancePool.ts —— 多类型广告实例池管理器
 *
 * 【模块职责】
 * 管理所有广告类型的实例缓存池，是 InstanceBucket 的上层封装。
 * 按广告类型分桶管理，每种类型有独立的容量和 LRU 策略。
 *
 * ★ 这是 SDK 核心性能优化的统一入口 ★
 *
 * 【分桶架构】
 * ```
 * AdInstancePool
 *   ├── InstanceBucket(banner, capacity=3)
 *   ├── InstanceBucket(interstitial, capacity=2)
 *   ├── InstanceBucket(rewarded_video, capacity=1)
 *   └── InstanceBucket(native, capacity=5)
 * ```
 *
 * 【各类型容量设计依据】
 * - 激励视频(1)：同一时刻只展示 1 个，全局单例限制
 * - 插屏(2)：场景切换时展示，用户可能快速切换 2 个场景
 * - Banner(3)：页面可能同时存在多个 Banner 位
 * - 原生(5)：Feed 流场景，一屏可能展示多个原生广告
 *
 * 【调用流程】
 * ```
 * AdScheduler.schedule()
 *       │
 *       ├──① AdInstancePool.consume() → 命中就绪实例（0 延迟）✓
 *       │         └── PreloadQueue.enqueue()  → 异步补充预加载
 *       │
 *       └──② 未命中 → HybridStrategy.fill() → 竞价链路
 *                         │
 *                         └── AdInstancePool.put() → 竞价结果存入池
 * ```
 */

import { AdType } from '../types/ad.types';
import type { ReadyAdInstance } from '../types/ad.types';
import { InstanceBucket, type PoolEntry } from './InstanceBucket';
import { Reporter } from '../reporter/Reporter';

/**
 * 各广告类型的实例池容量配置
 *
 * 这些值是根据产品场景和内存预算综合确定的：
 * - 每个广告实例占用内存约 200KB~1MB（视素材大小）
 * - 总实例数上限 = 1+2+3+5 = 11 个 → 最大内存占用 ≈ 11MB
 * - 快应用运行时内存限制通常为 128MB~256MB，11MB 约占 4%~8%
 */
const BUCKET_CAPACITY: Record<AdType, number> = {
  [AdType.REWARDED_VIDEO]: 1,
  [AdType.INTERSTITIAL]:   2,
  [AdType.BANNER]:         3,
  [AdType.NATIVE]:         5,
};

export class AdInstancePool {
  /** 按广告类型分桶的实例池 */
  private buckets: Record<AdType, InstanceBucket>;

  /** Reporter 引用，用于上报 pool_hit 事件 */
  private reporter: Reporter;

  constructor(reporter: Reporter) {
    this.reporter = reporter;

    // 初始化各类型的实例桶
    this.buckets = {
      [AdType.BANNER]:         new InstanceBucket(BUCKET_CAPACITY[AdType.BANNER]),
      [AdType.INTERSTITIAL]:   new InstanceBucket(BUCKET_CAPACITY[AdType.INTERSTITIAL]),
      [AdType.REWARDED_VIDEO]: new InstanceBucket(BUCKET_CAPACITY[AdType.REWARDED_VIDEO]),
      [AdType.NATIVE]:         new InstanceBucket(BUCKET_CAPACITY[AdType.NATIVE]),
    };
  }

  /**
   * 从池中消费一个就绪实例
   *
   * 这是 AdScheduler 首先尝试的路径——如果池中有就绪实例，
   * 直接取出返回，无需走竞价链路，实现 0 延迟展示。
   *
   * 消费后会触发 pool_hit 事件上报，用于分析池命中率。
   *
   * @param type   - 广告类型
   * @param slotId - 广告位 ID
   * @returns 缓存条目，未命中返回 null
   */
  consume(type: AdType, slotId: string): PoolEntry | null {
    const entry = this.buckets[type].consume(slotId);

    if (entry) {
      this.reporter.track('pool_hit', {
        adType: type,
        slotId,
        ecpm: entry.ecpm,
      });
    }

    return entry;
  }

  /**
   * 将已就绪实例存入池
   *
   * 以下场景会调用此方法：
   * 1. 预加载完成（PreloadQueue.executeTask）
   * 2. 竞价完成后（AdScheduler.schedule），将实例存入池供下次命中
   *
   * @param type     - 广告类型
   * @param slotId   - 广告位 ID
   * @param instance - 已就绪的广告实例
   * @param ecpm     - 实际 eCPM
   */
  put(type: AdType, slotId: string, instance: ReadyAdInstance, ecpm: number): void {
    this.buckets[type].set(slotId, instance, ecpm);
  }

  /**
   * 查看池中是否有某个 slotId 的就绪实例（不消费）
   *
   * PreloadQueue 入队前会调用此方法：
   * 如果池中已有该 slotId 的就绪实例，就不需要重复预加载。
   *
   * @param type   - 广告类型
   * @param slotId - 广告位 ID
   */
  peek(type: AdType, slotId: string): boolean {
    return this.buckets[type].peek(slotId);
  }

  /**
   * 销毁所有广告实例池
   *
   * SDK 卸载时统一调用，确保所有缓存的广告实例都被正确销毁，
   * 释放快应用平台的原生资源。
   */
  destroy(): void {
    Object.values(this.buckets).forEach(bucket => bucket.destroy());
  }
}
