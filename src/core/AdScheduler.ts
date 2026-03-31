/**
 * AdScheduler.ts —— 广告调度中枢
 *
 * 【模块职责】
 * SDK 的「大脑」，每次 loadAd 请求的核心决策模块。
 * 决定走哪条链路来获取广告：实例池命中 / 竞价填充 / 无填充。
 *
 * 【调度决策流程】
 * ```
 * loadAd(adType, slotId)
 *     │
 *     ▼
 * ① 实例池命中？──YES──► 直接返回就绪实例（0 延迟）
 *     │NO                     └► 触发补充预加载
 *     ▼
 * ② 读取 AB 实验分组 → 获取填充策略
 *     │
 *     ▼
 * ③ 执行竞价 strategy.fill()
 *     │
 *     ├─ 有结果 ──► 存入实例池 → 返回就绪实例
 *     │
 *     └─ 无结果 ──► 上报 ad_no_fill → 抛出 AdFillError
 * ```
 *
 * 【性能优先级】
 * 1. 实例池命中（0ms）—— 最优路径
 * 2. Bidding 竞价（~300ms）—— 常规路径
 * 3. Waterfall 降级（~500ms）—— 兜底路径
 *
 * AdScheduler 的职责是按上述优先级尝试，尽可能走最快的路径。
 *
 * 【设计原则】
 * - AdScheduler 本身不包含任何竞价逻辑，只做调度决策
 * - 具体竞价由 IFillStrategy 的实现类执行
 * - 策略的选择由 ABExperiment 根据远程配置决定
 * - 三者的职责清晰分离：调度 / 竞价 / 策略选择
 */

import type { AdRequest, ReadyAdInstance } from '../types/ad.types';
import { AdFillError } from '../types/ad.types';
import type { SDKInitConfig } from '../types/ad.types';
import { AdInstancePool } from '../pool/AdInstancePool';
import { PreloadQueue } from '../pool/PreloadQueue';
import { ABExperiment } from './ABExperiment';
import { Reporter } from '../reporter/Reporter';
import type { AppStateGate } from './AppStateGate';

export class AdScheduler {
  /** 实例池 */
  private pool: AdInstancePool;

  /** 预加载队列 */
  private preloadQueue: PreloadQueue;

  /** AB 实验模块 */
  private abExperiment: ABExperiment;

  /** 上报模块 */
  private reporter: Reporter;

  /** SDK 初始化配置 */
  private sdkConfig: SDKInitConfig;

  /** 前后台门禁 */
  private gate: AppStateGate;

  constructor(deps: {
    pool: AdInstancePool;
    preloadQueue: PreloadQueue;
    abExperiment: ABExperiment;
    reporter: Reporter;
    sdkConfig: SDKInitConfig;
    gate: AppStateGate;
  }) {
    this.pool = deps.pool;
    this.preloadQueue = deps.preloadQueue;
    this.abExperiment = deps.abExperiment;
    this.reporter = deps.reporter;
    this.sdkConfig = deps.sdkConfig;
    this.gate = deps.gate;
  }

  /**
   * 调度广告加载
   *
   * 这是 SDK 所有广告加载请求的入口。
   * 按照「实例池命中 → 竞价填充」的优先级尝试获取广告。
   *
   * @param request - 广告请求参数（adType + slotId）
   * @returns 已就绪的广告实例
   * @throws AdFillError 当所有策略都无法获取广告时
   */
  async schedule(request: AdRequest): Promise<ReadyAdInstance> {
    this.gate.ensureForeground('AdScheduler.schedule');

    const { adType, slotId } = request;

    // ═══════════════════════════════════════════════════════
    // 路径 ①：实例池命中（最优路径，0 延迟）
    // ═══════════════════════════════════════════════════════
    const pooled = this.pool.consume(adType, slotId);
    if (pooled) {
      // 消费后触发补充预加载，保持池中始终有备用实例
      this.preloadQueue.enqueue({
        slotId,
        adType,
        priority: pooled.ecpm,
      });
      return pooled.instance;
    }

    // ═══════════════════════════════════════════════════════
    // 路径 ②：读取 AB 实验分组，获取对应的填充策略
    // ═══════════════════════════════════════════════════════
    const strategy = this.abExperiment.getStrategy(adType);

    // ═══════════════════════════════════════════════════════
    // 路径 ③：执行竞价
    // ═══════════════════════════════════════════════════════
    const slots = this.getSlots(slotId);
    const result = await strategy.fill({
      adType,
      slots,
      context: { source: 'direct_load' },
    });

    if (!result) {
      // 所有策略都无法获取广告
      this.reporter.track('ad_no_fill', { slotId, adType });
      throw new AdFillError('NO_FILL', slotId);
    }

    // 当前请求拿到的实例会直接返回给业务层使用，不能再放回池里复用。
    // 这里改为异步补充一个新的预加载实例，避免把活实例错误缓存。
    this.preloadQueue.enqueue({
      slotId,
      adType,
      priority: result.ecpm,
    });

    return result.instance;
  }

  /**
   * 获取广告位分组
   *
   * 根据 slotId 从 SDK 配置中查找对应的广告位列表。
   * 同一广告位分组包含多个广告位 ID（对应不同广告联盟），
   * 这些广告位会参与竞价竞争。
   *
   * @param slotId - 广告位分组 ID
   * @returns 该分组下的所有广告位
   */
  getSlots(slotId: string) {
    return this.sdkConfig.slotGroups[slotId] ?? [{ id: slotId, estimatedEcpm: 0 }];
  }
}
