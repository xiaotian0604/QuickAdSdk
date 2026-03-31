/**
 * BiddingEngine.ts —— Header Bidding 并发竞价引擎
 *
 * 【模块职责】
 * 实现纯 Header Bidding 策略：同时向所有候选广告位发起竞价请求，
 * 等待所有结果返回（或超时），选出实际 eCPM 最高的广告进行展示。
 *
 * 【Header Bidding 原理】
 * ```
 *                    ┌── slot_001(穿山甲) ──► ecpm=125 ✓ 最高
 *                    │
 * BiddingEngine ─────┼── slot_002(优量汇) ──► ecpm=82
 *   (并发请求)       │
 *                    └── slot_003(百度)   ──► ecpm=55
 * ```
 *
 * 所有请求同时发出（Promise.allSettled），任一失败不影响其他结果。
 * 选出 eCPM 最高的 slot_001 返回。
 *
 * 【并发请求的关键设计选择】
 *
 * Promise.allSettled vs Promise.all：
 * - Promise.all：任一 reject 就整体 reject → 不适合竞价（一个联盟失败不应影响其他）
 * - Promise.allSettled：所有请求都完成后返回，包含每个的成功/失败状态 → 适合竞价
 *
 * 【超时控制】
 * 使用 Promise.race 与 setTimeout 竞速：
 * - 正常情况：所有竞价在超时前返回，取 eCPM 最高的
 * - 超时情况：超时时间到，以当前已返回的结果为准
 * - 超时用 resolve(null) 而非 reject，保证链路不断
 */

import type { AdConfig, AdSlot, BidResult, FillResult, ReadyAdInstance } from '../types/ad.types';
import type { IAdAdapter } from '../types/adapter.types';
import type { IFillStrategy } from './IFillStrategy';
import { Reporter } from '../reporter/Reporter';
import { EcpmSorter } from './EcpmSorter';

export class BiddingEngine implements IFillStrategy {
  /** 竞价超时时间（毫秒） */
  private readonly timeoutMs: number;

  /** 广告适配器（用于发起实际的竞价请求和广告加载） */
  private adapter: IAdAdapter;

  /** 上报模块 */
  private reporter: Reporter;

  /**
   * @param adapter   - 广告适配器实例
   * @param reporter  - 上报模块实例
   * @param timeoutMs - 竞价超时时间，默认 300ms（可通过 AB 实验调整）
   *
   * 300ms 的选择依据：
   * - 国内 CDN 平均 RTT ≈ 30~80ms
   * - 广告平台服务端处理 ≈ 50~150ms
   * - 300ms 能覆盖 95% 以上的正常请求
   * - 超过 300ms 大概率是网络异常，不值得继续等待
   */
  constructor(adapter: IAdAdapter, reporter: Reporter, timeoutMs = 300) {
    this.adapter = adapter;
    this.reporter = reporter;
    this.timeoutMs = timeoutMs;
  }

  /**
   * 执行 Bidding 填充
   *
   * 【执行流程】
   * 1. 对每个候选广告位，并发发起「竞价 + 平台 SDK 加载」完整链路
   * 2. 使用 Promise.allSettled 等待所有结果（任一失败不影响其他）
   * 3. 用 raceWithTimeout 做超时控制（超时返回 null，不 reject）
   * 4. 从有效结果中选出 eCPM 最高的返回
   * 5. 无有效结果时返回 null
   */
  async fill(config: AdConfig): Promise<FillResult | null> {
    // 为每个候选广告位发起并发竞价（包含完整的「请求 + 加载」链路）
    const bidPromises = config.slots.map(slot =>
      this.bidAndLoad(config.adType, slot, config.context),
    );

    // allSettled + 超时控制
    const results = await this.raceWithTimeout(
      Promise.allSettled(bidPromises),
      this.timeoutMs,
    );

    // 提取有效结果（成功 + eCPM > 0）
    const valid = this.extractValid(results);

    if (valid.length > 0) {
      // 选出 eCPM 最高的作为胜出者
      const winner = valid.sort((a, b) => b.ecpm - a.ecpm)[0];

      // 记录历史 eCPM（供 EcpmSorter 融合排序使用）
      EcpmSorter.recordEcpm(winner.slotId, winner.ecpm);

      this.reporter.track('bidding_win', {
        slotId: winner.slotId,
        ecpm: winner.ecpm,
      });

      return { ...winner, strategy: 'bidding' };
    }

    return null;
  }

  /**
   * 单个广告位的竞价 + 加载
   *
   * 【关键设计】
   * 返回的是已就绪的实例（ReadyAdInstance），而非原始竞价数据。
   * 这意味着 Bidding 阶段每个并发请求走的是完整链路：
   * 竞价请求 → 拿到广告数据 → 触发平台 SDK 加载素材 → 返回就绪实例
   *
   * 这样 Bidding 选出 eCPM 最高者后可以立即展示，无需再等加载。
   *
   * @param slot - 广告位信息
   */
  private async bidAndLoad(
    adType: AdConfig['adType'],
    slot: AdSlot,
    context?: AdConfig['context'],
  ): Promise<FillResult> {
    // 第一步：竞价请求，获取广告数据和实际 eCPM
    const bidResult: BidResult = await this.adapter.requestAd(adType, slot, this.timeoutMs, context);

    // 第二步：基于竞价结果，创建平台广告实例并加载素材
    const instance: ReadyAdInstance = await this.adapter.loadAd(adType, bidResult, context);

    return {
      instance,
      ecpm: bidResult.ecpm,
      slotId: slot.id,
      strategy: 'bidding',
    };
  }

  /**
   * 超时竞速
   *
   * 将目标 Promise 与一个 setTimeout 进行 Promise.race：
   * - 目标先完成 → 返回目标结果
   * - 超时先触发 → 返回 null（不 reject，保证链路不断）
   *
   * 【为什么超时用 resolve(null) 而非 reject？】
   * 因为超时在竞价场景中是「正常情况」，不是错误。
   * 超时只意味着「不继续等了」，上层应该降级到瀑布流，而非抛异常。
   */
  private raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    const timeout = new Promise<null>(resolve =>
      setTimeout(() => resolve(null), ms),
    );
    return Promise.race([promise, timeout]);
  }

  /**
   * 从 allSettled 结果中提取有效的填充结果
   *
   * 过滤条件：
   * 1. Promise 状态为 fulfilled（竞价成功）
   * 2. 结果不为 null
   * 3. eCPM > 0（eCPM 为 0 意味着广告无价值，不展示）
   */
  private extractValid(
    results: PromiseSettledResult<FillResult>[] | null,
  ): FillResult[] {
    if (!results) return [];

    return results
      .filter(
        (r): r is PromiseFulfilledResult<FillResult> => r.status === 'fulfilled',
      )
      .map(r => r.value)
      .filter(r => r && r.ecpm > 0);
  }
}
