/**
 * Rollup 构建配置
 *
 * 【构建目标】
 * 将 TypeScript 源码编译为单个 ES Module 格式的 JS 文件，
 * 供快应用通过 import 语句引入。
 *
 * 【快应用模块系统】
 * 快应用使用 ES Module 语法：
 * ```js
 * import router from '@system.router'
 * import { AdSDK, RewardedVideoAd } from './libs/ad-sdk.js'
 * ```
 * 因此产物必须是 ESM 格式（export / import），不能是 CJS（module.exports / require）。
 *
 * 【技术选型理由】
 * - Rollup：Tree-shaking 最彻底，产物干净无运行时注入（对比 Webpack 的模块加载器开销）
 * - esbuild 插件：替代 tsc 做 TS→JS 转译，速度快 20~100x，最终由 Rollup 做 bundle
 * - 广告模块遵循快应用官方文档：理论上映射到 @service.ad
 * - 网络层理论上映射到 @system.fetch
 *
 * 【包体积控制策略】
 * 1. 宿主平台模块不作为普通 npm 依赖处理
 * 2. Rollup Tree-shaking → 未引用的广告类型代码不会出现在产物中
 * 3. esbuild minify → TS 转译 + 压缩一步完成
 * 4. 目标产物 < 50KB
 */
import esbuild from 'rollup-plugin-esbuild';
import type { RollupOptions } from 'rollup';

const config: RollupOptions = {
  input: 'src/index.ts',

  output: {
    file: 'dist/ad-sdk.js',
    format: 'es',
    sourcemap: true,
    inlineDynamicImports: true,
  },

  plugins: [
    esbuild({
      target: 'es6',
      minify: true,
    }),
  ],

  external: ['@service.ad', '@system.fetch'],
};

export default config;
