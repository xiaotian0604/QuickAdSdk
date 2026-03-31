/**
 * ABExperiment.ts —— A/B 实验系统
 *
 * 【模块职责】
 * 从服务端拉取 A/B 实验配置，根据用户分桶返回对应的策略参数。
 * 使得 SDK 的关键参数（竞价超时、瀑布流深度、策略选择）可以通过远程配置动态调整。
 *
 * 【A/B 实验的价值】
 * - 无需发版即可调整竞价策略（如将 Bidding 超时从 300ms 调为 400ms）
 * - 可以在线上对比不同策略的效果（如 hybrid vs bidding_only）
 * - 新策略可以先灰度 10% 用户验证效果，再全量推广
 *
 * 【分桶算法】
 * 使用简单的哈希分桶：hash(userId) % 100 → 0~99
 * 同一 userId 永远落在同一桶中，保证实验结果的一致性。
 *
 * 【配置下发流程】
 * ```
 * SDK 初始化
 *     │
 *     ▼
 * ABExperiment.fetchConfig(userId)
 *     │
 *     ├── hash(userId) % 100 → 得到用户桶号（如 42）
 *     ├── 请求后端：/api/experiment?bucket=42
 *     └── 后端返回该桶号对应的实验配置
 *     │
 *     ▼
 * ABExperiment.getStrategy(adType)
 *     │
 *     └── 根据配置的 strategyByAdType[adType] 返回对应策略实例
 * ```
 *
 * 【默认配置】
 * 如果远程配置拉取失败（网络异常等），使用默认配置兜底。
 * 默认配置经过线上验证，是安全保守的参数值。
 */

import { AdType } from '../types/ad.types';
import type { IAdAdapter } from '../types/adapter.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import { BiddingEngine } from '../strategy/BiddingEngine';
import { WaterfallEngine } from '../strategy/WaterfallEngine';
import { HybridStrategy, type ExperimentConfig } from '../strategy/HybridStrategy';
import { Reporter } from '../reporter/Reporter';

/**
 * 完整的 AB 实验配置
 *
 * @property biddingTimeoutMs  - Bidding 超时时间（ms），实验范围 200~500
 * @property waterfallMaxDepth - 瀑布流最大深度
 * @property strategyByAdType  - 每种广告类型使用的策略
 */
interface FullExperimentConfig extends ExperimentConfig {
  strategyByAdType: Record<AdType, 'hybrid' | 'bidding_only' | 'waterfall_only'>;
}

/**
 * 默认实验配置
 *
 * 经过线上验证的安全参数值，作为远程配置失败时的兜底。
 */
const DEFAULT_CONFIG: FullExperimentConfig = {
  biddingTimeoutMs: 300,
  waterfallMaxDepth: 5,
  strategyByAdType: {
    [AdType.BANNER]:         'hybrid',
    [AdType.INTERSTITIAL]:   'hybrid',
    [AdType.REWARDED_VIDEO]: 'hybrid',
    [AdType.NATIVE]:         'waterfall_only',
  },
};

export class ABExperiment {
  /** 当前生效的实验配置 */
  private config: FullExperimentConfig = { ...DEFAULT_CONFIG };

  /** 广告适配器引用 */
  private adapter: IAdAdapter;

  /** 上报模块引用 */
  private reporter: Reporter;

  constructor(adapter: IAdAdapter, reporter: Reporter) {
    this.adapter = adapter;
    this.reporter = reporter;
  }

  /**
   * 拉取远程实验配置
   *
   * 在 SDK 初始化时调用。通过用户 ID 的哈希值进行分桶，
   * 确保同一用户在不同会话中始终分到同一实验组。
   *
   * @param userId - 当前用户 ID
   */
  async fetchConfig(userId: string): Promise<void> {
    try {
      // 简单哈希分桶：将 userId 的字符码累加后取模 100
      const bucket = this.hash(userId) % 100;

      // 实际生产环境中，这里会请求后端接口获取分桶对应的配置
      // 此处使用简化实现：根据 bucket 值模拟不同分组
      const remote = await this.fetchRemoteConfig(bucket);

      // 合并远程配置（远程配置的字段会覆盖默认值）
      this.config = { ...DEFAULT_CONFIG, ...remote };
    } catch {
      // 远程配置拉取失败，使用默认配置兜底
      // 这是防御性设计：网络异常不应影响 SDK 正常工作
      this.config = { ...DEFAULT_CONFIG };
    }
  }

  /**
   * 根据广告类型获取对应的填充策略实例
   *
   * 此方法是策略模式的核心：根据实验配置返回不同的策略实例。
   * AdScheduler 调用此方法获取策略，然后调用 strategy.fill()。
   *
   * @param adType - 广告类型
   * @returns 对应的填充策略实例
   */
  getStrategy(adType: AdType): IFillStrategy {
    const type = this.config.strategyByAdType[adType];

    switch (type) {
      case 'bidding_only':
        return new BiddingEngine(this.adapter, this.reporter, this.config.biddingTimeoutMs);

      case 'waterfall_only':
        return new WaterfallEngine(this.adapter, this.reporter, this.config.waterfallMaxDepth);

      default:
        return new HybridStrategy(this.adapter, this.reporter, {
          biddingTimeoutMs: this.config.biddingTimeoutMs,
          waterfallMaxDepth: this.config.waterfallMaxDepth,
        });
    }
  }

  /**
   * 获取当前生效的实验配置
   */
  getConfig(): FullExperimentConfig {
    return { ...this.config };
  }

  /**
   * 获取默认混合策略实例（用于预加载队列等内部模块）
   */
  getDefaultStrategy(): IFillStrategy {
    return new HybridStrategy(this.adapter, this.reporter, {
      biddingTimeoutMs: this.config.biddingTimeoutMs,
      waterfallMaxDepth: this.config.waterfallMaxDepth,
    });
  }

  /**
   * 简单哈希函数
   *
   * 将字符串转为数字：累加每个字符的 Unicode 码点值。
   * 同一字符串永远返回同一数字，保证分桶结果的一致性。
   *
   * 注意：这不是加密级哈希，只用于分桶的均匀分布。
   * 对于用户 ID 的均匀分布场景，简单哈希已经足够。
   */
  private hash(str: string): number {
    return str.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  }

  /**
   * 拉取远程配置（简化实现）
   *
   * 生产环境中应替换为真实的 HTTP 请求。
   * 此处模拟不同分桶的配置差异，用于开发和测试。
   */
  private async fetchRemoteConfig(
    _bucket: number,
  ): Promise<Partial<FullExperimentConfig>> {
    // 模拟网络延迟
    await new Promise(resolve => setTimeout(resolve, 50));

    // 默认返回空对象，使用默认配置
    // 生产环境中会根据 bucket 返回不同的实验配置
    return {};
  }
}
