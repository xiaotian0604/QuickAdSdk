/**
 * LifecycleDecorator.ts —— 方法级自动埋点装饰器
 *
 * 【模块职责】
 * 提供 TypeScript 方法装饰器 @trackLifecycle，
 * 在广告基类（BaseAdUnit）的关键方法上自动注入生命周期埋点逻辑。
 *
 * 【设计模式：装饰器模式（Decorator Pattern）】
 *
 * 传统做法（手动埋点）：
 * ```typescript
 * class RewardedVideoAd {
 *   async load() {
 *     const start = Date.now();
 *     reporter.track('ad_request', { slotId: this.slotId });  // ← 手动埋点
 *     try {
 *       await this.doLoad();
 *       reporter.track('ad_loaded', { duration: Date.now() - start });  // ← 手动埋点
 *     } catch (err) {
 *       reporter.track('ad_error', { error: err.message });  // ← 手动埋点
 *       throw err;
 *     }
 *   }
 * }
 * ```
 *
 * 装饰器做法（自动埋点）：
 * ```typescript
 * class RewardedVideoAd {
 *   @trackLifecycle('ad_request')  // ← 一行注解，自动处理成功和异常的上报
 *   async load() {
 *     await this.doLoad();  // ← 业务代码零侵入，只关注业务逻辑
 *   }
 * }
 * ```
 *
 * 【装饰器的优势】
 * 1. 零侵入：业务代码不包含任何上报逻辑，职责单一
 * 2. 不遗漏：新增广告类型只要继承 BaseAdUnit，自动获得完整埋点
 * 3. 一致性：所有广告类型的埋点格式和时机完全统一
 * 4. 可维护：埋点逻辑集中在此文件，修改一处全局生效
 *
 * 【TS 装饰器原理】
 * @trackLifecycle('ad_request') 作用于方法时：
 * 1. TypeScript 编译器调用 trackLifecycle('ad_request')，返回一个装饰器函数
 * 2. 装饰器函数接收方法的 PropertyDescriptor
 * 3. 将 descriptor.value 替换为一个包装函数
 * 4. 包装函数在原方法执行前后注入埋点逻辑
 */

import { Reporter } from '../reporter/Reporter';

/**
 * 全局 Reporter 引用
 *
 * 由 AdCore 在初始化时通过 setReporterInstance() 注入。
 * 装饰器无法通过依赖注入获取实例（装饰器在类定义时执行，早于实例化），
 * 因此使用模块级变量持有引用。
 */
let reporterInstance: Reporter | null = null;

/**
 * 设置 Reporter 实例
 *
 * 由 AdCore.init() 调用，将初始化好的 Reporter 实例注入到装饰器模块。
 * 必须在任何被装饰的方法执行之前调用。
 */
export function setReporterInstance(reporter: Reporter | null): void {
  reporterInstance = reporter;
}

/**
 * 生命周期自动埋点装饰器
 *
 * 在被装饰的方法执行前后自动记录：
 * - 成功时：上报事件名 + slotId + adType + 耗时
 * - 失败时：上报 ad_error + 错误信息
 *
 * 【使用方式】
 * ```typescript
 * class BannerAd extends BaseAdUnit {
 *   @trackLifecycle('ad_request')
 *   async load(): Promise<void> {
 *     // 业务逻辑...
 *   }
 * }
 * ```
 *
 * 【对 this 上下文的要求】
 * 被装饰的方法所属的类必须有 slotId 和 adType 属性（BaseAdUnit 满足此条件），
 * 装饰器通过 this.slotId 和 this.adType 获取广告位信息。
 *
 * @param eventName - 上报的事件名（如 'ad_request'、'ad_impression'）
 * @returns TypeScript 方法装饰器
 */
export function trackLifecycle(eventName: string) {
  return function (
    _target: unknown,
    _key: string,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor {
    // 保存原始方法的引用
    const original = descriptor.value;

    // 替换为包装方法
    descriptor.value = async function (this: { slotId: string; adType: string }, ...args: unknown[]) {
      const start = Date.now();

      try {
        // 调用原始方法
        const result = await original.apply(this, args);

        // 原始方法成功完成，上报成功事件
        if (reporterInstance) {
          reporterInstance.track(eventName, {
            slotId: this.slotId,
            adType: this.adType,
            durationMs: Date.now() - start,
          });
        }

        return result;
      } catch (err) {
        // 原始方法抛出异常，上报错误事件
        if (reporterInstance) {
          reporterInstance.track('ad_error', {
            slotId: this.slotId,
            adType: this.adType,
            durationMs: Date.now() - start,
            extra: {
              eventName,
              error: (err as Error).message,
            },
          });
        }

        // 重新抛出异常，不吞掉错误——装饰器不应改变方法的异常行为
        throw err;
      }
    };

    return descriptor;
  };
}
