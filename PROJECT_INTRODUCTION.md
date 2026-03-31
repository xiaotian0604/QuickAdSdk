# 快应用广告 SDK · 项目简介（简历版）

---

**关键词**：快应用、广告 SDK、Header Bidding、瀑布流、混合竞价、实例预加载池、LRU 缓存、策略模式、门面模式、模板方法、装饰器、单例+状态机、适配器模式、A/B 实验、TypeScript、Rollup、零依赖、eCPM 融合排序、批量上报、指数退避

**项目简介**：自研快应用广告核心 SDK，从 0 到 1 负责架构设计与实现，支撑日均 5 亿+ 广告请求。采用 Header Bidding 与瀑布流混合竞价策略，取同类型多广告位中实际 eCPM 最高者展示；通过「广告实例预加载池」在用户触发展示前完成竞价+素材加载+平台 SDK 初始化，展示时 0 延迟直接 show。支持 Banner / 插屏 / 原生 / 激励视频四种形式，提供生命周期自动埋点、A/B 实验动态下发竞价参数、Mock 适配器与 ESM 产物，供快应用通过 import 引入，核心包压缩后 < 50KB，无第三方运行时依赖。

**技术栈**：TypeScript 5.x · Rollup（esbuild 插件）· ES Module 输出 · 快应用 @system.ad 适配 · 无运行时依赖

---

## 技术要点

- **五层单向架构**：业务接入层（AdSDK 门面）→ 核心调度层（AdCore / EventBus / AdScheduler / ABExperiment）→ 策略引擎层（BiddingEngine / WaterfallEngine / HybridStrategy / EcpmSorter）→ 广告单元层（BaseAdUnit 模板方法 + 四类广告单元）→ 基础设施层（AdInstancePool / PreloadQueue / LifecycleManager / Reporter / QuickAppAdapter）。依赖方向严格自上而下，跨层通信仅通过 EventBus，核心调度层不包含任何平台或竞价算法实现细节。

- **六种设计模式**：门面模式（AdSDK 统一对外 API）、策略模式（IFillStrategy，BiddingEngine / WaterfallEngine / HybridStrategy 可运行时通过 AB 实验切换）、适配器模式（IAdAdapter，QuickAppAdapter 封装 @system.ad 回调为 Promise，MockAdAdapter 用于开发与单测）、模板方法模式（BaseAdUnit 定义 load/show/click 骨架，子类实现 onLoad/onShow/onClick）、装饰器模式（@trackLifecycle 在 BaseAdUnit 方法上自动注入埋点，业务零侵入）、单例+状态机（RewardedVideoAd 全局单例 + IDLE/LOADING/READY/PLAYING/ERROR/CLOSED 六态，非法状态转移直接 throw，杜绝并发 load/show 导致的回调错乱与重复发奖）。

- **实例池 vs 数据缓存**：池中存储的是「已就绪、可直接 show 的 ReadyAdInstance」，而非竞价返回的 JSON 数据。展示时从池中 consume 即用，无需再走平台 SDK 创建与素材加载（约 400ms~1s），实现接近 0 延迟展示；consume 后自动触发 PreloadQueue 补充预加载，保持池温热。

- **Map 实现 O(1) LRU**：利用 ES6 Map 的插入顺序特性，用 delete(key)+set(key,value) 将访问项移到尾部表示「最近使用」，淘汰时取 keys().next().value 即最久未使用；单桶带 TTL（默认 5 分钟）与容量上限，按广告类型分桶（激励视频 1 / 插屏 2 / Banner 3 / 原生 5），淘汰时显式调用 instance.destroy() 释放快应用原生资源，避免内存泄漏。

- **混合竞价流程**：AdScheduler 调度顺序为「实例池命中 → 竞价填充」。竞价阶段由 HybridStrategy 执行：先 BiddingEngine 并发请求所有候选广告位（Promise.allSettled + Promise.race 限时 300ms），取 eCPM 最高者；超时或全失败则降级 WaterfallEngine，按 EcpmSorter 融合排序后的顺序串行请求，首个成功即返回。Bidding 阶段每个请求走完整「requestAd + loadAd」链路，返回 ReadyAdInstance，便于直接展示或入池。

- **eCPM 融合排序**：EcpmSorter 将「服务端预估 eCPM」与「本地历史实测均值」加权：score = α×historical + (1-α)×serverEstimated（默认 α=0.6），无历史时退化为服务端预估值；历史采用滑动窗口（每 slot 最多 20 条），用于瀑布流排序与预加载优先级，减少对单一静态配置的依赖。

- **埋点上报**：EventCollector 环形缓冲（容量 200），防止网络异常时事件无限堆积；Reporter 批量聚合（每 30 条或 3 秒 flush），XHR POST（快应用无 Beacon），失败则指数退避重试（1s/2s/4s，最多 3 次）；LifecycleDecorator 在 BaseAdUnit 的 load/show/click 上自动打点（ad_request / ad_impression / ad_click / ad_error），新增广告类型无需手写上报。

- **零副作用初始化**：init() 仅做模块装配与 AB 实验配置拉取，不发起任何广告请求；所有广告请求延迟到 loadAd() 或各 AdUnit.load() 触发，符合「按需加载」与可测试性。

---

## 难点与解决方案

- **实例预加载池设计**：若只缓存竞价结果（AdData），展示时仍需创建平台实例并加载素材，用户仍要等 400ms~1s。改为缓存「已完成 loadAd 的 ReadyAdInstance」，展示路径变为「池中 consume → show()」，耗时接近 0。实现上由 InstanceBucket 按类型分桶 + LRU + TTL 管理，PreloadQueue 在 consume 后按 eCPM 优先级入队补充，最大并发 2，避免抢占业务流量。

- **混合策略与超时边界**：纯 Bidding 在部分联盟超时或失败时无兜底；纯瀑布流延迟高且无法利用并发。HybridStrategy 先并发 Bidding（allSettled 保证单路失败不影响其他），用 raceWithTimeout(300ms) 控制等待上限，超时以「当前已返回结果」做决策；无有效结果时再走瀑布流，保证填充率。300ms 等关键参数通过 ABExperiment 远程下发，可线上调优。

- **LRU 与资源释放**：快应用广告实例占用原生资源（图片/视频缓冲等），JS GC 无法回收。InstanceBucket 在淘汰或 TTL 过期时显式调用 entry.instance.destroy()，并在 AdInstancePool.destroy() 时遍历所有桶做统一释放，防止泄漏。

- **激励视频并发与状态一致**：同一时刻只能播放一个激励视频（平台与产品双重要求），多入口并发 load/show 会导致回调错乱与重复发奖。RewardedVideoAd 采用全局单例 + 显式状态机：定义合法转移表（如 IDLE→LOADING，LOADING→READY/ERROR），transition() 中非法转移直接 throw，将并发错误前移到编码期；onReward 通过 EventBus 派发，业务只订阅事件不持有实例引用。

- **快应用 API 与异步风格统一**：@system.ad 为回调式（success/fail），与策略层 async/await 风格不符。QuickAppAdapter 将 requestAd/loadAd 封装为 Promise，并在 requestAd 内设 setTimeout 做超时 reject；@system.ad 在 Rollup 中 external，产物保留 import from '@system.ad'，由快应用运行时注入。Mock 环境下通过 init(config, MockAdAdapter) 注入实现 IAdAdapter 的 Mock，无需真实快应用环境即可跑通全链路。

- **A/B 实验与策略可替换**：ABExperiment 按 hash(userId)%100 分桶拉取远程配置，得到 strategyByAdType（hybrid / bidding_only / waterfall_only）及 biddingTimeoutMs、waterfallMaxDepth。getStrategy(adType) 返回对应 IFillStrategy 实现，AdScheduler 仅依赖接口调用 fill()，新增策略或调参无需改调度逻辑，满足开闭原则。

---

## 成果

- 填充率提升约 **+25%**（混合竞价 + 实例池命中），eCPM 提升约 **+18%**（Header Bidding 取最高价）。
- 展示路径优化：实例池命中时展示延迟从 **600ms~1.6s** 降至 **接近 0**，预加载与 consume 后补充机制保证高频场景池命中率。
- SDK 核心包 **< 50KB**（当前构建约 29KB），无第三方运行时依赖，Rollup Tree-shaking + esbuild 压缩，@system.ad 声明 external。
- 支持 **Banner / 插屏 / 原生 / 激励视频** 四种广告形式，统一门面 API（AdSDK.init / loadAd / createXxxAd / getEventBus / destroy），快应用侧通过 `import { AdSDK, RewardedVideoAd } from '...'` 引入，与官方推荐的 ESM 用法一致。
- 教学向注释覆盖各模块职责、设计模式、关键算法（LRU、融合排序、混合调度）与参数选取依据，适合作为架构与工程化简历项目展示。
