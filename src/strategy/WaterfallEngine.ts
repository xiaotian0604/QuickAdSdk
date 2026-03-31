/**
 * WaterfallEngine.ts —— 瀑布流填充引擎
 *
 * 【模块职责】
 * 实现瀑布流（Waterfall）填充策略：按 eCPM 从高到低逐个尝试广告位，
 * 第一个成功的即返回，后续的不再请求。
 *
 * 【瀑布流工作原理】
 * ```
 * 排序后的广告位（eCPM 由高到低）：
 *
 * ① slot_001(穿山甲, eCPM=120)
 *    └── 请求失败 ──► 继续穿透
 * ② slot_002(优量汇, eCPM=85)
 *    └── 请求成功 ──► 返回结果 ✓（后续 slot 不再请求）
 * ③ slot_003(百度联盟, eCPM=60)
 *    └── 未请求（②已成功）
 * ```
 *
 * 【与 Bidding 的对比】
 * | 特性     | Bidding（并发）       | Waterfall（串行）      |
 * |---------|---------------------|----------------------|
 * | 请求方式 | 所有广告位同时请求     | 按 eCPM 排序逐个请求    |
 * | 延迟     | 取决于最慢的请求      | 取决于首个成功的位置      |
 * | 带宽     | 所有请求同时发出，带宽大 | 串行请求，带宽小          |
 * | 兜底能力 | 无内置兜底           | 天然支持逐级降级          |
 * | eCPM    | 选最高的             | 取首个成功的（通常较高）   |
 *
 * 【在 HybridStrategy 中的角色】
 * 瀑布流作为 Bidding 的降级方案：
 * 当 Bidding 阶段超时或全部失败时，退而使用瀑布流确保有广告可展示。
 *
 * 【maxDepth 限制】
 * 最多尝试 5 层（可通过 AB 实验配置）。
 * 为什么不全部尝试？
 * - 靠后的广告位 eCPM 很低，即使成功也收入有限
 * - 串行请求越多，总延迟越大
 * - 5 层已覆盖 95%+ 的有效广告联盟
 */

import type { AdConfig, FillResult } from '../types/ad.types';
import type { IAdAdapter } from '../types/adapter.types';
import type { IFillStrategy } from './IFillStrategy';
import { Reporter } from '../reporter/Reporter';
import { EcpmSorter } from './EcpmSorter';

export class WaterfallEngine implements IFillStrategy {
  /** 最大瀑布流深度 */
  private readonly maxDepth: number;

  /** 广告适配器 */
  private adapter: IAdAdapter;

  /** 上报模块 */
  private reporter: Reporter;

  /**
   * @param adapter  - 广告适配器实例
   * @param reporter - 上报模块实例
   * @param maxDepth - 最大瀑布流深度，默认 5
   */
  constructor(adapter: IAdAdapter, reporter: Reporter, maxDepth = 5) {
    this.adapter = adapter;
    this.reporter = reporter;
    this.maxDepth = maxDepth;
  }

  /**
   * 执行瀑布流填充
   *
   * 【执行流程】
   * 1. 使用 EcpmSorter 对广告位进行融合排序（结合服务端预估和本地历史）
   * 2. 截取前 maxDepth 个广告位
   * 3. 按排序顺序逐个尝试：竞价 → 加载 → 成功则返回
   * 4. 单个广告位失败时记录并继续下一个（不中断）
   * 5. 所有广告位都失败则返回 null
   */
  async fill(config: AdConfig): Promise<FillResult | null> {
    // 融合排序：综合服务端预估和本地历史实测 eCPM
    const sortedSlots = EcpmSorter.sort(config.slots);

    // 截取前 maxDepth 层，避免过多串行请求
    const limited = sortedSlots.slice(0, this.maxDepth);

    // 逐个尝试（串行）
    for (const slot of limited) {
      try {
        // 竞价请求
        const bidResult = await this.adapter.requestAd(
          config.adType,
          slot,
          undefined,
          config.context,
        );

        // eCPM <= 0 说明广告无价值，跳过
        if (!bidResult || bidResult.ecpm <= 0) continue;

        // 加载广告素材，获取就绪实例
        const instance = await this.adapter.loadAd(
          config.adType,
          bidResult,
          config.context,
        );

        // 记录历史 eCPM
        EcpmSorter.recordEcpm(slot.id, bidResult.ecpm);

        this.reporter.track('waterfall_hit', {
          slotId: slot.id,
          ecpm: bidResult.ecpm,
        });

        return {
          instance,
          ecpm: bidResult.ecpm,
          slotId: slot.id,
          strategy: 'waterfall',
        };
      } catch (err) {
        // 单层失败，记录后继续穿透到下一层
        // 这是瀑布流的核心特性：某个广告联盟不可用时自动尝试下一个
        this.reporter.track('waterfall_miss', {
          slotId: slot.id,
          extra: { error: (err as Error).message },
        });
      }
    }

    // 所有层都失败，返回 null（上层会上报 ad_no_fill）
    return null;
  }
}
