/**
 * Reporter.ts —— 埋点上报核心模块
 *
 * 【模块职责】
 * 负责将 SDK 各模块产生的埋点事件可靠地发送到后端数据分析平台。
 * 是整个 SDK 数据驱动决策的基础——没有准确的上报数据，就无法评估
 * 各策略（Bidding/Waterfall/Pool）的实际效果。
 *
 * 【上报策略设计】
 * 1. 事件先进入 EventCollector（环形缓冲队列）进行本地缓冲
 * 2. 触发上报的条件（满足任一即上报）：
 *    - 缓冲事件数达到阈值（默认 30 条）
 *    - 距上次上报超过间隔时间（默认 3 秒）
 * 3. 上报方式：通过 transport 抽象发送，快应用环境优先映射到 @system.fetch
 * 4. 失败重试：指数退避（1s → 2s → 4s），最多 3 次
 *
 * 【为什么不逐条上报？】
 * - 减少 HTTP 请求数量，降低网络开销（广告场景事件频率很高）
 * - 批量上报可以合并网络连接，减少 TCP 握手开销
 * - 快应用的网络请求数有并发限制，批量策略避免占满网络通道
 *
 * 【为什么增加 transport 抽象？】
 * - 快应用官方网络能力应优先映射到 @system.fetch
 * - 但 SDK 又需要在 Node / 本地测试环境中可演示、可回归
 * - transport 让“平台标准答案”和“测试降级实现”能够同时成立
 */

import { EventCollector } from './EventCollector';
import type { ReportRecord } from './ReportSchema';
import type { ITransport } from '../network/ITransport';

export class Reporter {
  /** 事件缓冲器（环形缓冲队列） */
  private collector: EventCollector;

  /** 上报服务地址 */
  private reportUrl = '';

  /** 调试模式标志（开启后在控制台输出上报详情） */
  private debug = false;

  /** 定时上报的计时器引用 */
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  /** 触发批量上报的事件数量阈值 */
  private readonly BATCH_SIZE = 30;

  /** 定时上报间隔（毫秒） */
  private readonly FLUSH_INTERVAL_MS = 3000;

  /** 失败重试最大次数 */
  private readonly MAX_RETRY = 3;

  /** 是否正在上报中（防止并发上报） */
  private flushing = false;

  /** 网络传输层 */
  private transport: ITransport | null = null;

  constructor() {
    this.collector = new EventCollector();
  }

  /**
   * 初始化 Reporter
   *
   * 设置上报地址并启动定时上报计时器。
   * 在 AdCore.init() 中被调用，SDK 整个生命周期只初始化一次。
   *
   * @param reportUrl - 上报服务地址
   * @param debug     - 是否开启调试日志
   */
  init(reportUrl: string, debug = false, transport?: ITransport): void {
    this.reportUrl = reportUrl;
    this.debug = debug;
    this.transport = transport ?? null;

    // 启动定时上报：每 FLUSH_INTERVAL_MS 检查一次是否有待上报事件
    this.flushTimer = setInterval(() => {
      this.flush();
    }, this.FLUSH_INTERVAL_MS);
  }

  /**
   * 记录一个埋点事件
   *
   * 这是 SDK 各模块调用的核心方法。事件先进入缓冲队列，
   * 当队列达到 BATCH_SIZE 时自动触发批量上报。
   *
   * @param eventName - 事件名称（如 'ad_request'、'pool_hit' 等）
   * @param data      - 事件附加数据
   *
   * @example
   * ```typescript
   * reporter.track('pool_hit', { slotId: 'slot_001', ecpm: 120 });
   * reporter.track('ad_error', { errorCode: 'TIMEOUT', slotId: 'slot_002' });
   * ```
   */
  track(eventName: string, data: Partial<Omit<ReportRecord, 'eventName' | 'ts'>> = {}): void {
    const record: ReportRecord = {
      eventName,
      ts: Date.now(),
      ...data,
    };

    this.collector.push(record);

    if (this.debug) {
      console.log(`[Reporter] track: ${eventName}`, record);
    }

    // 缓冲满了，立即触发上报
    if (this.collector.size() >= this.BATCH_SIZE) {
      this.flush();
    }
  }

  /**
   * 批量上报缓冲区中的所有事件
   *
   * 从 EventCollector 中 drain 出所有事件，通过 transport 发送到后端。
   * 支持失败重试（指数退避：1s → 2s → 4s）。
   *
   * 此方法被以下场景调用：
   * 1. 缓冲事件数达到 BATCH_SIZE（track 方法内部触发）
   * 2. 定时器定期触发（每 FLUSH_INTERVAL_MS 一次）
   * 3. SDK 销毁时的最终上报（destroy 方法触发）
   */
  async flush(): Promise<void> {
    // 防止并发上报：如果正在上报中，跳过本次
    if (this.flushing) return;

    const records = this.collector.drain();
    if (records.length === 0) return;

    this.flushing = true;

    try {
      await this.sendWithRetry(records, 0);
    } catch (error) {
      if (this.debug) {
        console.error('[Reporter] 上报最终失败，事件已丢弃:', error);
      }
      // 重试全部失败后，事件丢弃（已从缓冲区 drain 出，不会回填）
      // 这是一个设计取舍：不回填是为了防止缓冲区无限膨胀
    } finally {
      this.flushing = false;
    }
  }

  /**
   * 带指数退避的重试发送
   *
   * 【指数退避（Exponential Backoff）策略】
   * - 第 1 次重试：等待 1 秒（1000 * 2^0）
   * - 第 2 次重试：等待 2 秒（1000 * 2^1）
   * - 第 3 次重试：等待 4 秒（1000 * 2^2）
   *
   * 指数退避的目的是在服务端压力大时避免雪崩——
   * 如果所有客户端都在失败后立即重试，会给服务端造成更大压力。
   *
   * @param records  - 待上报的事件数组
   * @param attempt  - 当前重试次数（从 0 开始）
   */
  private async sendWithRetry(records: ReportRecord[], attempt: number): Promise<void> {
    try {
      await this.send(records);

      if (this.debug) {
        console.log(`[Reporter] 上报成功: ${records.length} 条事件`);
      }
    } catch (error) {
      if (attempt < this.MAX_RETRY) {
        // 指数退避等待
        const delayMs = 1000 * Math.pow(2, attempt);

        if (this.debug) {
          console.warn(
            `[Reporter] 上报失败，${delayMs}ms 后第 ${attempt + 1} 次重试:`,
            error,
          );
        }

        await this.sleep(delayMs);
        return this.sendWithRetry(records, attempt + 1);
      }

      throw error;
    }
  }

  /**
   * 通过 transport 发送上报数据
   *
   * 当前策略：
   * - 快应用环境：优先用 @system.fetch
   * - 测试/本地环境：可降级到 XHR
   *
   * @param records - 待上报的事件数组
   */
  private send(records: ReportRecord[]): Promise<void> {
    if (!this.reportUrl) {
      return Promise.reject(new Error('上报地址未配置'));
    }

    if (!this.transport) {
      return Promise.reject(new Error('上报传输层未初始化'));
    }

    return this.transport.postJson(this.reportUrl, { events: records }, 5000);
  }

  /**
   * 延迟等待（用于重试间的指数退避）
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * 销毁 Reporter
   *
   * 停止定时上报，并执行最后一次 flush 将缓冲区中剩余事件全部上报。
   * 在 AdSDK.destroy() 时调用，确保 SDK 卸载前不丢失事件。
   */
  destroy(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    // 最终上报：确保缓冲区中的事件不丢失
    this.flush();
  }
}
