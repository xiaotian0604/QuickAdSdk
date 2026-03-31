/**
 * InterstitialAd.ts —— 插屏广告
 *
 * 【模块职责】
 * 管理插屏广告的加载和展示。
 * 插屏广告是全屏弹出的广告，通常在场景切换时展示（如关卡结束、页面跳转）。
 *
 * 【与激励视频的区别】
 * - 不需要单例：可以同时预加载多个插屏（不同场景的插屏互不冲突）
 * - 不需要状态机：插屏的生命周期简单（load → show → close）
 * - 无 onReward：插屏不涉及奖励逻辑
 *
 * 【继承关系】
 * BaseAdUnit 提供了：
 * - @trackLifecycle 自动埋点（load/show/click 自动上报）
 * - readyInstance 管理
 * - destroy() 资源释放
 *
 * InterstitialAd 只需实现 onLoad()、onShow()、onClick() 即可。
 */

import { BaseAdUnit } from './BaseAdUnit';
import { AdType } from '../types/ad.types';
import type { AdConfig } from '../types/ad.types';
import type { IFillStrategy } from '../strategy/IFillStrategy';
import type { AdInstancePool } from '../pool/AdInstancePool';
import type { PreloadQueue } from '../pool/PreloadQueue';
import type { AppStateGate } from '../core/AppStateGate';

/**
 * 插屏广告配置
 */
export interface InterstitialAdConfig {
  slotId: string;
}

export class InterstitialAd extends BaseAdUnit {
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

  constructor(config: InterstitialAdConfig) {
    super(config.slotId, AdType.INTERSTITIAL);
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
   * 加载插屏广告
   *
   * 流程与 RewardedVideoAd.load() 类似：
   * 1. 先尝试从实例池获取就绪实例
   * 2. 未命中则走竞价链路
   */
  protected async onLoad(): Promise<void> {
    this.gate?.ensureForeground('InterstitialAd.load');

    // 优先从实例池获取
    const pooled = this.pool?.consume(AdType.INTERSTITIAL, this.slotId);
    if (pooled) {
      this.readyInstance = pooled.instance;
      this.preloadQueue?.enqueue({
        slotId: this.slotId,
        adType: AdType.INTERSTITIAL,
        priority: pooled.ecpm,
      });
      return;
    }

    // 走竞价链路
    if (!this.strategy) throw new Error('策略未初始化');

    const slots = this.getSlotsFn?.(this.slotId) ?? [{ id: this.slotId, estimatedEcpm: 0 }];
    const result = await this.strategy.fill({
      adType: AdType.INTERSTITIAL,
      slots,
      context: { source: 'direct_load' },
    });

    if (!result) throw new Error('插屏广告填充失败');
    this.readyInstance = result.instance;
  }

  /**
   * 展示插屏广告
   */
  protected async onShow(): Promise<void> {
    this.gate?.ensureForeground('InterstitialAd.show');

    const instance = this.readyInstance;
    if (!instance) {
      throw new Error('插屏广告未加载，请先调用 load()');
    }

    return new Promise<void>((resolve, reject) => {
      instance.show({
        onClose: () => {
          this.releaseReadyInstance();
          resolve();
        },
        onError: (err) => {
          this.releaseReadyInstance();
          reject(err);
        },
      });
    });
  }

  /**
   * 处理点击事件
   */
  protected async onClick(): Promise<void> {
    // 插屏广告的点击由平台 SDK 内部处理
    // 此方法由 @trackLifecycle('ad_click') 装饰器上报点击事件
  }
}
