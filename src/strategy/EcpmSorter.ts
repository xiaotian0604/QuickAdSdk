/**
 * EcpmSorter.ts —— eCPM 融合排序工具
 *
 * 【模块职责】
 * 对广告位列表按 eCPM 进行排序，供瀑布流（WaterfallEngine）使用。
 * 排序结果决定瀑布流的请求顺序——eCPM 最高的广告位最先请求。
 *
 * 【为什么不直接用服务端预估 eCPM 排序？】
 *
 * 问题：服务端预估 eCPM 是基于全量用户的统计值，是一个「静态配置」。
 * 但实际 eCPM 会随时间、用户行为、广告主预算等因素波动。
 *
 * 举例：
 * - 服务端配置：穿山甲预估 eCPM = 120 分
 * - 实际情况：最近 1 小时穿山甲在当前设备上的平均 eCPM = 80 分
 *   （可能是广告主预算耗尽、用户画像不匹配等原因）
 *
 * 如果始终按服务端预估值排序，穿山甲会一直排第一，但实际表现可能不如第二名。
 *
 * 【融合排序算法】
 * ```
 * finalScore = α × historicalAvgEcpm + (1-α) × serverEstimatedEcpm
 * ```
 *
 * - α（alpha）= 历史数据权重，默认 0.6
 * - historicalAvgEcpm：本地记录的该广告位最近 N 次实际 eCPM 均值
 * - serverEstimatedEcpm：服务端下发的预估 eCPM
 *
 * 这样排序既利用了服务端的全局视角，又结合了本地的实际表现，
 * 使瀑布流的请求顺序更准确，减少无效请求。
 */

import type { AdSlot } from '../types/ad.types';

/**
 * 历史 eCPM 存储
 *
 * 简化实现：使用内存 Map 存储每个广告位最近的 eCPM 记录。
 * 生产环境中可以持久化到本地存储（快应用 storage API）。
 *
 * key: slotId
 * value: 最近 N 次实际 eCPM 的数组
 */
const historyStore = new Map<string, number[]>();

/** 每个广告位最多保留的历史记录数 */
const MAX_HISTORY_PER_SLOT = 20;

export class EcpmSorter {
  /**
   * 对广告位按融合 eCPM 排序（降序）
   *
   * 返回一个新数组（不修改原数组），按 finalScore 从高到低排列。
   * WaterfallEngine 按此顺序逐个请求，首个成功即返回。
   *
   * @param slots - 待排序的广告位数组
   * @param alpha - 历史数据权重（0~1），默认 0.6
   * @returns 排序后的广告位数组（新数组，不修改原数组）
   */
  static sort(slots: AdSlot[], alpha = 0.6): AdSlot[] {
    return [...slots].sort(
      (a, b) => EcpmSorter.score(b, alpha) - EcpmSorter.score(a, alpha),
    );
  }

  /**
   * 计算单个广告位的融合 eCPM 分数
   *
   * @param slot  - 广告位
   * @param alpha - 历史数据权重
   * @returns 融合后的 eCPM 分数
   */
  private static score(slot: AdSlot, alpha: number): number {
    const historical = EcpmSorter.getAvgEcpm(slot.id);

    // 无历史数据时，退化为纯服务端预估值（冷启动阶段）
    if (historical === null) return slot.estimatedEcpm;

    // 融合排序：历史实测 × α + 服务端预估 × (1-α)
    return alpha * historical + (1 - alpha) * slot.estimatedEcpm;
  }

  /**
   * 获取某个广告位的历史 eCPM 均值
   *
   * @param slotId - 广告位 ID
   * @returns 历史均值，无记录返回 null
   */
  private static getAvgEcpm(slotId: string): number | null {
    const records = historyStore.get(slotId);
    if (!records || records.length === 0) return null;

    const sum = records.reduce((acc, val) => acc + val, 0);
    return sum / records.length;
  }

  /**
   * 记录一次实际 eCPM（供外部模块在竞价成功后调用）
   *
   * 当一个广告位竞价成功时，调用此方法记录其实际 eCPM。
   * 这些历史数据会影响后续的融合排序结果。
   *
   * 使用滑动窗口策略：超过 MAX_HISTORY_PER_SLOT 条时丢弃最旧的记录。
   *
   * @param slotId - 广告位 ID
   * @param ecpm   - 实际 eCPM（分）
   */
  static recordEcpm(slotId: string, ecpm: number): void {
    const records = historyStore.get(slotId) ?? [];
    records.push(ecpm);

    // 滑动窗口：保留最近 N 条记录
    if (records.length > MAX_HISTORY_PER_SLOT) {
      records.shift();
    }

    historyStore.set(slotId, records);
  }

  /**
   * 清空所有历史记录（SDK 销毁时调用）
   */
  static clear(): void {
    historyStore.clear();
  }
}
