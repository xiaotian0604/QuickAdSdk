/**
 * EventCollector.ts —— 环形缓冲队列
 *
 * 【模块职责】
 * 作为 Reporter 的本地缓冲层，在网络异常时暂存待上报的事件。
 * 当网络恢复后，Reporter 从此队列中批量取出事件进行上报。
 *
 * 【为什么用环形缓冲而非普通数组？】
 * - 快应用内存受限，不能让事件队列无限增长
 * - 环形缓冲有固定容量上限（默认 200），满了之后新事件覆盖最旧的事件
 * - 保证内存使用始终可控，不会因网络长时间异常导致 OOM
 *
 * 【环形缓冲的工作原理】
 * 维护一个固定长度的数组 + 头尾指针（head/tail）：
 * - 写入（push）：在 tail 位置写入，tail = (tail + 1) % capacity
 * - 读取（drain）：从 head 到 tail 顺序读取所有未消费的事件
 * - 溢出：当 tail 追上 head 时，head 前移（最旧的事件被丢弃）
 *
 * ```
 * 容量 = 5 的环形缓冲示意：
 * ┌───┬───┬───┬───┬───┐
 * │ 0 │ 1 │ 2 │ 3 │ 4 │
 * └───┴───┴───┴───┴───┘
 *   ↑ head          ↑ tail
 * 新事件写入 tail 位置，读取从 head 开始
 * ```
 */

import type { ReportRecord } from './ReportSchema';

export class EventCollector {
  /** 环形缓冲数组，固定长度 */
  private buffer: (ReportRecord | null)[];

  /** 下一次写入的位置 */
  private tail = 0;

  /** 下一次读取的起始位置 */
  private head = 0;

  /** 当前缓冲中的有效事件数量 */
  private count = 0;

  /** 缓冲区容量 */
  private readonly capacity: number;

  /**
   * @param capacity - 环形缓冲容量，默认 200
   *
   * 200 的选择依据：
   * - 单条 ReportRecord 序列化后约 200~300 字节
   * - 200 条 ≈ 40~60KB 内存占用，对快应用来说可接受
   * - 按每秒 2~3 个广告事件计算，可缓冲约 60~100 秒的事件
   */
  constructor(capacity = 200) {
    this.capacity = capacity;
    this.buffer = new Array(capacity).fill(null);
  }

  /**
   * 向缓冲区写入一个事件
   *
   * 如果缓冲区已满，最旧的事件会被覆盖（head 前移）。
   * 这是一个有意的设计取舍：宁可丢失旧事件，也不能让内存无限增长。
   */
  push(record: ReportRecord): void {
    this.buffer[this.tail] = record;
    this.tail = (this.tail + 1) % this.capacity;

    if (this.count < this.capacity) {
      this.count++;
    } else {
      // 缓冲区满了，最旧的事件被新事件覆盖，head 前移
      this.head = (this.head + 1) % this.capacity;
    }
  }

  /**
   * 排出（drain）所有缓冲的事件
   *
   * 返回当前缓冲区中所有未消费的事件，并清空缓冲区。
   * Reporter 的 flush() 方法会调用此函数获取待上报事件。
   *
   * @returns 按时间顺序排列的事件数组（从旧到新）
   */
  drain(): ReportRecord[] {
    if (this.count === 0) return [];

    const records: ReportRecord[] = [];
    let index = this.head;

    for (let i = 0; i < this.count; i++) {
      const record = this.buffer[index];
      if (record) {
        records.push(record);
        this.buffer[index] = null;
      }
      index = (index + 1) % this.capacity;
    }

    // 重置指针
    this.head = 0;
    this.tail = 0;
    this.count = 0;

    return records;
  }

  /**
   * 获取当前缓冲区中的事件数量
   */
  size(): number {
    return this.count;
  }

  /**
   * 缓冲区是否为空
   */
  isEmpty(): boolean {
    return this.count === 0;
  }
}
