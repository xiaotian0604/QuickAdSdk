/**
 * ReportSchema.ts —— 埋点上报字段定义
 *
 * 【模块职责】
 * 定义所有上报事件的数据结构。
 * 每条上报记录都遵循统一的 ReportRecord 格式，确保数据一致性。
 *
 * 【字段设计原则】
 * - event_name：使用 snake_case 命名，与后端数据仓库字段规范一致
 * - ecpm：使用整数「分」为单位，避免浮点精度问题（100 = ¥1.00）
 * - ts：客户端时间戳（毫秒），后端会基于此做去重和时序分析
 * - duration_ms：操作耗时，用于监控各环节性能
 * - fill_strategy：记录广告的填充来源（bidding/waterfall/pool），
 *   是评估各策略效果的关键字段
 */

/**
 * 上报事件名称枚举
 *
 * 覆盖广告全生命周期和 SDK 内部关键决策点。
 * 每个事件对应一个业务含义明确的数据分析场景。
 */
export enum ReportEventName {
  /** 广告请求发起 */
  AD_REQUEST       = 'ad_request',
  /** 广告加载完成（实例就绪） */
  AD_LOADED        = 'ad_loaded',
  /** 广告开始展示 */
  AD_IMPRESSION    = 'ad_impression',
  /** 用户点击广告 */
  AD_CLICK         = 'ad_click',
  /** 广告关闭 */
  AD_CLOSE         = 'ad_close',
  /** 广告错误 */
  AD_ERROR         = 'ad_error',
  /** 无填充（所有策略均未能获取广告） */
  AD_NO_FILL       = 'ad_no_fill',

  /** 实例池命中（从缓存池直接取到就绪实例，0 延迟） */
  POOL_HIT         = 'pool_hit',
  /** Bidding 竞价胜出 */
  BIDDING_WIN      = 'bidding_win',
  /** Bidding 超时或全部失败，降级到瀑布流 */
  BIDDING_FALLBACK = 'bidding_fallback',
  /** 瀑布流某层命中 */
  WATERFALL_HIT    = 'waterfall_hit',
  /** 瀑布流某层失败，继续穿透下一层 */
  WATERFALL_MISS   = 'waterfall_miss',

  /** 激励视频奖励发放 */
  REWARDED_GRANT   = 'rewarded_grant',
  /** 激励视频加载失败 */
  REWARDED_LOAD_ERROR = 'rewarded_load_error',
  /** 激励视频展示失败 */
  REWARDED_SHOW_ERROR = 'rewarded_show_error',

  /** Native 2.0 曝光上报 */
  NATIVE_AD_SHOW = 'native_ad_show',
  /** Native 2.0 点击上报 */
  NATIVE_AD_CLICK = 'native_ad_click',
}

/**
 * 上报记录数据结构
 *
 * 每条埋点上报都遵循此统一格式。
 * Reporter 负责将 ReportRecord 序列化后通过 XHR 发送到后端。
 *
 * @property eventName    - 事件名称（对应 ReportEventName）
 * @property slotId       - 广告位 ID（可选，部分全局事件无广告位）
 * @property adType       - 广告类型
 * @property ecpm         - 实际 eCPM（分，整数）
 * @property durationMs   - 操作耗时（ms）
 * @property fillStrategy - 填充来源：bidding / waterfall / pool
 * @property errorCode    - 错误码（仅错误事件有值）
 * @property ts           - 客户端时间戳（ms）
 * @property extra        - 扩展字段（灵活携带额外数据）
 */
export interface ReportRecord {
  eventName: string;
  slotId?: string;
  adType?: string;
  ecpm?: number;
  durationMs?: number;
  fillStrategy?: 'bidding' | 'waterfall' | 'pool';
  errorCode?: string;
  ts: number;
  extra?: Record<string, unknown>;
}
