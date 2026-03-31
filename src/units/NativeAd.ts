/**
 * NativeAd.ts —— Native 2.0 自渲染广告单元
 *
 * 【为什么 Native 不再继承 BaseAdUnit？】
 * 旧版项目把 Native 也建模成“load -> show -> click”的展示型实例，
 * 但这与快应用官方推荐的原生广告 2.0 语义并不完全一致。
 *
 * Native 2.0 的真实特点是：
 * - SDK 负责预加载广告数据
 * - 业务方负责自行渲染 UI
 * - 曝光与点击需要业务显式上报
 *
 * 因此 Native 2.0 更像“数据型广告单元”，不是传统 show 型广告实例。
 *
 * 【为什么它仍然接入策略/缓存体系？】
 * 因为这正是本项目在面试中的亮点：
 * - 广告形态不同，但上层仍可以共享排序、AB、预加载、实例池等基础设施
 * - SDK 把平台差异收敛在适配层和单元层，而不是让业务自己处理
 */

import { AdType } from '../types/ad.types';
import type {
  AdConfig,
  NativeAdAsset,
  NativeReadyAdInstance,
  ReadyAdInstance,
} from '../types/ad.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import type { AdInstancePool } from '../pool/AdInstancePool';
import type { PreloadQueue } from '../pool/PreloadQueue';
import type { Reporter } from '../reporter/Reporter';
import type { AppStateGate } from '../core/AppStateGate';

export interface NativeAdConfig {
  slotId: string;
}

export class NativeAd {
  public readonly slotId: string;
  public readonly adType = AdType.NATIVE;

  private strategy: IFillStrategy | null = null;
  private pool: AdInstancePool | null = null;
  private preloadQueue: PreloadQueue | null = null;
  private reporter: Reporter | null = null;
  private gate: AppStateGate | null = null;
  private getSlotsFn: ((slotId: string) => AdConfig['slots']) | null = null;

  private readyInstance: NativeReadyAdInstance | null = null;
  private cachedAds: NativeAdAsset[] = [];

  constructor(config: NativeAdConfig) {
    this.slotId = config.slotId;
  }

  initDependencies(deps: {
    strategy: IFillStrategy;
    pool: AdInstancePool;
    preloadQueue: PreloadQueue;
    reporter: Reporter;
    gate: AppStateGate;
    getSlots: (slotId: string) => AdConfig['slots'];
  }): void {
    this.strategy = deps.strategy;
    this.pool = deps.pool;
    this.preloadQueue = deps.preloadQueue;
    this.reporter = deps.reporter;
    this.gate = deps.gate;
    this.getSlotsFn = deps.getSlots;
  }

  /**
   * 加载 Native 2.0 广告数据
   *
   * Native 2.0 返回的是广告数据列表，而非“立即 show 的平台实例”。
   * 但为了继续复用实例池，这里内部仍然缓存一个 NativeReadyAdInstance。
   */
  async load(adCount = 1): Promise<NativeAdAsset[]> {
    this.gate?.ensureForeground('NativeAd.load');

    const pooled = this.pool?.consume(AdType.NATIVE, this.slotId);
    if (pooled && this.isNativeReadyInstance(pooled.instance)) {
      const pooledAds = pooled.instance.getAds();
      if (pooledAds.length >= adCount) {
        this.readyInstance = pooled.instance;
        this.cachedAds = pooledAds;
        this.preloadQueue?.enqueue({
          slotId: this.slotId,
          adType: AdType.NATIVE,
          priority: pooled.ecpm,
        });
        return this.sliceAds(adCount);
      }

      pooled.instance.destroy();
    }

    if (!this.strategy) throw new Error('NativeAd 策略未初始化');

    const slots = this.getSlotsFn?.(this.slotId) ?? [{ id: this.slotId, estimatedEcpm: 0 }];
    const result = await this.strategy.fill({
      adType: AdType.NATIVE,
      slots,
      context: {
        nativeAdCount: adCount,
        source: 'direct_load',
      },
    });

    if (!result || !this.isNativeReadyInstance(result.instance)) {
      throw new Error('Native 2.0 广告填充失败');
    }

    this.readyInstance = result.instance;
    this.cachedAds = result.instance.getAds();
    return this.sliceAds(adCount);
  }

  /**
   * 获取最近一次 load() 返回的广告数据
   */
  getAds(): NativeAdAsset[] {
    return this.cachedAds.map(ad => ({ ...ad }));
  }

  /**
   * 上报曝光
   *
   * 业务方应在真正把广告渲染到页面后显式调用。
   */
  async reportShow(adId: string): Promise<void> {
    this.gate?.ensureForeground('NativeAd.reportShow');

    if (!this.readyInstance) {
      throw new Error('Native 2.0 广告未加载，无法上报曝光');
    }

    await this.readyInstance.reportShow(adId);
    this.reporter?.track('native_ad_show', {
      slotId: this.slotId,
      adType: this.adType,
      extra: { adId },
    });
  }

  /**
   * 上报点击
   */
  async reportClick(adId: string): Promise<void> {
    this.gate?.ensureForeground('NativeAd.reportClick');

    if (!this.readyInstance) {
      throw new Error('Native 2.0 广告未加载，无法上报点击');
    }

    await this.readyInstance.reportClick(adId);
    this.reporter?.track('native_ad_click', {
      slotId: this.slotId,
      adType: this.adType,
      extra: { adId },
    });
  }

  destroy(): void {
    this.readyInstance?.destroy();
    this.readyInstance = null;
    this.cachedAds = [];
  }

  private sliceAds(adCount: number): NativeAdAsset[] {
    return this.cachedAds.slice(0, adCount).map(ad => ({ ...ad }));
  }

  private isNativeReadyInstance(instance: ReadyAdInstance): instance is NativeReadyAdInstance {
    const candidate = instance as Partial<NativeReadyAdInstance>;
    return (
      typeof candidate.getAds === 'function'
      && typeof candidate.reportShow === 'function'
      && typeof candidate.reportClick === 'function'
    );
  }
}
