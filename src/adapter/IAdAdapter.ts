/**
 * IAdAdapter.ts —— 广告适配器接口（重导出）
 *
 * 【模块职责】
 * 从 types/adapter.types.ts 重导出 IAdAdapter 接口。
 * 策略引擎层和核心调度层通过此路径引入适配器接口，
 * 而不直接依赖 types 目录，保持分层架构的清晰性。
 *
 * 【为什么要有这个文件？】
 * 遵循「模块即目录」的组织原则：adapter/ 目录下包含接口定义和具体实现。
 * 外部模块通过 adapter/IAdAdapter 获取接口类型，
 * 不需要知道接口实际定义在 types/ 目录中——这是一种封装。
 */

export type { IAdAdapter } from '../types/adapter.types';
