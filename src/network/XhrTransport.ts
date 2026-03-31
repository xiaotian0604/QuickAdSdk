import type { ITransport } from './ITransport';

/**
 * XhrTransport.ts —— 非快应用环境降级传输层
 *
 * 这个实现不是本项目想要强调的“官方标准答案”，
 * 但它对 SDK 库的测试性非常有价值：
 * - Node / 浏览器沙盒里可以直接 stub XMLHttpRequest
 * - Reporter 不需要因为缺少 @system.fetch 就完全不可测
 */
export class XhrTransport implements ITransport {
  postJson(url: string, payload: unknown, timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof XMLHttpRequest === 'undefined') {
        reject(new Error('XMLHttpRequest 不可用'));
        return;
      }

      try {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.timeout = timeoutMs;

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            reject(new Error(`上报 HTTP 错误: ${xhr.status}`));
          }
        };

        xhr.onerror = () => reject(new Error('上报网络错误'));
        xhr.ontimeout = () => reject(new Error('上报超时'));
        xhr.send(JSON.stringify(payload));
      } catch (error) {
        reject(error);
      }
    });
  }
}
