/**
 * lifecycle.types.ts —— 广告生命周期类型定义
 *
 * 【模块职责】
 * 定义广告从请求到销毁的完整生命周期阶段枚举，以及生命周期事件的回调签名。
 *
 * 【生命周期阶段说明】
 * 一个广告实例的完整生命周期如下：
 *
 *   REQUEST → LOADED → IMPRESSION → CLICK（可选）→ CLOSE
 *                ↘ ERROR（任意阶段均可能进入错误状态）
 *
 * 每个阶段转换都会触发对应的埋点上报事件，由 LifecycleDecorator 自动注入。
 */

/**
 * 生命周期阶段枚举
 *
 * 对应广告从创建到销毁的各个关键节点。
 * Reporter 会在每个阶段自动上报对应事件（如 ad_request、ad_loaded 等）。
 *
 * | 阶段       | 触发时机                        | 上报事件名      |
 * |-----------|-------------------------------|----------------|
 * | REQUEST   | 调用 loadAd()                  | ad_request     |
 * | LOADED    | 实例就绪（进入 READY 状态）       | ad_loaded      |
 * | IMPRESSION| 广告开始展示                     | ad_impression  |
 * | CLICK     | 用户点击广告                     | ad_click       |
 * | CLOSE     | 广告关闭                        | ad_close       |
 * | ERROR     | 任意阶段发生异常                  | ad_error       |
 */
export enum LifecyclePhase {
  REQUEST    = 'request',
  LOADED     = 'loaded',
  IMPRESSION = 'impression',
  CLICK      = 'click',
  CLOSE      = 'close',
  ERROR      = 'error',
}

/**
 * 生命周期事件数据
 *
 * 每次生命周期阶段转换时，LifecycleManager 会收集并广播此数据结构。
 * 包含足够的上下文信息供 Reporter 进行埋点上报。
 *
 * @property phase      - 当前生命周期阶段
 * @property slotId     - 广告位 ID
 * @property adType     - 广告类型
 * @property timestamp  - 事件发生的客户端时间戳（ms）
 * @property durationMs - 操作耗时（ms），如加载耗时、展示到关闭的耗时
 * @property errorCode  - 错误码（仅 ERROR 阶段有值）
 * @property errorMsg   - 错误信息（仅 ERROR 阶段有值）
 * @property extra      - 扩展字段，用于携带额外的业务数据
 */
export interface LifecycleEvent {
  phase: LifecyclePhase;
  slotId: string;
  adType: string;
  timestamp: number;
  durationMs?: number;
  errorCode?: string;
  errorMsg?: string;
  extra?: Record<string, unknown>;
}

/**
 * 生命周期回调函数签名
 *
 * 业务方可以通过 LifecycleManager.on() 注册回调，
 * 监听特定阶段的生命周期事件，用于自定义逻辑（如日志、告警等）。
 */
export type LifecycleCallback = (event: LifecycleEvent) => void;
