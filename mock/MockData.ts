import type {
  MockProfileName,
  NativeAdAppInfo,
  NativeAdAsset,
  NativeMaterialType,
} from '../src/types/ad.types';

/**
 * MockData.ts —— 面试型广告演示数据中心
 *
 * 【设计目标】
 * 这份 mock 数据不是为了“尽量随机”，而是为了“可复现、可讲解、可演示”。
 * 因此它采用两个维度组织数据：
 * - Slot 维度：不同广告位的基础 eCPM、联盟、基础延迟
 * - Profile 维度：不同环境下的填充率、延迟、激励视频完整观看率
 *
 * 业务上可以很自然地把它讲成：
 * “同一套算法，在高填充 / 高失败 / 高延迟环境下行为会明显不同。”
 */

export interface MockSlotConfig {
  id: string;
  provider: string;
  baseEcpm: number;
  baseDelayMs: number;
}

export interface MockProfileConfig {
  name: MockProfileName;
  description: string;
  failRate: number;
  latencyMultiplier: number;
  rewardedCompleteRate: number;
}

export const MOCK_SLOTS: MockSlotConfig[] = [
  {
    id: 'slot_001',
    provider: '穿山甲',
    baseEcpm: 120,
    baseDelayMs: 140,
  },
  {
    id: 'slot_002',
    provider: '优量汇',
    baseEcpm: 92,
    baseDelayMs: 180,
  },
  {
    id: 'slot_003',
    provider: '百度联盟',
    baseEcpm: 65,
    baseDelayMs: 220,
  },
  {
    id: 'slot_004',
    provider: '快手联盟',
    baseEcpm: 36,
    baseDelayMs: 120,
  },
];

export const MOCK_PROFILES: Record<MockProfileName, MockProfileConfig> = {
  balanced: {
    name: 'balanced',
    description: '默认演示环境：适中填充率、适中延迟、激励视频大多完整观看。',
    failRate: 0.08,
    latencyMultiplier: 1,
    rewardedCompleteRate: 0.82,
  },
  high_fill: {
    name: 'high_fill',
    description: '高填充环境：适合展示 Hybrid Strategy 在高可用广告源下的收益优化。',
    failRate: 0.02,
    latencyMultiplier: 0.9,
    rewardedCompleteRate: 0.9,
  },
  high_failure: {
    name: 'high_failure',
    description: '高失败环境：适合讲解 Waterfall fallback 与实例池兜底价值。',
    failRate: 0.28,
    latencyMultiplier: 1.1,
    rewardedCompleteRate: 0.58,
  },
  high_latency: {
    name: 'high_latency',
    description: '高延迟环境：适合讲解 Bidding timeout、预加载和池化优化。',
    failRate: 0.1,
    latencyMultiplier: 1.9,
    rewardedCompleteRate: 0.76,
  },
};

interface DisplayCreativeSeed {
  title: string;
  description: string;
  imageUrl: string;
}

export const MOCK_DISPLAY_CREATIVES: Record<string, DisplayCreativeSeed> = {
  slot_001: {
    title: '穿山甲广告 - 限时特惠',
    description: '高 eCPM 联盟素材，适合讲竞价胜出场景。',
    imageUrl: 'https://placeholder.pics/svg/300x250',
  },
  slot_002: {
    title: '优量汇广告 - 精品推荐',
    description: '中高 eCPM 联盟素材，适合讲 Hybrid fallback。',
    imageUrl: 'https://placeholder.pics/svg/300x250',
  },
  slot_003: {
    title: '百度联盟广告 - 今日热门',
    description: '中低 eCPM 联盟素材，适合讲 Waterfall 穿透。',
    imageUrl: 'https://placeholder.pics/svg/300x250',
  },
  slot_004: {
    title: '快手联盟广告 - 趣味推荐',
    description: '低 eCPM 兜底联盟素材，适合讲保底填充。',
    imageUrl: 'https://placeholder.pics/svg/300x250',
  },
};

const DEFAULT_APP_INFO: NativeAdAppInfo = {
  appName: 'QuickAd Demo',
  developerName: 'QuickAd Team',
  versionName: '2.0.0',
  versionCode: 200,
  privacyUrl: 'https://example.com/privacy',
  permissionUrl: 'https://example.com/permissions',
  descUrl: 'https://example.com/desc',
};

export const MOCK_NATIVE_TEMPLATES: Array<Omit<NativeAdAsset, 'adId'>> = [
  {
    title: '原生广告 2.0 - 大图推荐',
    desc: '适合在 Feed 中展示的大图素材，用于讲 Native 2.0 自渲染。',
    icon: 'https://placeholder.pics/svg/96',
    imgUrlList: ['https://placeholder.pics/svg/640x320'],
    clickBtnTxt: '立即查看',
    materialType: 'large_image',
    interactionType: 'browse',
    hasPrivacy: true,
    appInfo: DEFAULT_APP_INFO,
    extra: { scene: 'feed_large' },
  },
  {
    title: '原生广告 2.0 - 三图卡片',
    desc: '三图素材适合内容流卡片布局，也适合面试时讲渲染策略差异。',
    icon: 'https://placeholder.pics/svg/96',
    imgUrlList: [
      'https://placeholder.pics/svg/240x160',
      'https://placeholder.pics/svg/240x160',
      'https://placeholder.pics/svg/240x160',
    ],
    clickBtnTxt: '了解详情',
    materialType: 'three_image',
    interactionType: 'browse',
    hasPrivacy: true,
    appInfo: DEFAULT_APP_INFO,
    extra: { scene: 'feed_three_image' },
  },
  {
    title: '原生广告 2.0 - 应用下载',
    desc: '下载类广告适合讲 Native 2.0 与业务转化链路的结合。',
    icon: 'https://placeholder.pics/svg/96',
    imgUrlList: ['https://placeholder.pics/svg/360x360'],
    clickBtnTxt: '立即下载',
    materialType: 'app_download',
    interactionType: 'download',
    hasPrivacy: true,
    appInfo: {
      ...DEFAULT_APP_INFO,
      appName: 'QuickAd Growth',
      packageName: 'com.quickad.growth',
    },
    extra: { scene: 'feed_download' },
  },
];

export function resolveMaterialType(index: number): NativeMaterialType {
  return MOCK_NATIVE_TEMPLATES[index % MOCK_NATIVE_TEMPLATES.length].materialType;
}
