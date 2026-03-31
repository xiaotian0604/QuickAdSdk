/**
 * MockAdAdapter.ts —— 多广告类型、确定性可演示的 Mock 适配器
 *
 * 【这一版 Mock 的设计目标】
 * 不是“随便返回一个假广告”，而是让每种广告类型都具备：
 * - 接近真实平台对象的生命周期
 * - 稳定可复现的行为
 * - 可切换的环境 profile（高填充 / 高失败 / 高延迟）
 *
 * 这让项目在面试中更容易讲清楚：
 * “我们不仅做了平台适配，还为算法验证和演示场景设计了一套可控 mock 体系。”
 */

import type { IAdAdapter } from '../src/types/adapter.types';
import {
  AdType,
  type AdLoadContext,
  type AdSlot,
  type BannerReadyAdInstance,
  type BannerStyle,
  type BidResult,
  type MockProfileName,
  type NativeAdAsset,
  type NativeReadyAdInstance,
  type ReadyAdInstance,
} from '../src/types/ad.types';
import {
  MOCK_DISPLAY_CREATIVES,
  MOCK_NATIVE_TEMPLATES,
  MOCK_PROFILES,
  MOCK_SLOTS,
  type MockProfileConfig,
  type MockSlotConfig,
} from './MockData';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const DEFAULT_BANNER_STYLE: BannerStyle = {
  left: 0,
  top: 0,
  width: 750,
  height: 120,
};

export class MockAdAdapter implements IAdAdapter {
  private profile: MockProfileConfig;
  private nativeShowReported = new Set<string>();
  private nativeClickReported = new Set<string>();
  private interstitialRegistry = new Map<string, number>();

  constructor(profile: MockProfileName = 'balanced') {
    this.profile = MOCK_PROFILES[profile];
  }

  async requestAd(
    adType: AdType,
    slot: AdSlot,
    timeoutMs = 800,
    context?: AdLoadContext,
  ): Promise<BidResult> {
    const slotConfig = this.findSlotConfig(slot.id);
    const delay = this.getDelay(slotConfig, adType, context?.source);
    await sleep(Math.min(delay, timeoutMs));

    if (delay > timeoutMs) {
      throw new Error('mock_timeout');
    }

    if (this.shouldFail(adType, slot.id)) {
      throw new Error(`mock_${adType}_request_failed`);
    }

    const creative = MOCK_DISPLAY_CREATIVES[slot.id] ?? MOCK_DISPLAY_CREATIVES.slot_004;

    return {
      adType,
      slotId: slot.id,
      ecpm: this.computeEcpm(adType, slotConfig),
      provider: slotConfig.provider,
      raw: {
        adUnitId: slot.id,
        provider: slotConfig.provider,
        profile: this.profile.name,
        title: creative.title,
        imageUrl: creative.imageUrl,
        description: creative.description,
        bannerStyle: context?.bannerStyle,
        nativeAdCount: context?.nativeAdCount,
      },
    };
  }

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
        throw new Error(`unsupported_mock_ad_type:${adType}`);
    }
  }

  destroyAd(instance: ReadyAdInstance): void {
    instance.destroy();
  }

  async reportNativeAdShow(slotId: string, adId: string): Promise<void> {
    this.nativeShowReported.add(`${slotId}:${adId}`);
  }

  async reportNativeAdClick(slotId: string, adId: string): Promise<void> {
    this.nativeClickReported.add(`${slotId}:${adId}`);
  }

  async preloadNativeAds(
    slot: AdSlot,
    adCount: number,
  ): Promise<NativeAdAsset[]> {
    const slotConfig = this.findSlotConfig(slot.id);
    await sleep(this.getDelay(slotConfig, AdType.NATIVE, 'direct_load'));

    if (this.shouldFail(AdType.NATIVE, slot.id)) {
      throw new Error('mock_native_preload_failed');
    }

    return Array.from({ length: adCount }, (_, index) => {
      const template = MOCK_NATIVE_TEMPLATES[index % MOCK_NATIVE_TEMPLATES.length];
      return {
        ...template,
        adId: `${slot.id}_native_${index + 1}`,
        title: `${template.title} · ${slotConfig.provider}`,
        extra: {
          ...template.extra,
          provider: slotConfig.provider,
          profile: this.profile.name,
        },
      };
    });
  }

  private async createBannerInstance(
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<BannerReadyAdInstance> {
    const style: BannerStyle = {
      ...DEFAULT_BANNER_STYLE,
      ...(context?.bannerStyle ?? {}),
    };
    let visible = false;
    let destroyed = false;
    let currentCallbacks: {
      onClose?: () => void;
      onClick?: () => void;
      onError?: (error: Error) => void;
    } = {};

    return {
      adType: AdType.BANNER,
      show: (callbacks) => {
        if (destroyed) {
          callbacks.onError?.(new Error('mock_banner_destroyed'));
          return;
        }

        visible = true;
        currentCallbacks = callbacks;

        setTimeout(() => {
          if (!visible || destroyed) return;
          currentCallbacks.onClick?.();
        }, 240);

        setTimeout(() => {
          if (!visible || destroyed) return;
          if (this.shouldFail(AdType.BANNER, bidResult.slotId, 'show')) {
            currentCallbacks.onError?.(new Error('mock_banner_show_failed'));
          }
        }, 120);
      },
      destroy: () => {
        visible = false;
        destroyed = true;
        currentCallbacks.onClose?.();
      },
      setStyle: (nextStyle) => {
        Object.assign(style, nextStyle);
      },
      getStyle: () => ({ ...style }),
    };
  }

  private async createInterstitialInstance(
    bidResult: BidResult,
  ): Promise<ReadyAdInstance> {
    const loadId = (this.interstitialRegistry.get(bidResult.slotId) ?? 0) + 1;
    this.interstitialRegistry.set(bidResult.slotId, loadId);

    await sleep(80);

    let currentCallbacks: {
      onClose?: () => void;
      onError?: (error: Error) => void;
    } = {};
    let destroyed = false;

    return {
      adType: AdType.INTERSTITIAL,
      show: (callbacks) => {
        if (destroyed) {
          callbacks.onError?.(new Error('mock_interstitial_destroyed'));
          return;
        }

        currentCallbacks = callbacks;

        setTimeout(() => {
          if (destroyed) return;
          if (this.shouldFail(AdType.INTERSTITIAL, `${bidResult.slotId}:${loadId}`, 'show')) {
            currentCallbacks.onError?.(new Error('mock_interstitial_show_failed'));
            return;
          }

          currentCallbacks.onClose?.();
        }, 860);
      },
      destroy: () => {
        destroyed = true;
      },
    };
  }

  private async createRewardedVideoInstance(
    bidResult: BidResult,
  ): Promise<ReadyAdInstance> {
    await sleep(120);

    let currentCallbacks: {
      onReward?: () => void;
      onClose?: () => void;
      onError?: (error: Error) => void;
    } = {};
    let destroyed = false;

    return {
      adType: AdType.REWARDED_VIDEO,
      show: (callbacks) => {
        if (destroyed) {
          callbacks.onError?.(new Error('mock_rewarded_destroyed'));
          return;
        }

        currentCallbacks = callbacks;

        const isCompleted = this.shouldCompleteRewarded(bidResult.slotId);

        setTimeout(() => {
          if (destroyed) return;
          if (this.shouldFail(AdType.REWARDED_VIDEO, bidResult.slotId, 'show')) {
            currentCallbacks.onError?.(new Error('mock_rewarded_show_failed'));
            return;
          }

          if (isCompleted) {
            currentCallbacks.onReward?.();
          }
        }, 900);

        setTimeout(() => {
          if (destroyed) return;
          currentCallbacks.onClose?.();
        }, isCompleted ? 1280 : 920);
      },
      destroy: () => {
        destroyed = true;
      },
    };
  }

  private async createNativeInstance(
    bidResult: BidResult,
    context?: AdLoadContext,
  ): Promise<NativeReadyAdInstance> {
    const adCount = context?.nativeAdCount ?? 1;
    const ads = await this.preloadNativeAds(
      { id: bidResult.slotId, estimatedEcpm: bidResult.ecpm },
      adCount,
    );

    const localShowReported = new Set<string>();
    const localClickReported = new Set<string>();

    return {
      adType: AdType.NATIVE,
      show: () => {
        // Native 2.0 为业务自渲染，这里不做任何事情
      },
      destroy: () => {
        localShowReported.clear();
        localClickReported.clear();
      },
      getAds: () => ads.map(ad => ({ ...ad })),
      reportShow: async (adId: string) => {
        if (localShowReported.has(adId)) return;
        localShowReported.add(adId);
        await this.reportNativeAdShow(bidResult.slotId, adId);
      },
      reportClick: async (adId: string) => {
        if (localClickReported.has(adId)) return;
        localClickReported.add(adId);
        await this.reportNativeAdClick(bidResult.slotId, adId);
      },
    };
  }

  private findSlotConfig(slotId: string): MockSlotConfig {
    return MOCK_SLOTS.find(slot => slot.id === slotId) ?? MOCK_SLOTS[MOCK_SLOTS.length - 1];
  }

  private computeEcpm(adType: AdType, slot: MockSlotConfig): number {
    const typeBoost = {
      [AdType.BANNER]: -6,
      [AdType.INTERSTITIAL]: 5,
      [AdType.REWARDED_VIDEO]: 14,
      [AdType.NATIVE]: -2,
    }[adType];

    const profileBias = {
      balanced: 0,
      high_fill: 4,
      high_failure: -8,
      high_latency: -3,
    }[this.profile.name];

    const hashBias = (this.hash(`${slot.id}:${adType}:${this.profile.name}`) % 7) - 3;
    return Math.max(1, slot.baseEcpm + typeBoost + profileBias + hashBias);
  }

  private getDelay(
    slot: MockSlotConfig,
    adType: AdType,
    source: AdLoadContext['source'] = 'direct_load',
  ): number {
    const typeOverhead = {
      [AdType.BANNER]: 45,
      [AdType.INTERSTITIAL]: 80,
      [AdType.REWARDED_VIDEO]: 140,
      [AdType.NATIVE]: 110,
    }[adType];

    const preloadDiscount = source === 'preload' ? 25 : 0;
    return Math.round(
      (slot.baseDelayMs + typeOverhead - preloadDiscount) * this.profile.latencyMultiplier,
    );
  }

  private shouldFail(
    adType: AdType,
    key: string,
    phase: 'request' | 'show' = 'request',
  ): boolean {
    const seed = this.hash(`${this.profile.name}:${adType}:${key}:${phase}`) % 100;
    const phaseBoost = phase === 'show' ? 6 : 0;
    return seed < (this.profile.failRate * 100) + phaseBoost;
  }

  private shouldCompleteRewarded(slotId: string): boolean {
    const seed = this.hash(`${this.profile.name}:${slotId}:reward`) % 100;
    return seed < this.profile.rewardedCompleteRate * 100;
  }

  private hash(value: string): number {
    return value.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  }
}
