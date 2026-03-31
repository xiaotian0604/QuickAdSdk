import type { ITransport } from './ITransport';
import { getQuickAppModule } from '../platform/QuickAppModule';

interface QuickAppFetchAPI {
  fetch(options: {
    url: string;
    method?: string;
    data?: string;
    header?: Record<string, string>;
    success?: (res: { code?: number; data?: string }) => void;
    fail?: (err: { code?: number; data?: string; errMsg?: string }) => void;
  }): void;
}

/**
 * QuickAppFetchTransport.ts —— 基于 @system.fetch 的上报实现
 *
 * 快应用官方网络能力以 @system.fetch 为主，这里将 Reporter 的上报逻辑映射到该模块。
 * 对外仍只暴露一个最小 `postJson()` 接口，避免业务模块直接依赖平台细节。
 */
export class QuickAppFetchTransport implements ITransport {
  private readonly fetchModule = getQuickAppModule<QuickAppFetchAPI>('@system.fetch');

  async postJson(url: string, payload: unknown, timeoutMs = 5000): Promise<void> {
    if (!this.fetchModule) {
      throw new Error('@system.fetch 不可用');
    }

    const request = new Promise<void>((resolve, reject) => {
      this.fetchModule!.fetch({
        url,
        method: 'POST',
        header: {
          'Content-Type': 'application/json',
        },
        data: JSON.stringify(payload),
        success: (res) => {
          const code = res.code ?? 200;
          if (code >= 200 && code < 300) {
            resolve();
          } else {
            reject(new Error(`上报 HTTP 错误: ${code}`));
          }
        },
        fail: (err) => {
          reject(new Error(err.errMsg ?? err.data ?? '上报网络错误'));
        },
      });
    });

    const timeout = new Promise<void>((_, reject) => {
      setTimeout(() => reject(new Error('上报超时')), timeoutMs);
    });

    await Promise.race([request, timeout]);
  }
}
