/**
 * IFillStrategy.ts —— 填充策略接口（策略模式）
 *
 * 【模块职责】
 * 定义广告填充策略的统一接口。
 * 所有填充策略（BiddingEngine、WaterfallEngine、HybridStrategy）都实现此接口。
 *
 * 【设计模式：策略模式（Strategy Pattern）】
 *
 * 问题场景：
 * ```
 * if (strategyType === 'bidding') {
 *   return biddingEngine.fill(config);
 * } else if (strategyType === 'waterfall') {
 *   return waterfallEngine.fill(config);
 * } else if (strategyType === 'hybrid') {
 *   return hybridStrategy.fill(config);
 * }
 * ```
 * 每新增一种策略就要修改 if-else，违反开闭原则（OCP）。
 *
 * 策略模式的解法：
 * ```
 * const strategy: IFillStrategy = ABExperiment.getStrategy(adType);
 * return strategy.fill(config);  // 多态调用，无需 if-else
 * ```
 * 新增策略只需实现 IFillStrategy 接口，无需修改调用方代码。
 *
 * 【在 SDK 中的应用】
 * ABExperiment 根据远程配置的 AB 实验分组，动态返回不同的策略实例。
 * AdScheduler 只依赖 IFillStrategy 接口，不关心具体用的是哪种策略。
 * 这使得 SDK 可以通过 AB 实验在线上动态切换竞价策略，无需发版。
 */

import type { AdConfig, FillResult } from '../types/ad.types';

/**
 * 广告填充策略接口
 *
 * 所有策略引擎的统一契约。
 * 接口只有一个方法 fill()，接收广告配置，返回填充结果或 null。
 *
 * @interface IFillStrategy
 */
export interface IFillStrategy {
  /**
   * 执行广告填充
   *
   * 根据传入的广告配置（包含广告类型和候选广告位），
   * 通过特定策略（竞价/瀑布流/混合）获取一个可展示的广告实例。
   *
   * @param config - 广告配置，包含广告类型和候选广告位列表
   * @returns 填充结果（含就绪实例），所有策略均未能获取广告时返回 null
   */
  fill(config: AdConfig): Promise<FillResult | null>;
}
