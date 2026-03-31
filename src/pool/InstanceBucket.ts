/**
 * InstanceBucket.ts —— 单类型 LRU 实例桶
 *
 * 【模块职责】
 * 管理单个广告类型（如 Banner / 插屏 / 激励视频 / 原生）的已就绪广告实例缓存。
 * 使用 LRU（Least Recently Used，最近最少使用）淘汰策略管理缓存容量。
 *
 * ★ 这是整个 SDK 最重要的性能优化设计之一 ★
 *
 * 【核心思想：存实例而非数据】
 *
 * 错误设计（存数据）：
 * ```
 * 缓存: { slotId → AdData(JSON) }
 * 展示时: 取数据 → 还要创建广告实例 → 还要下载素材 → 400ms~1s 延迟
 * ```
 *
 * 正确设计（存实例）：
 * ```
 * 缓存: { slotId → ReadyAdInstance(已加载完成的实例) }
 * 展示时: 取实例 → 直接 .show() → ≈0ms 延迟
 * ```
 *
 * 【用 Map 实现 LRU 的原理】
 *
 * ES6 Map 保留键的插入顺序（这是 ECMA-262 规范要求的）。
 * 利用这个特性，可以用极少代码实现 O(1) 的 LRU：
 *
 * - get 操作：delete(key) + set(key, value) → 将元素移到 Map 尾部（标记为"最近使用"）
 * - 淘汰操作：Map.keys().next().value 获取头部元素（最久未使用的）→ delete
 *
 * 对比传统 LRU 实现（双向链表 + HashMap）：
 * - 传统方案：~80 行代码，需要维护链表指针
 * - Map 方案：~30 行代码，利用 Map 内置的顺序特性
 * - 两者时间复杂度均为 O(1)，但 Map 方案代码量减少 60%
 *
 * ```
 * Map 内部顺序：
 * ┌──────────────────────────────────────────────────────────────┐
 * │ HEAD（最久未使用）  ──→  ...  ──→  TAIL（最近使用）            │
 * │ [slot_003] ──→ [slot_001] ──→ [slot_002]                    │
 * └──────────────────────────────────────────────────────────────┘
 *   ↑ 淘汰这个                                   ↑ 新插入/刚访问的
 * ```
 */

import type { ReadyAdInstance } from '../types/ad.types';

/**
 * 缓存池条目
 *
 * 每个条目包含广告实例本身和相关的元数据。
 *
 * @property instance - 已就绪的广告实例（可直接 show）
 * @property slotId   - 广告位 ID
 * @property ecpm     - 记录 eCPM，用于统计分析
 * @property loadedAt - 加载完成的时间戳
 * @property expireAt - TTL 过期时间（广告有时效性，过期的广告不能展示）
 */
export interface PoolEntry {
  instance: ReadyAdInstance;
  slotId: string;
  ecpm: number;
  loadedAt: number;
  expireAt: number;
}

export class InstanceBucket {
  /** LRU 缓存，Map 的插入顺序即为访问顺序 */
  private cache = new Map<string, PoolEntry>();

  /** 桶容量上限 */
  private readonly capacity: number;

  /** TTL 过期时间（毫秒） */
  private readonly ttlMs: number;

  /**
   * @param capacity - 桶容量（不同广告类型容量不同，见 AdInstancePool 中的配置）
   * @param ttlMs    - 缓存条目的 TTL（默认 5 分钟）
   *
   * TTL = 5 分钟的选择依据：
   * - 广告主通常要求广告在获取后 5~10 分钟内展示，否则数据失效
   * - 5 分钟是一个保守的安全值，确保展示的广告数据有效
   * - 过期的实例需要 destroy 释放资源，不能一直占着内存
   */
  constructor(capacity: number, ttlMs = 5 * 60 * 1000) {
    this.capacity = capacity;
    this.ttlMs = ttlMs;
  }

  /**
   * 获取缓存中的实例
   *
   * 包含两层检查：
   * 1. key 是否存在
   * 2. 是否已过期（过期则销毁并移除）
   *
   * 获取成功后执行 LRU 更新：delete + set 将条目移到 Map 尾部。
   *
   * @param slotId - 广告位 ID
   * @returns 缓存条目，不存在或已过期返回 null
   */
  get(slotId: string): PoolEntry | null {
    const entry = this.cache.get(slotId);
    if (!entry) return null;

    // TTL 检查：广告有时效性，过期的广告实例不能展示
    if (Date.now() > entry.expireAt) {
      entry.instance.destroy();
      this.cache.delete(slotId);
      return null;
    }

    // LRU 更新：delete + set = 移到 Map 尾部（标记为最近使用）
    this.cache.delete(slotId);
    this.cache.set(slotId, entry);

    return entry;
  }

  /**
   * 向桶中存入一个就绪实例
   *
   * 处理三种情况：
   * 1. 已有同 slotId 的旧实例 → 销毁旧实例再存新的
   * 2. 容量已满 → 淘汰最久未使用的实例（Map 头部）
   * 3. 正常存入
   *
   * @param slotId   - 广告位 ID
   * @param instance - 已就绪的广告实例
   * @param ecpm     - 该实例的 eCPM（分）
   */
  set(slotId: string, instance: ReadyAdInstance, ecpm: number): void {
    // 情况 1：同 slotId 已有旧实例，先销毁旧的
    if (this.cache.has(slotId)) {
      const old = this.cache.get(slotId)!;
      old.instance.destroy();
      this.cache.delete(slotId);
    }

    // 情况 2：容量已满，淘汰最久未使用的实例（Map 头部 = 最久未被访问的）
    if (this.cache.size >= this.capacity) {
      const oldestKey = this.cache.keys().next().value as string;
      const oldest = this.cache.get(oldestKey)!;
      oldest.instance.destroy();
      this.cache.delete(oldestKey);
    }

    // 情况 3：正常存入
    this.cache.set(slotId, {
      instance,
      slotId,
      ecpm,
      loadedAt: Date.now(),
      expireAt: Date.now() + this.ttlMs,
    });
  }

  /**
   * 消费一个就绪实例
   *
   * 与 get() 的区别：consume 取出后会从池中移除该条目。
   * 广告实例被展示后就不能再复用了（平台限制），必须从池中移除。
   *
   * AdInstancePool.consume() 在调用此方法后会触发 PreloadQueue 补充预加载，
   * 确保池中始终有备用实例。
   *
   * @param slotId - 广告位 ID
   * @returns 缓存条目，不存在或已过期返回 null
   */
  consume(slotId: string): PoolEntry | null {
    const entry = this.get(slotId);
    if (entry) {
      this.cache.delete(slotId);
    }
    return entry;
  }

  /**
   * 查看实例是否存在（不消费、不更新 LRU）
   *
   * 用于 PreloadQueue 判断是否需要预加载——
   * 如果池中已有该 slotId 的就绪实例，就不需要重复预加载。
   *
   * @param slotId - 广告位 ID
   */
  peek(slotId: string): boolean {
    const entry = this.cache.get(slotId);
    if (!entry) return false;

    // 只做过期检查，不更新 LRU 顺序
    if (Date.now() > entry.expireAt) {
      entry.instance.destroy();
      this.cache.delete(slotId);
      return false;
    }

    return true;
  }

  /**
   * 获取当前桶中的实例数量
   */
  size(): number {
    return this.cache.size;
  }

  /**
   * 销毁整个桶
   *
   * 遍历并销毁所有缓存的广告实例，然后清空 Map。
   * 在 SDK 卸载时调用，防止内存泄漏。
   *
   * 【为什么必须手动销毁？】
   * 快应用的广告实例持有原生资源（图片缓存、视频缓冲、GPU 纹理等），
   * JavaScript 的 GC 无法回收这些原生资源。
   * 如果不手动调用 instance.destroy()，这些资源会一直占用内存。
   */
  destroy(): void {
    for (const entry of this.cache.values()) {
      entry.instance.destroy();
    }
    this.cache.clear();
  }
}
