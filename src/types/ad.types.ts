/**
 * ad.types.ts —— 广告 SDK 核心类型定义
 *
 * 【模块职责】
 * 这是整个项目里最重要的「共享语言」定义文件，负责统一描述：
 * - SDK 的广告类型、广告位、请求上下文
 * - Hybrid / Bidding / Waterfall 算法流转时使用的竞价结果与填充结果
 * - 各广告形态在快应用官方文档中的理论能力映射
 * - 原生广告 2.0 自渲染场景需要的数据结构
 *
 * 【为什么这个文件会同时包含“算法抽象”和“平台语义”？】
 * 这是本项目最值得在面试中展开的一个点：
 * - 底层平台接口：尽量贴近快应用官方广告文档
 * - 上层调度策略：保留 SDK 化后的竞价/缓存/预加载抽象
 *
 * 两层之间不是简单的一一映射关系，尤其快应用官方广告接口并没有直接暴露
 * 一个“统一竞价接口”。因此这里显式保留了 SDK 内部抽象（BidResult / FillResult），
 * 让上层算法可以统一工作，而底层适配层再去完成“按广告类型映射到官方能力”。
 *
 * 【设计理念】
 * - 所有金额字段（eCPM）统一使用「分」为单位的整数，避免浮点精度问题
 * - 对 Banner / 插屏 / 激励视频 / Native 2.0 使用差异化数据结构，而不是强行完全统一
 * - Native 2.0 走“数据型 API”，这是与传统 show 型广告实例最大的区别
 */

// ═══════════════════════════════════════════════════════════════
// 广告类型枚举
// ═══════════════════════════════════════════════════════════════

/**
 * 广告类型枚举
 *
 * SDK 支持 4 种广告形式，每种有不同的展示场景和实例池容量策略：
 * - BANNER：页面底部/顶部横幅，可同时存在多个
 * - INTERSTITIAL：插屏广告，场景切换时展示
 * - REWARDED_VIDEO：激励视频，用户主动观看换取奖励
 * - NATIVE：原生广告，嵌入 Feed 流中
 */
export enum AdType {
  BANNER         = 'banner',
  INTERSTITIAL   = 'interstitial',
  REWARDED_VIDEO = 'rewarded_video',
  NATIVE         = 'native',
}

/**
 * 需要“展示型实例”的广告类型。
 *
 * Native 2.0 是“数据型广告”，不会参与这个集合。
 */
export type DisplayAdType =
  | AdType.BANNER
  | AdType.INTERSTITIAL
  | AdType.REWARDED_VIDEO;

// ═══════════════════════════════════════════════════════════════
// 广告位相关
// ═══════════════════════════════════════════════════════════════

/**
 * 广告位（Slot）
 *
 * 后端下发的单个广告位信息。同一广告类型可能有多个广告位 ID，
 * 分别对应不同广告联盟（穿山甲、优量汇、百度联盟等）。
 * SDK 通过竞价机制在这些广告位中选出 eCPM 最高的进行展示。
 *
 * @property id - 广告位唯一标识（由后端配置平台分配）
 * @property estimatedEcpm - 服务端预估的 eCPM（分），用于排序和优先级判断
 */
export interface AdSlot {
  id: string;
  estimatedEcpm: number;
}

/**
 * 广告请求参数
 *
 * 业务层调用 loadAd() 时传入的参数，指定要加载的广告类型和广告位。
 *
 * @property adType - 广告类型
 * @property slotId - 广告位分组 ID（对应 SDK 初始化时配置的 slotGroups key）
 */
export interface AdRequest {
  adType: AdType;
  slotId: string;
}

/**
 * Banner 布局样式
 *
 * 快应用 Banner 广告的样式与页面布局强绑定，
 * 因此 SDK 在理论模型上允许“广告实例先准备，再在展示前注入样式”。
 * 这样既能保留实例池/预加载的叙事，又不至于完全违背 Banner 的平台语义。
 */
export interface BannerStyle {
  left?: number;
  top?: number;
  width: number;
  height?: number;
}

/**
 * 一次广告加载的上下文信息
 *
 * 算法层只关心“挑哪个广告位”，但平台层还需要额外上下文：
 * - Banner 的样式
 * - Native 2.0 一次预加载多少条广告
 * - 请求来源（前台主动加载 / 后台预加载）
 */
export interface AdLoadContext {
  bannerStyle?: BannerStyle;
  nativeAdCount?: number;
  source?: 'direct_load' | 'preload';
}

/**
 * 广告配置
 *
 * 传递给策略引擎的完整配置，包含广告类型和该类型下的所有候选广告位。
 * 策略引擎会在这些广告位之间进行竞价或瀑布流选择。
 *
 * @property adType - 广告类型
 * @property slots  - 候选广告位数组（同类型多个，分别对应不同广告联盟）
 */
export interface AdConfig {
  adType: AdType;
  slots: AdSlot[];
  context?: AdLoadContext;
}

// ═══════════════════════════════════════════════════════════════
// 竞价与填充结果
// ═══════════════════════════════════════════════════════════════

/**
 * 竞价结果
 *
 * 单个广告位的竞价返回数据。QuickAppAdapter.requestAd() 的返回值。
 * raw 字段保留平台原始响应，供后续 loadAd() 使用。
 *
 * @property slotId - 对应的广告位 ID
 * @property ecpm   - 实际竞价 eCPM（分）
 * @property raw    - 平台原始响应数据（透传给 loadAd 用于创建广告实例）
 */
export interface BidResult {
  adType: AdType;
  slotId: string;
  ecpm: number;
  raw: Record<string, unknown>;
  provider?: string;
}

/**
 * 广告展示回调集合
 *
 * 广告实例在展示过程中的各种事件回调。
 * 不同广告类型支持的回调不同（如 onReward 仅激励视频有）。
 *
 * @property onReward - 激励视频：用户观看完成，应发放奖励
 * @property onClose  - 广告关闭（用户主动关闭或播放完毕）
 * @property onError  - 展示过程中发生错误
 * @property onClick  - 用户点击了广告
 */
export interface AdCallbacks {
  onReward?: () => void;
  onClose?: () => void;
  onError?: (error: Error) => void;
  onClick?: () => void;
}

/**
 * 已就绪广告实例
 *
 * 这是整个 SDK 流转的核心对象——一个已经完成「竞价 + 素材下载 + 平台 SDK 初始化」
 * 的广告实例，调用 show() 即可立即展示，无需任何额外等待。
 *
 * 【为什么是接口而非具体类？】
 * - 面向接口编程：上层逻辑不关心实例是由 QuickAppAdapter 还是 MockAdAdapter 创建的
 * - 便于单元测试：测试时可以轻松 mock 一个实现了此接口的对象
 *
 * @property show    - 展示广告，传入回调监听展示过程中的事件
 * @property destroy - 销毁广告实例，释放平台资源（快应用要求手动释放，否则内存泄漏）
 */
export interface ReadyAdInstance {
  readonly adType?: AdType;
  show(callbacks: AdCallbacks): void;
  destroy(): void;
}

/**
 * Banner 就绪实例
 *
 * Banner 是唯一一个在展示前仍需要注入布局信息的广告类型。
 * 之所以单独扩展接口，是为了让 BannerAd 单元在不破坏统一调度链路的前提下，
 * 仍然能在真正 show() 前将样式写回到底层平台实例。
 */
export interface BannerReadyAdInstance extends ReadyAdInstance {
  setStyle(style: BannerStyle): void;
  getStyle(): BannerStyle;
}

/**
 * 原生广告 2.0 的应用下载信息
 */
export interface NativeAdAppInfo {
  appName: string;
  packageName?: string;
  developerName?: string;
  versionName?: string;
  versionCode?: number;
  privacyUrl?: string;
  permissionUrl?: string;
  descUrl?: string;
}

/**
 * 原生广告 2.0 的素材类型
 *
 * 这里采用面试友好的抽象命名，便于讲解渲染策略：
 * - small_image：小图文
 * - large_image：大图
 * - three_image：三图
 * - video：视频
 * - app_download：下载类素材
 */
export type NativeMaterialType =
  | 'small_image'
  | 'large_image'
  | 'three_image'
  | 'video'
  | 'app_download';

/**
 * 原生广告 2.0 的交互类型
 */
export type NativeInteractionType =
  | 'browse'
  | 'download';

/**
 * Native 2.0 单条广告数据
 *
 * 这是业务层最终真正要消费的数据。
 * SDK 负责预加载、排序、缓存、曝光/点击上报，业务层负责自渲染。
 */
export interface NativeAdAsset {
  adId: string;
  title: string;
  desc: string;
  icon?: string;
  imgUrlList: string[];
  clickBtnTxt?: string;
  materialType: NativeMaterialType;
  interactionType: NativeInteractionType;
  hasPrivacy: boolean;
  appInfo?: NativeAdAppInfo;
  extra?: Record<string, unknown>;
}

/**
 * Native 2.0 就绪实例
 *
 * 为了尽量复用现有实例池/预加载基础设施，Native 2.0 在 SDK 内部仍被包装成
 * 一个“可缓存对象”。但它对外暴露的核心能力不是 show()，而是：
 * - getAds()：取出可自渲染数据
 * - reportShow() / reportClick()：上报曝光与点击
 *
 * show() 仅作为统一实例接口的占位能力存在，对外不建议业务层直接调用。
 */
export interface NativeReadyAdInstance extends ReadyAdInstance {
  getAds(): NativeAdAsset[];
  reportShow(adId: string): Promise<void>;
  reportClick(adId: string): Promise<void>;
}

/**
 * 填充结果
 *
 * 策略引擎（BiddingEngine / WaterfallEngine / HybridStrategy）的最终输出。
 * 包含一个可直接展示的就绪实例，以及用于数据分析的元信息。
 *
 * @property instance - 已就绪的广告实例（可直接 show）
 * @property ecpm     - 该实例的实际 eCPM（分）
 * @property slotId   - 命中的广告位 ID
 * @property strategy - 填充来源标记，用于上报和分析各策略的表现
 */
export interface FillResult {
  instance: ReadyAdInstance;
  ecpm: number;
  slotId: string;
  strategy: 'bidding' | 'waterfall' | 'pool';
}

/**
 * 内置 Mock Profile
 *
 * 项目定位偏“面试型 SDK”，因此 mock 不只用于测试，
 * 也用于演示不同广告环境下算法策略的行为差异。
 */
export type MockProfileName =
  | 'balanced'
  | 'high_fill'
  | 'high_failure'
  | 'high_latency';

// ═══════════════════════════════════════════════════════════════
// SDK 初始化配置
// ═══════════════════════════════════════════════════════════════

/**
 * SDK 初始化配置
 *
 * 业务方调用 AdSDK.init() 时传入的完整配置。
 * 包含应用身份信息、调试开关、上报地址、广告位分组等。
 *
 * @property appId      - 应用唯一标识（由广告平台分配）
 * @property userId     - 当前用户 ID（用于 AB 实验分桶）
 * @property debug      - 调试模式开关（开启后会输出详细日志）
 * @property mock       - 是否使用 Mock 适配器（开发环境用，不发真实广告请求）
 * @property reportUrl  - 埋点上报服务地址
 * @property slotGroups - 广告位分组配置（key 为分组名，value 为该分组下的广告位数组）
 */
export interface SDKInitConfig {
  appId: string;
  userId: string;
  debug?: boolean;
  mock?: boolean;
  mockProfile?: MockProfileName;
  reportUrl: string;
  slotGroups: Record<string, AdSlot[]>;
}

// ═══════════════════════════════════════════════════════════════
// 错误类型
// ═══════════════════════════════════════════════════════════════

/**
 * 广告填充错误
 *
 * 当所有策略（实例池命中、竞价、瀑布流降级）均未能获取到可展示的广告时抛出。
 * 携带错误码和广告位 ID，便于问题定位。
 */
export class AdFillError extends Error {
  constructor(
    public readonly code: string,
    public readonly slotId: string,
  ) {
    super(`广告填充失败 [${code}] slotId=${slotId}`);
    this.name = 'AdFillError';
  }
}
