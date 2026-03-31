/**
 * BannerAd.ts —— Banner 横幅广告
 *
 * 【模块职责】
 * 管理 Banner 广告的加载和展示。
 * Banner 是页面底部/顶部的横幅广告，持续展示直到页面销毁或主动关闭。
 *
 * 【Banner 的特殊性】
 * 与其他广告类型不同，Banner 有额外的布局参数：
 * - width：Banner 宽度（px）
 * - height：Banner 高度（px）
 *
 * Banner 可以同时在页面上展示多个（如顶部和底部各一个），
 * 因此实例池容量配置为 3。
 *
 * 【生命周期】
 * load() → show() → [持续展示] → destroy()
 * Banner 没有明确的 close 事件（除非页面销毁），所以需要业务方主动 destroy。
 */

import { BaseAdUnit } from './BaseAdUnit';
import { AdType } from '../types/ad.types';
import type { AdConfig, BannerReadyAdInstance, ReadyAdInstance } from '../types/ad.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import type { AdInstancePool } from '../pool/AdInstancePool';
import type { PreloadQueue } from '../pool/PreloadQueue';
import type { AppStateGate } from '../core/AppStateGate';

/**
 * Banner 广告配置
 *
 * @property slotId - 广告位 ID
 * @property width  - Banner 宽度（px），快应用中通常为 750（rpx 满屏）
 * @property height - Banner 高度（px），常见值 100 / 150
 */
export interface BannerAdConfig {
  slotId: string;
  width: number;
  height: number;
}

export class BannerAd extends BaseAdUnit {
  /** Banner 宽度 */
  private readonly width: number;

  /** Banner 高度 */
  private readonly height: number;

  /** 填充策略 */
  private strategy: IFillStrategy | null = null;

  /** 实例池 */
  private pool: AdInstancePool | null = null;

  /** 预加载队列 */
  private preloadQueue: PreloadQueue | null = null;

  /** 获取广告位列表的函数 */
  private getSlotsFn: ((slotId: string) => AdConfig['slots']) | null = null;

  /** 前后台门禁 */
  private gate: AppStateGate | null = null;

  constructor(config: BannerAdConfig) {
    super(config.slotId, AdType.BANNER);
    this.width = config.width;
    this.height = config.height;
  }

  /**
   * 注入依赖（由 AdCore 调用）
   */
  initDependencies(deps: {
    strategy: IFillStrategy;
    pool: AdInstancePool;
    preloadQueue: PreloadQueue;
    gate: AppStateGate;
    getSlots: (slotId: string) => AdConfig['slots'];
  }): void {
    this.strategy = deps.strategy;
    this.pool = deps.pool;
    this.preloadQueue = deps.preloadQueue;
    this.gate = deps.gate;
    this.getSlotsFn = deps.getSlots;
  }

  /**
   * 加载 Banner 广告
   */
  protected async onLoad(): Promise<void> {
    this.gate?.ensureForeground('BannerAd.load');

    const pooled = this.pool?.consume(AdType.BANNER, this.slotId);
    if (pooled) {
      this.readyInstance = pooled.instance;
      this.applyBannerStyle(this.readyInstance);
      this.preloadQueue?.enqueue({
        slotId: this.slotId,
        adType: AdType.BANNER,
        priority: pooled.ecpm,
      });
      return;
    }

    if (!this.strategy) throw new Error('策略未初始化');

    const slots = this.getSlotsFn?.(this.slotId) ?? [{ id: this.slotId, estimatedEcpm: 0 }];
    const result = await this.strategy.fill({
      adType: AdType.BANNER,
      slots,
      context: {
        bannerStyle: this.getSize(),
        source: 'direct_load',
      },
    });

    if (!result) throw new Error('Banner 广告填充失败');
    this.readyInstance = result.instance;
    this.applyBannerStyle(this.readyInstance);
  }

  /**
   * 展示 Banner 广告
   *
   * Banner 展示后会持续显示在页面上，直到调用 destroy() 移除。
   */
  protected async onShow(): Promise<void> {
    this.gate?.ensureForeground('BannerAd.show');

    if (!this.readyInstance) {
      throw new Error('Banner 广告未加载，请先调用 load()');
    }

    this.applyBannerStyle(this.readyInstance);

    this.readyInstance.show({
      onClick: () => {
        this.click();
      },
    });
  }

  /**
   * 处理 Banner 点击
   */
  protected async onClick(): Promise<void> {
    // Banner 点击由平台 SDK 处理跳转
  }

  /**
   * 获取 Banner 尺寸信息
   */
  getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  private applyBannerStyle(instance: ReadyAdInstance): void {
    const bannerInstance = instance as Partial<BannerReadyAdInstance>;
    if (typeof bannerInstance.setStyle === 'function') {
      bannerInstance.setStyle(this.getSize());
    }
  }
}
