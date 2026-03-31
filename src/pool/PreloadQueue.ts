/**
 * PreloadQueue.ts —— 优先级预加载队列
 *
 * 【模块职责】
 * 管理广告实例的异步预加载任务，确保 AdInstancePool 中始终有备用实例。
 * 当实例被消费（consume）后，自动补充预加载，保持池的「温热」状态。
 *
 * 【预加载时机】
 * ```
 * 用户触发展示
 *       │
 *       ▼
 * AdInstancePool.consume() → 取出就绪实例展示
 *       │
 *       └──► PreloadQueue.enqueue() → 异步补充预加载
 *                   │
 *                   ▼
 *            HybridStrategy.fill() → 走完整竞价链路
 *                   │
 *                   ▼
 *            AdInstancePool.put() → 新实例存入池
 * ```
 *
 * 【优先级排序策略】
 * 使用 eCPM 预估值作为优先级：eCPM 越高的广告位越优先预加载。
 * 因为高 eCPM 的广告带来更多收入，优先保证其池中有备用实例。
 *
 * 【并发控制】
 * 最多同时 2 个预加载任务在执行。
 * 为什么是 2 而非更多？
 * - 快应用网络并发数有限，预加载不能抢占业务请求的带宽
 * - 2 个并发在「预加载速度」和「网络资源占用」之间取得平衡
 * - 预加载是后台任务，不应影响用户正在进行的操作
 */

import { AdType, type AdSlot, type FillResult } from '../types/ad.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import type { AdInstancePool } from './AdInstancePool';
import type { AppStateGate } from '../core/AppStateGate';

/**
 * 预加载任务
 *
 * @property slotId   - 要预加载的广告位 ID
 * @property adType   - 广告类型
 * @property priority - 优先级（使用 eCPM 预估值，越高越优先）
 * @property addedAt  - 入队时间戳（同优先级时按 FIFO 顺序执行）
 */
interface PreloadTask {
  slotId: string;
  adType: AdType;
  priority: number;
  addedAt: number;
}

export class PreloadQueue {
  /** 待执行的预加载任务队列（按优先级排序） */
  private queue: PreloadTask[] = [];

  /** 当前正在执行的预加载任务数 */
  private activeCount = 0;

  /** 正在执行中的任务 key，用于去重 */
  private activeTaskKeys = new Set<string>();

  /** 最大并发预加载数 */
  private readonly MAX_CONCURRENT = 2;

  /** 实例池引用（预加载完成后存入池中） */
  private pool: AdInstancePool;

  /** 填充策略引用（预加载走完整竞价链路） */
  private strategy: IFillStrategy | null = null;

  /** 广告位分组解析函数 */
  private resolveSlots: ((slotId: string, adType: AdType) => AdSlot[]) | null = null;

  /** 前后台门禁 */
  private gate: AppStateGate;

  constructor(pool: AdInstancePool, gate: AppStateGate) {
    this.pool = pool;
    this.gate = gate;
  }

  /**
   * 设置填充策略
   *
   * 预加载使用的策略由 AdCore 在初始化后注入。
   * 使用延迟注入是因为策略实例依赖 ABExperiment 配置，
   * 而 ABExperiment 的远程配置拉取是异步的。
   */
  setStrategy(strategy: IFillStrategy): void {
    this.strategy = strategy;
  }

  /**
   * 设置广告位分组解析函数
   *
   * 预加载任务里保存的是业务层传入的广告位分组 ID，
   * 真正执行预加载时需要还原为该分组下的候选广告位列表。
   */
  setSlotResolver(resolveSlots: (slotId: string, adType: AdType) => AdSlot[]): void {
    this.resolveSlots = resolveSlots;
  }

  /**
   * 将一个预加载任务加入队列
   *
   * 入队前进行两项检查：
   * 1. 去重：同一 slotId 已在队列中则不重复入队
   * 2. 池检查：池中已有该 slotId 的就绪实例则无需预加载
   *
   * 入队后按优先级排序（eCPM 高的排前面），然后尝试触发执行。
   *
   * @param task - 预加载任务（不含 addedAt，由方法内部填充）
   */
  enqueue(task: Omit<PreloadTask, 'addedAt'>): void {
    const full: PreloadTask = { ...task, addedAt: Date.now() };
    const taskKey = this.getTaskKey(full.adType, full.slotId);

    // 去重：同一广告类型 + 广告位分组已在队列或正在执行，不重复入队
    if (this.activeTaskKeys.has(taskKey)) return;
    if (this.queue.some(t => this.getTaskKey(t.adType, t.slotId) === taskKey)) return;

    // 池中已有就绪实例，不需要预加载
    if (this.pool.peek(task.adType, task.slotId)) return;

    this.queue.push(full);

    // 按优先级排序：eCPM 高的优先；同 eCPM 按入队时间 FIFO
    this.queue.sort((a, b) => b.priority - a.priority || a.addedAt - b.addedAt);

    // 尝试消费队列
    this.tryFlush();
  }

  /**
   * 尝试消费队列中的任务
   *
   * 持续从队列头部取出任务执行，直到达到最大并发数或队列为空。
   * 每个任务完成后会再次调用 tryFlush()，形成自驱动的消费循环。
   *
   * ```
   * tryFlush()
   *   ├── 取出任务 1 → executeTask()
   *   ├── 取出任务 2 → executeTask()
   *   └── activeCount == MAX_CONCURRENT → 停止
   *
   * 任务 1 完成 → activeCount-- → tryFlush()
   *   └── 取出任务 3 → executeTask()
   * ```
   */
  private tryFlush(): void {
    if (!this.gate.isForeground()) return;

    while (this.activeCount < this.MAX_CONCURRENT && this.queue.length > 0) {
      const task = this.queue.shift()!;
      const taskKey = this.getTaskKey(task.adType, task.slotId);

      this.activeCount++;
      this.activeTaskKeys.add(taskKey);

      this.executeTask(task).finally(() => {
        this.activeCount--;
        this.activeTaskKeys.delete(taskKey);
        this.tryFlush();
      });
    }
  }

  /**
   * 执行单个预加载任务
   *
   * 走完整的竞价链路（HybridStrategy.fill），获取就绪实例后存入池中。
   * 预加载失败时静默忽略——预加载是「尽力而为」的优化，
   * 失败不影响正常的展示链路（展示时会走实时竞价）。
   */
  private async executeTask(task: PreloadTask): Promise<void> {
    if (!this.strategy || !this.resolveSlots) return;

    try {
      const slots = this.resolveSlots(task.slotId, task.adType);
      if (slots.length === 0) return;

      const result: FillResult | null = await this.strategy.fill({
        adType: task.adType,
        slots,
        context: {
          source: 'preload',
          nativeAdCount: task.adType === AdType.NATIVE ? 1 : undefined,
        },
      });

      if (result) {
        this.pool.put(task.adType, task.slotId, result.instance, result.ecpm);
      }
    } catch {
      // 预加载失败静默忽略，不影响正常展示链路
      // 理由：预加载是后台优化行为，不应因为预加载失败而产生用户可见的错误
    }
  }

  /**
   * 清空队列（SDK 销毁时调用）
   */
  destroy(): void {
    this.queue = [];
    this.activeTaskKeys.clear();
    this.strategy = null;
    this.resolveSlots = null;
  }

  /**
   * 前台恢复时继续消费积压队列
   */
  resume(): void {
    this.tryFlush();
  }

  private getTaskKey(adType: AdType, slotId: string): string {
    return `${adType}:${slotId}`;
  }
}
