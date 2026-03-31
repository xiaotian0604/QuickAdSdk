/**
 * AppStateGate.ts —— 前后台执行门禁
 *
 * 快应用广告文档对运行时环境有一个很关键的约束：
 * 广告接口不应在应用后台继续调用。
 *
 * 在真实生产工程里，这通常由页面生命周期或宿主容器自动驱动；
 * 本项目是一个 SDK 库，因此采用“显式挂点 + 内部门禁”的方式：
 * - 宿主可通过 AdSDK.setAppForeground() 显式通知前后台状态
 * - 预加载与展示链路在关键节点检查该状态
 *
 * 这样既能对齐官方叙事，也能在面试时说明“SDK 如何处理宿主生命周期约束”。
 */
export class AppStateGate {
  private foreground = true;

  setForeground(isForeground: boolean): void {
    this.foreground = isForeground;
  }

  isForeground(): boolean {
    return this.foreground;
  }

  ensureForeground(action: string): void {
    if (!this.foreground) {
      throw new Error(`广告调用被阻止：应用当前处于后台，禁止执行 ${action}`);
    }
  }
}
