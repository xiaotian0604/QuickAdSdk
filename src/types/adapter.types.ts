/**
 * adapter.types.ts —— 广告适配器接口定义
 *
 * 【模块职责】
 * 定义 IAdAdapter 接口——SDK 与具体广告平台之间的契约层。
 *
 * 【这一版接口的设计变化】
 * 旧版项目把所有广告平台能力抽象成：
 * - requestAd()
 * - loadAd()
 * - destroyAd()
 *
 * 这在“算法层”看起来很整齐，但与快应用官方广告文档的真实能力模型不完全一致：
 * - Banner / 插屏 / 激励视频 是不同的对象创建方式
 * - Native 2.0 则是 preload + report 的数据型接口
 *
 * 因此这里采用折中方案：
 * - 保留 requestAd / loadAd 这套 SDK 内部统一竞价抽象，服务于上层算法
 * - 通过 adType + context，把底层真正映射到按广告类型区分的平台能力
 * - 对 Native 2.0 增加专用上报能力，而不是继续假装它和展示型广告完全一致
 */

import type {
  AdLoadContext,
  AdSlot,
  AdType,
  BidResult,
  NativeAdAsset,
  ReadyAdInstance,
} from './ad.types';

/**
 * 广告适配器接口
 *
 * 所有广告平台适配器必须实现此接口。
 * 这是 SDK 与具体广告平台之间的唯一契约。
 *
 * 【方法调用顺序】
 * 1. requestAd() —— 竞价请求，获取广告数据和 eCPM
 * 2. loadAd()    —— 基于竞价结果，创建并加载广告实例（下载素材等）
 * 3. destroyAd() —— 广告展示完毕后，释放平台资源
 */
export interface IAdAdapter {
  /**
   * 竞价请求（SDK 内部抽象）
   *
   * 快应用官方广告文档并没有提供一个统一的“多广告位竞价接口”，
   * 因此这里的 requestAd 是 SDK 为了保留 Header Bidding / Waterfall 算法而定义的
   * 理论竞价抽象：它可以融合服务端预估值、本地历史值、Mock profile 等信息，
   * 最终产出一个带 eCPM 的候选结果，供上层策略继续决策。
   *
   * 真正的平台广告对象创建发生在 loadAd() 中。
   *
   * @param adType    - 广告类型
   * @param slot      - 要请求的广告位信息
   * @param timeoutMs - 超时时间（ms），超时后应 reject 防止阻塞竞价流程
   * @param context   - 平台相关上下文（Banner 样式 / Native 预加载数量等）
   * @returns 竞价结果，包含实际 eCPM 和平台原始响应数据
   * @throws 网络错误、超时、平台拒绝等异常
   */
  requestAd(
    adType: AdType,
    slot: AdSlot,
    timeoutMs?: number,
    context?: AdLoadContext,
  ): Promise<BidResult>;

  /**
   * 加载广告实例（按广告类型映射到真实平台能力）
   *
   * 这里是平台能力映射的核心：
   * - Banner    -> createBannerAd / style / show / hide
   * - 插屏      -> createInterstitialAd / onLoad / show
   * - 激励视频  -> createRewardedVideoAd / load / show / onClose(isEnded)
   * - Native 2.0 -> preloadAd，返回数据型实例包装
   *
   * 返回的 ReadyAdInstance 仍然是统一实例接口，便于实例池和调度器复用。
   * 但 Native 2.0 会返回 NativeReadyAdInstance 这种更具体的子类型。
   *
   * @param adType    - 广告类型
   * @param bidResult - requestAd() 返回的竞价结果
   * @param context   - 平台相关上下文
   * @returns 已就绪的广告实例
   */
  loadAd(
    adType: AdType,
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<ReadyAdInstance>;

  /**
   * 销毁广告实例
   *
   * 释放平台资源。快应用平台的广告实例必须手动销毁，
   * 否则会导致内存泄漏（平台不会自动 GC 广告相关的原生资源）。
   *
   * @param instance - 要销毁的广告实例
   */
  destroyAd(instance: ReadyAdInstance): void;

  /**
   * 上报 Native 2.0 曝光
   *
   * 展示型广告的曝光由平台对象在 show() 流程中自动产生，
   * 但 Native 2.0 是业务自渲染，SDK 需要显式提供曝光上报接口。
   */
  reportNativeAdShow(slotId: string, adId: string): Promise<void>;

  /**
   * 上报 Native 2.0 点击
   */
  reportNativeAdClick(slotId: string, adId: string): Promise<void>;

  /**
   * 基于广告位预加载 Native 2.0 数据
   *
   * 为了让 Native 2.0 也能融入现有算法和缓存体系，
   * 这里提供显式的 preload 接口给 NativeAd 单元和适配层使用。
   */
  preloadNativeAds(
    slot: AdSlot,
    adCount: number,
    context?: AdLoadContext,
  ): Promise<NativeAdAsset[]>;
}
