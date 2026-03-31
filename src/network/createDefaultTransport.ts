import type { ITransport } from './ITransport';
import { QuickAppFetchTransport } from './QuickAppFetchTransport';
import { XhrTransport } from './XhrTransport';
import { getQuickAppModule } from '../platform/QuickAppModule';

/**
 * 选择默认传输层
 *
 * 规则很简单：
 * - 有 @system.fetch：优先认为运行在快应用环境
 * - 否则如果有 XMLHttpRequest：退化到 XHR，方便测试
 * - 两者都没有：仍返回 QuickAppFetchTransport，让调用方在真正发送时拿到明确错误
 */
export function createDefaultTransport(): ITransport {
  if (getQuickAppModule('@system.fetch')) {
    return new QuickAppFetchTransport();
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    return new XhrTransport();
  }

  return new QuickAppFetchTransport();
}
