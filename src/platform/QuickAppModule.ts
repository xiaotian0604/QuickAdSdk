/**
 * QuickAppModule.ts —— 快应用系统/服务模块懒加载工具
 *
 * 【为什么需要这一层？】
 * 1. 本项目是一个 SDK 库，不是完整快应用工程，不能在构建时强依赖宿主环境模块
 * 2. 单元测试与 mock 场景运行在 Node 中，顶层静态 import 会直接失败
 * 3. 快应用官方文档采用 `import xxx from '@service.xxx'` / `require('@system.xxx')`
 *    的模块模型，因此这里优先走 require 风格的运行时解析，更贴近官方叙事
 *
 * 这不是“生产级跨端模块系统”，而是一个面试型项目里非常适合展开的话题：
 * “如何在保留官方模块语义的同时，让 SDK 库具备可测试性和可演示性？”
 */

const moduleCache = new Map<string, unknown | null>();

/**
 * 尝试获取一个快应用模块
 *
 * 仅在真正需要该模块时才解析，避免：
 * - mock/测试环境加载 SDK 时立刻崩溃
 * - 构建器把宿主环境模块错误地当作常规 npm 包处理
 */
export function getQuickAppModule<T>(specifier: string): T | null {
  if (moduleCache.has(specifier)) {
    return moduleCache.get(specifier) as T | null;
  }

  let loaded: T | null = null;

  try {
    const load = new Function(
      'specifier',
      'return typeof require === "function" ? require(specifier) : null;',
    ) as (name: string) => T | null;

    loaded = load(specifier);
  } catch {
    loaded = null;
  }

  moduleCache.set(specifier, loaded);
  return loaded;
}

/**
 * 清空模块缓存（测试场景可用）
 */
export function clearQuickAppModuleCache(): void {
  moduleCache.clear();
}
