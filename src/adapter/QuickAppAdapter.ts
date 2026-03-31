/**
 * QuickAppAdapter.ts —— 快应用官方广告能力映射层
 *
 * 【定位】
 * 这是整个项目里“最像真实平台接入”的模块。
 *
 * 它做两件事：
 * 1. 对下：尽量贴近快应用官方广告文档，把能力映射到 @service.ad
 * 2. 对上：继续服务 SDK 的统一竞价/填充抽象，让 Bidding / Waterfall / Pool
 *    这些更具面试亮点的算法层能够继续复用
 *
 * 【为什么这里仍然保留 requestAd()/loadAd() 两段式？】
 * 因为快应用官方广告接口并没有提供一个统一的“多广告位竞价接口”，
 * 这套两段式是 SDK 为了实现 Header Bidding / Hybrid Strategy 主动定义的中间抽象：
 * - requestAd()：执行“理论竞价”，计算当前广告位的局部胜率和理论 eCPM
 * - loadAd()：再把胜出的候选广告位映射到真实平台对象（Banner / 插屏 / 激励视频 / Native 2.0）
 *
 * 这恰好是本项目很适合在面试中讲的一点：
 * “平台 API 不直接支持统一竞价，但 SDK 可以通过中间抽象把多广告类型统合起来。”
 */

import type { IAdAdapter } from '../types/adapter.types';
import {
  AdType,
  type AdLoadContext,
  type AdCallbacks,
  type AdSlot,
  type BannerReadyAdInstance,
  type BannerStyle,
  type BidResult,
  type NativeAdAsset,
  type NativeReadyAdInstance,
  type ReadyAdInstance,
} from '../types/ad.types';
import { getQuickAppModule } from '../platform/QuickAppModule';

interface QuickAppBannerAd {
  style: Record<string, number>;
  show: () => void;
  hide?: () => void;
  destroy: () => void;
  onLoad?: (callback: () => void) => void;
  onError?: (callback: (err: { errMsg?: string }) => void) => void;
  onClose?: (callback: () => void) => void;
  onResize?: (callback: (res: { width?: number; height?: number }) => void) => void;
}

interface QuickAppInterstitialAd {
  show: () => void;
  destroy?: () => void;
  onLoad: (callback: () => void) => void;
  onError: (callback: (err: { errMsg?: string }) => void) => void;
  onClose: (callback: () => void) => void;
}

interface QuickAppRewardedVideoAd {
  load?: () => void;
  show: () => void;
  destroy?: () => void;
  onLoad: (callback: () => void) => void;
  onError: (callback: (err: { errMsg?: string }) => void) => void;
  onClose: (callback: (res?: { isEnded?: boolean }) => void) => void;
}

interface QuickAppAdService {
  createBannerAd?: (params: {
    adUnitId: string;
    adIntervals?: number;
    style?: Record<string, number>;
  }) => QuickAppBannerAd;
  createInterstitialAd?: (params: {
    adUnitId: string;
  }) => QuickAppInterstitialAd;
  createRewardedVideoAd?: (params: {
    adUnitId: string;
  }) => QuickAppRewardedVideoAd;
  preloadAd?: (params: {
    adUnitId: string;
    type: 'native';
    count?: number;
    success?: (res: { adList?: Record<string, unknown>[] }) => void;
    fail?: (err: { errMsg?: string }) => void;
  }) => void;
  reportAdShow?: (params: {
    adUnitId: string;
    adId: string;
    success?: () => void;
    fail?: (err: { errMsg?: string }) => void;
  }) => void;
  reportAdClick?: (params: {
    adUnitId: string;
    adId: string;
    success?: () => void;
    fail?: (err: { errMsg?: string }) => void;
  }) => void;
}

const DEFAULT_BANNER_STYLE: BannerStyle = {
  left: 0,
  top: 0,
  width: 750,
  height: 120,
};

const AD_TYPE_MULTIPLIER: Record<AdType, number> = {
  [AdType.BANNER]: 0.88,
  [AdType.INTERSTITIAL]: 1.02,
  [AdType.REWARDED_VIDEO]: 1.15,
  [AdType.NATIVE]: 0.95,
};

export class QuickAppAdapter implements IAdAdapter {
  private serviceAd = getQuickAppModule<QuickAppAdService>('@service.ad');

  /**
   * requestAd() —— 理论竞价层
   *
   * 快应用文档没有统一 bid 接口，所以这里做一个“理论上合理”的竞价估值层：
   * - 基础值：服务端配置的 estimatedEcpm
   * - 调整项：广告类型权重
   * - 微调项：slotId 哈希得到的稳定局部信号
   *
   * 这样做的意义不在于“完全真实”，而在于让上层算法拥有可讲述、可复现、
   * 可被 mock 的统一输入。
   */
  async requestAd(
    adType: AdType,
    slot: AdSlot,
    timeoutMs = 800,
    context?: AdLoadContext,
  ): Promise<BidResult> {
    await this.simulateLatency(adType, timeoutMs, context?.source);

    return {
      adType,
      slotId: slot.id,
      ecpm: this.estimateEcpm(adType, slot),
      provider: this.inferProvider(slot.id),
      raw: {
        adUnitId: slot.id,
        adType,
        bannerStyle: context?.bannerStyle,
        nativeAdCount: context?.nativeAdCount,
      },
    };
  }

  /**
   * loadAd() —— 平台对象映射层
   *
   * 这里才是真正与快应用官方广告能力对齐的地方。
   */
  async loadAd(
    adType: AdType,
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<ReadyAdInstance> {
    switch (adType) {
      case AdType.BANNER:
        return this.createBannerInstance(bidResult, context);

      case AdType.INTERSTITIAL:
        return this.createInterstitialInstance(bidResult);

      case AdType.REWARDED_VIDEO:
        return this.createRewardedVideoInstance(bidResult);

      case AdType.NATIVE:
        return this.createNativeInstance(bidResult, context);

      default:
        throw new Error(`不支持的广告类型: ${adType}`);
    }
  }

  destroyAd(instance: ReadyAdInstance): void {
    instance.destroy();
  }

  async reportNativeAdShow(slotId: string, adId: string): Promise<void> {
    await this.invokeNativeReport('reportAdShow', slotId, adId);
  }

  async reportNativeAdClick(slotId: string, adId: string): Promise<void> {
    await this.invokeNativeReport('reportAdClick', slotId, adId);
  }

  async preloadNativeAds(
    slot: AdSlot,
    adCount: number,
    _context?: AdLoadContext,
  ): Promise<NativeAdAsset[]> {
    const serviceAd = this.ensureServiceAd();

    if (!serviceAd.preloadAd) {
      throw new Error('当前快应用广告模块未提供 preloadAd，无法加载 Native 2.0');
    }

    return new Promise((resolve, reject) => {
      serviceAd.preloadAd!({
        adUnitId: slot.id,
        type: 'native',
        count: adCount,
        success: (res) => {
          const adList = (res.adList ?? []).map((raw, index) =>
            this.normalizeNativeAsset(slot.id, raw, index),
          );
          resolve(adList);
        },
        fail: (err) => {
          reject(new Error(err.errMsg ?? 'native_preload_failed'));
        },
      });
    });
  }

  private async createBannerInstance(
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<BannerReadyAdInstance> {
    const serviceAd = this.ensureServiceAd();

    if (!serviceAd.createBannerAd) {
      throw new Error('当前快应用广告模块未提供 createBannerAd');
    }

    const currentStyle: BannerStyle = {
      ...DEFAULT_BANNER_STYLE,
      ...(context?.bannerStyle ?? {}),
    };

    const banner = serviceAd.createBannerAd({
      adUnitId: bidResult.slotId,
      adIntervals: 30,
      style: this.toQuickAppBannerStyle(currentStyle),
    });

    let currentCallbacks: AdCallbacks = {};

    banner.onError?.((err) => {
      currentCallbacks.onError?.(new Error(err.errMsg ?? 'banner_error'));
    });

    banner.onClose?.(() => {
      currentCallbacks.onClose?.();
    });

    banner.onResize?.((res) => {
      if (typeof res.width === 'number') currentStyle.width = res.width;
      if (typeof res.height === 'number') currentStyle.height = res.height;
    });

    banner.onLoad?.(() => {
      // Banner 在快应用里更偏“展示时加载”，这里保留 onLoad 监听用于叙事完整，
      // 但不阻塞实例返回，避免破坏 SDK 的统一实例模型。
    });

    const instance: BannerReadyAdInstance = {
      adType: AdType.BANNER,
      show: (callbacks) => {
        currentCallbacks = callbacks;
        this.applyBannerStyle(banner, currentStyle);
        banner.show();
      },
      destroy: () => {
        banner.destroy();
      },
      setStyle: (style) => {
        Object.assign(currentStyle, style);
        this.applyBannerStyle(banner, currentStyle);
      },
      getStyle: () => ({ ...currentStyle }),
    };

    return instance;
  }

  private async createInterstitialInstance(
    bidResult: BidResult,
  ): Promise<ReadyAdInstance> {
    const serviceAd = this.ensureServiceAd();

    if (!serviceAd.createInterstitialAd) {
      throw new Error('当前快应用广告模块未提供 createInterstitialAd');
    }

    const interstitial = serviceAd.createInterstitialAd({
      adUnitId: bidResult.slotId,
    });

    return new Promise((resolve, reject) => {
      let currentCallbacks: AdCallbacks = {};

      interstitial.onError((err) => {
        const error = new Error(err.errMsg ?? 'interstitial_error');
        if (currentCallbacks.onError) {
          currentCallbacks.onError(error);
          return;
        }
        reject(error);
      });

      interstitial.onClose(() => {
        currentCallbacks.onClose?.();
      });

      interstitial.onLoad(() => {
        resolve({
          adType: AdType.INTERSTITIAL,
          show: (callbacks) => {
            currentCallbacks = callbacks;
            interstitial.show();
          },
          destroy: () => {
            interstitial.destroy?.();
          },
        });
      });
    });
  }

  private async createRewardedVideoInstance(
    bidResult: BidResult,
  ): Promise<ReadyAdInstance> {
    const serviceAd = this.ensureServiceAd();

    if (!serviceAd.createRewardedVideoAd) {
      throw new Error('当前快应用广告模块未提供 createRewardedVideoAd');
    }

    const rewarded = serviceAd.createRewardedVideoAd({
      adUnitId: bidResult.slotId,
    });

    return new Promise((resolve, reject) => {
      let currentCallbacks: AdCallbacks = {};

      rewarded.onError((err) => {
        const error = new Error(err.errMsg ?? 'rewarded_video_error');
        if (currentCallbacks.onError) {
          currentCallbacks.onError(error);
          return;
        }
        reject(error);
      });

      rewarded.onClose((res) => {
        if (res?.isEnded) {
          currentCallbacks.onReward?.();
        }
        currentCallbacks.onClose?.();
      });

      rewarded.onLoad(() => {
        resolve({
          adType: AdType.REWARDED_VIDEO,
          show: (callbacks) => {
            currentCallbacks = callbacks;
            rewarded.show();
          },
          destroy: () => {
            rewarded.destroy?.();
          },
        });
      });

      rewarded.load?.();
    });
  }

  private async createNativeInstance(
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<NativeReadyAdInstance> {
    const adCount = context?.nativeAdCount ?? 1;
    const ads = await this.preloadNativeAds(
      { id: bidResult.slotId, estimatedEcpm: bidResult.ecpm },
      adCount,
      context,
    );

    const reportedShow = new Set<string>();
    const reportedClick = new Set<string>();

    return {
      adType: AdType.NATIVE,
      show: () => {
        // Native 2.0 的核心是“业务自渲染 + 手动曝光/点击上报”，
        // 因此 show() 在这里保留为空实现，仅用于兼容统一实例接口。
      },
      destroy: () => {
        reportedShow.clear();
        reportedClick.clear();
      },
      getAds: () => ads.map(ad => ({ ...ad })),
      reportShow: async (adId: string) => {
        if (reportedShow.has(adId)) return;
        await this.reportNativeAdShow(bidResult.slotId, adId);
        reportedShow.add(adId);
      },
      reportClick: async (adId: string) => {
        if (reportedClick.has(adId)) return;
        await this.reportNativeAdClick(bidResult.slotId, adId);
        reportedClick.add(adId);
      },
    };
  }

  private async invokeNativeReport(
    method: 'reportAdShow' | 'reportAdClick',
    slotId: string,
    adId: string,
  ): Promise<void> {
    const serviceAd = this.ensureServiceAd();
    const fn = serviceAd[method];

    if (!fn) {
      throw new Error(`当前快应用广告模块未提供 ${method}`);
    }

    return new Promise((resolve, reject) => {
      fn.call(serviceAd, {
        adUnitId: slotId,
        adId,
        success: () => resolve(),
        fail: (err: { errMsg?: string }) => reject(new Error(err.errMsg ?? `${method}_failed`)),
      });
    });
  }

  private ensureServiceAd(): QuickAppAdService {
    if (!this.serviceAd) {
      throw new Error('快应用广告模块 @service.ad 不可用');
    }

    return this.serviceAd;
  }

  private estimateEcpm(adType: AdType, slot: AdSlot): number {
    const base = slot.estimatedEcpm;
    const localSignal = (this.hash(`${adType}:${slot.id}`) % 13) - 6;
    return Math.max(
      1,
      Math.round(base * AD_TYPE_MULTIPLIER[adType] + localSignal),
    );
  }

  private inferProvider(slotId: string): string {
    const providers = ['穿山甲', '优量汇', '百度联盟', '快手联盟'];
    return providers[this.hash(slotId) % providers.length];
  }

  private hash(value: string): number {
    return value.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  }

  private async simulateLatency(
    adType: AdType,
    timeoutMs: number,
    source: AdLoadContext['source'],
  ): Promise<void> {
    const baseLatency = {
      [AdType.BANNER]: 45,
      [AdType.INTERSTITIAL]: 80,
      [AdType.REWARDED_VIDEO]: 120,
      [AdType.NATIVE]: 90,
    }[adType];

    const preloadBonus = source === 'preload' ? 20 : 0;
    const latency = Math.min(timeoutMs, baseLatency + preloadBonus);

    await new Promise(resolve => setTimeout(resolve, latency));
  }

  private applyBannerStyle(banner: QuickAppBannerAd, style: BannerStyle): void {
    Object.assign(banner.style, this.toQuickAppBannerStyle(style));
  }

  private toQuickAppBannerStyle(style: BannerStyle): Record<string, number> {
    const output: Record<string, number> = {
      width: style.width,
    };

    if (typeof style.left === 'number') output.left = style.left;
    if (typeof style.top === 'number') output.top = style.top;
    if (typeof style.height === 'number') output.height = style.height;

    return output;
  }

  private normalizeNativeAsset(
    slotId: string,
    raw: Record<string, unknown>,
    index: number,
  ): NativeAdAsset {
    const imageList = Array.isArray(raw.imgUrlList)
      ? raw.imgUrlList.filter((item): item is string => typeof item === 'string')
      : typeof raw.imgUrl === 'string'
        ? [raw.imgUrl]
        : [];

    const appInfo = raw.appInfo && typeof raw.appInfo === 'object'
      ? raw.appInfo as Record<string, unknown>
      : null;

    return {
      adId: typeof raw.adId === 'string' ? raw.adId : `${slotId}_ad_${index + 1}`,
      title: typeof raw.title === 'string' ? raw.title : `原生广告 ${index + 1}`,
      desc: typeof raw.desc === 'string'
        ? raw.desc
        : typeof raw.description === 'string'
          ? raw.description
          : 'Native 2.0 广告文案',
      icon: typeof raw.icon === 'string' ? raw.icon : undefined,
      imgUrlList: imageList,
      clickBtnTxt: typeof raw.clickBtnTxt === 'string' ? raw.clickBtnTxt : '查看详情',
      materialType: this.normalizeMaterialType(raw),
      interactionType: raw.downloadUrl ? 'download' : 'browse',
      hasPrivacy: raw.hasPrivacy === false ? false : true,
      appInfo: appInfo
        ? {
            appName: typeof appInfo.appName === 'string'
              ? appInfo.appName
              : '快应用推广',
            packageName: typeof appInfo.packageName === 'string'
              ? appInfo.packageName
              : undefined,
            developerName: typeof appInfo.developerName === 'string'
              ? appInfo.developerName
              : undefined,
            versionName: typeof appInfo.versionName === 'string'
              ? appInfo.versionName
              : undefined,
            versionCode: typeof appInfo.versionCode === 'number'
              ? appInfo.versionCode
              : undefined,
            privacyUrl: typeof appInfo.privacyUrl === 'string'
              ? appInfo.privacyUrl
              : undefined,
            permissionUrl: typeof appInfo.permissionUrl === 'string'
              ? appInfo.permissionUrl
              : undefined,
            descUrl: typeof appInfo.descUrl === 'string'
              ? appInfo.descUrl
              : undefined,
          }
        : undefined,
      extra: raw,
    };
  }

  private normalizeMaterialType(raw: Record<string, unknown>): NativeAdAsset['materialType'] {
    if (raw.videoUrl) return 'video';
    if (raw.downloadUrl) return 'app_download';
    if (Array.isArray(raw.imgUrlList) && raw.imgUrlList.length >= 3) return 'three_image';
    if (Array.isArray(raw.imgUrlList) && raw.imgUrlList.length >= 1) return 'large_image';
    return 'small_image';
  }
}
