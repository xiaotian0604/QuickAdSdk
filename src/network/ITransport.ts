/**
 * ITransport.ts —— 轻量网络传输抽象
 *
 * Reporter 的职责是“批量可靠上报事件”，而不是关心具体通过什么网络模块发出。
 * 为了让 SDK 叙事更贴近快应用官方文档，这里把网络发送抽象为 transport：
 * - 快应用环境：优先使用 @system.fetch
 * - 非快应用环境：可以降级到 XHR，方便测试与本地演示
 */

export interface ITransport {
  postJson(url: string, payload: unknown, timeoutMs?: number): Promise<void>;
}
