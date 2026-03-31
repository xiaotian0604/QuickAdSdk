/**
 * BaseAdUnit.ts —— 广告基类（模板方法模式）
 *
 * 【模块职责】
 * 定义所有广告类型共享的生命周期骨架，子类只需实现具体的业务逻辑。
 *
 * 【设计模式：模板方法模式（Template Method Pattern）】
 *
 * 模板方法的核心思想：
 * - 父类定义算法的「骨架」（生命周期流程）
 * - 子类填充「可变部分」（具体的加载、展示逻辑）
 * - 公共逻辑（埋点、状态管理）集中在父类，避免重复
 *
 * ```
 * BaseAdUnit（父类 = 骨架）
 *   load()  ──► @trackLifecycle('ad_request')  → onLoad()（子类实现）
 *   show()  ──► @trackLifecycle('ad_impression') → onShow()（子类实现）
 *   click() ──► @trackLifecycle('ad_click')     → onClick()（子类实现）
 *
 * BannerAd（子类 = 填充具体逻辑）
 *   onLoad()  → 调用 adapter 加载 Banner
 *   onShow()  → 渲染到页面指定位置
 *   onClick() → 处理 Banner 点击
 * ```
 *
 * 【与 LifecycleDecorator 的协作】
 * BaseAdUnit 的 load()、show()、onClick() 方法上使用 @trackLifecycle 装饰器。
 * 装饰器自动在方法执行前后注入埋点逻辑（记录耗时、上报事件）。
 * 子类无需关心埋点，只需专注实现业务逻辑。
 *
 * 【继承关系】
 * ```
 * BaseAdUnit（抽象基类）
 *   ├── BannerAd
 *   ├── InterstitialAd
 *   ├── NativeAd
 *   └── RewardedVideoAd（额外增加了单例 + 状态机）
 * ```
 */

import { AdType } from '../types/ad.types';
import type { ReadyAdInstance } from '../types/ad.types';
import { trackLifecycle } from '../lifecycle/LifecycleDecorator';

/**
 * 广告单元基类
 *
 * 所有广告类型的公共父类，定义了标准的广告生命周期。
 * 使用 abstract 关键字强制子类实现具体逻辑。
 *
 * @abstract
 */
export abstract class BaseAdUnit {
  /** 广告位 ID */
  public readonly slotId: string;

  /** 广告类型 */
  public readonly adType: AdType;

  /** 已就绪的广告实例（load 成功后持有，show 时使用） */
  protected readyInstance: ReadyAdInstance | null = null;

  /**
   * @param slotId - 广告位 ID
   * @param adType - 广告类型
   */
  constructor(slotId: string, adType: AdType) {
    this.slotId = slotId;
    this.adType = adType;
  }

  /**
   * 加载广告
   *
   * 模板方法：装饰器自动记录 ad_request 事件（含耗时），
   * 实际加载逻辑由子类的 onLoad() 实现。
   *
   * @trackLifecycle 装饰器的工作原理：
   * 1. 记录开始时间
   * 2. 调用 onLoad()（子类逻辑）
   * 3. 成功：上报 ad_request + 耗时
   * 4. 失败：上报 ad_error + 错误信息
   */
  @trackLifecycle('ad_request')
  async load(): Promise<void> {
    await this.onLoad();
  }

  /**
   * 展示广告
   *
   * 模板方法：装饰器自动记录 ad_impression 事件。
   */
  @trackLifecycle('ad_impression')
  async show(): Promise<void> {
    await this.onShow();
  }

  /**
   * 处理广告点击
   *
   * 模板方法：装饰器自动记录 ad_click 事件。
   */
  @trackLifecycle('ad_click')
  async click(): Promise<void> {
    await this.onClick();
  }

  /**
   * 销毁广告实例
   *
   * 释放持有的广告实例资源。子类可以 override 添加额外的清理逻辑。
   */
  destroy(): void {
    this.releaseReadyInstance();
  }

  // ═══════════════════════════════════════════════════════════
  // 子类必须实现的抽象方法
  // ═══════════════════════════════════════════════════════════

  /** 子类实现：具体的广告加载逻辑 */
  protected abstract onLoad(): Promise<void>;

  /** 子类实现：具体的广告展示逻辑 */
  protected abstract onShow(): Promise<void>;

  /** 子类实现：具体的点击处理逻辑 */
  protected abstract onClick(): Promise<void>;

  /**
   * 释放当前持有的广告实例
   *
   * 子类可在关闭或错误回调中调用，避免实例泄漏或重复展示。
   */
  protected releaseReadyInstance(destroy = true): void {
    if (!this.readyInstance) return;

    if (destroy) {
      this.readyInstance.destroy();
    }

    this.readyInstance = null;
  }
}
