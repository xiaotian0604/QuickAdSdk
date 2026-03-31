# AD SDK · 快应用广告核心 SDK 架构设计文档

> TypeScript 编写 · Rollup 编译输出 JS · 快应用平台专属 · Header Bidding + 瀑布流混合策略 · v2.0

---

## 一、项目定位与概述

本 SDK 是公司快应用广告变现体系的核心基础设施，由本人从 0 到 1 负责设计与实现。

**定位**：专为快应用平台设计的广告 SDK，TypeScript 编写，Rollup 编译输出 JS 供快应用直接引入。无第三方运行时依赖，核心包压缩后 < 50KB。

**核心能力**：

- 瀑布流 + Header Bidding 混合竞价，取同类型多广告位中实际 eCPM 最高的广告展示
- 广告实例预加载池：提前完成广告加载，展示时 0 延迟直接 show
- 广告生命周期管理 + 自动埋点上报
- A/B 实验动态下发竞价策略参数

| 指标 | 数值 | 说明 |
|------|------|------|
| 日均广告请求量 | 5 亿+ | 覆盖快应用全量流量入口 |
| SDK 核心包体积 | < 50 KB | 无第三方依赖，Rollup Tree-shaking |
| 填充率提升 | +25% | 混合竞价 + 实例预加载策略 |
| eCPM 提升 | +18% | Header Bidding 预竞价机制 |
| 支持广告形式 | 4 种 | Banner / 插屏 / 原生 / 激励视频 |

### 技术选型理由

| 技术 | 选型 | 为什么这么选 |
|------|------|-------------|
| 语言 | TypeScript | 类型约束在编译期拦截广告配置错误；输出 JS 快应用直接可用 |
| 构建 | Rollup + esbuild | Tree-shaking 彻底；esbuild 转译 TS 比 tsc 快 20-100x；产物干净无运行时注入 |
| 并发控制 | Promise.race + Promise.allSettled | 原生 API 零依赖，allSettled 保证 Bidding 阶段任一失败不影响其他竞价 |
| 缓存结构 | Map 实现 LRU | 快应用内存受限，Map 的插入顺序特性可用 delete+set 实现 O(1) LRU，无需维护链表指针 |
| 上报 | XHR + 本地队列 | 快应用不支持 Beacon API，用 XHR + 批量队列 + 指数退避重试保障可靠性 |

---

## 二、整体架构设计

### 2.1 五层分层架构

```
┌──────────────────────────────────────────────────────────────────┐
│               L1  业务接入层  Application Layer                    │
│       AdSDK.init()  /  AdSDK.loadAd()  /  AdSDK.showAd()         │
│                   统一对外 API，门面模式隐藏内部复杂度               │
├──────────────────────────────────────────────────────────────────┤
│               L2  核心调度层  Core Layer                           │
│    AdCore（初始化/配置）                                           │
│    EventBus（跨模块事件通信）                                      │
│    AdScheduler（调度决策：缓存命中 / 竞价 / 降级）                  │
│    ABExperiment（策略参数动态下发）                                 │
├──────────────────────────────────────────────────────────────────┤
│               L3  策略引擎层  Strategy Layer                       │
│    BiddingEngine（并发竞价 + 超时控制）                             │
│    WaterfallEngine（eCPM 排序串行请求）                             │
│    HybridStrategy（混合调度：Bidding 优先 + 超时降级瀑布流）         │
├──────────────────────────────────────────────────────────────────┤
│               L4  广告单元层  Unit Layer                           │
│    BaseAdUnit（模板方法：定义生命周期 + 自动埋点）                   │
│    RewardedVideoAd（全局单例 + 5 态状态机）                         │
│    InterstitialAd  ·  BannerAd  ·  NativeAd                      │
├──────────────────────────────────────────────────────────────────┤
│               L5  基础设施层  Infrastructure Layer                 │
│    AdInstancePool（已就绪广告实例的 LRU 缓存池）                    │
│    PreloadQueue（优先级预加载队列）                                 │
│    LifecycleManager + LifecycleDecorator（生命周期 + 自动埋点）     │
│    Reporter（批量上报 + 指数退避重试）                              │
│    QuickAppAdapter（快应用原生广告 API 封装）                       │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 核心设计原则

- **单向依赖**：上层调用下层，禁止反向依赖和循环引用
- **事件解耦**：跨层通信统一通过 EventBus，模块间不直接持有实例引用
- **策略可替换**：BiddingEngine / WaterfallEngine 均实现 `IFillStrategy` 接口，运行时可通过 AB 实验切换
- **面向接口**：QuickAppAdapter 实现 `IAdAdapter` 接口，便于 Mock 注入和单测
- **防御性容错**：每个模块独立 try/catch，单模块异常不中断整体链路
- **零副作用初始化**：`init()` 阶段不发任何网络请求，全部延迟到 `loadAd()` 触发

### 2.3 模块依赖关系

```
AdSDK（入口）
  └── AdCore
        ├── EventBus               ← 所有跨模块事件通信
        ├── ABExperiment           ← 策略参数
        └── AdScheduler
              ├── AdInstancePool   ← 优先命中
              ├── PreloadQueue     ← 缓存命中后触发补充
              ├── HybridStrategy
              │     ├── BiddingEngine   → QuickAppAdapter
              │     └── WaterfallEngine → QuickAppAdapter
              └── LifecycleManager
                    └── Reporter
```

---

## 三、文件结构

```
ad-sdk/
├── src/
│   ├── index.ts                      # 对外入口，暴露 AdSDK 门面类
│   │
│   ├── types/
│   │   ├── ad.types.ts               # 核心类型：AdConfig / BidResult / AdInstance 等
│   │   ├── lifecycle.types.ts        # 生命周期事件枚举 & 回调签名
│   │   └── adapter.types.ts          # IAdAdapter 接口定义（便于 Mock 注入）
│   │
│   ├── core/
│   │   ├── AdCore.ts                 # SDK 初始化、全局配置、模块装配
│   │   ├── EventBus.ts               # 类型安全的发布订阅事件总线
│   │   ├── AdScheduler.ts            # 调度中枢：缓存命中 → 竞价 → 降级
│   │   └── ABExperiment.ts           # A/B 实验：拉取并缓存策略参数分组
│   │
│   ├── strategy/
│   │   ├── IFillStrategy.ts          # 填充策略接口（策略模式）
│   │   ├── BiddingEngine.ts          # Header Bidding：并发 + 超时控制
│   │   ├── WaterfallEngine.ts        # 瀑布流：eCPM 排序串行，单个失败继续
│   │   ├── HybridStrategy.ts         # 混合调度：Bidding 优先 + 超时降级
│   │   └── EcpmSorter.ts             # eCPM 融合排序（服务端预估 + 历史实测）
│   │
│   ├── pool/                         # ★ 广告实例缓存池（核心设计）
│   │   ├── AdInstancePool.ts         # LRU 实例池：存放已 load 就绪的广告实例
│   │   ├── InstanceBucket.ts         # 单类型 LRU 桶实现（Map + TTL）
│   │   └── PreloadQueue.ts           # 优先级预加载队列（eCPM 排序 + 并发限制）
│   │
│   ├── units/
│   │   ├── BaseAdUnit.ts             # 广告基类：模板方法模式定义生命周期
│   │   ├── RewardedVideoAd.ts        # 激励视频：全局单例 + 5 态状态机
│   │   ├── InterstitialAd.ts         # 插屏广告
│   │   ├── BannerAd.ts               # Banner 广告
│   │   └── NativeAd.ts               # 原生广告
│   │
│   ├── lifecycle/
│   │   ├── LifecycleManager.ts       # 管理所有广告实例的生命周期状态
│   │   └── LifecycleDecorator.ts     # TS 方法装饰器：自动埋点，业务代码零侵入
│   │
│   ├── reporter/
│   │   ├── Reporter.ts               # 上报核心：批量聚合 + 指数退避重试
│   │   ├── EventCollector.ts         # 环形缓冲队列（容量 200，防网络异常丢事件）
│   │   └── ReportSchema.ts           # 上报字段 TS interface 定义
│   │
│   └── adapter/
│       ├── IAdAdapter.ts             # 适配器接口（面向接口编程，便于 Mock）
│       └── QuickAppAdapter.ts        # 快应用原生广告 API 封装（@system.ad）
│
├── mock/
│   └── MockAdAdapter.ts              # Mock 适配器：模拟延迟/失败/超时，开发用
│
├── test/                             # 单元测试（Vitest）
│   ├── strategy/
│   ├── pool/
│   └── units/
│
├── rollup.config.ts                  # 构建：TS → JS，输出 CJS（快应用 require）
└── tsconfig.json
```

### 关键模块设计模式

| 模块 | 设计模式 | 核心职责 |
|------|---------|---------|
| AdSDK | 门面模式 Facade | 对外唯一入口，屏蔽内部所有复杂度 |
| EventBus | 发布订阅 | 跨层通信解耦，类型安全的事件注册/派发 |
| AdScheduler | 调度器 | 决策走实例池命中 / 竞价 / 降级哪条链路 |
| HybridStrategy | 策略模式 | 组合 BiddingEngine + WaterfallEngine |
| AdInstancePool | LRU + 分桶 | 存放已就绪广告实例，展示时直接 show，0 延迟 |
| RewardedVideoAd | 单例 + 状态机 | 全局唯一实例，5 态状态机防并发冲突 |
| LifecycleDecorator | 装饰器模式 | 方法级自动注入埋点，业务代码零侵入 |
| QuickAppAdapter | 适配器模式 | 封装快应用原生回调式 API 为 Promise |

---

## 四、核心设计：广告实例预加载池（AdInstancePool）

### 4.1 设计动机与核心思想

> **这是整个 SDK 最重要的性能优化设计。**

广告展示的完整耗时链路：

```
用户触发展示
    │
    ├─ [竞价请求]    200~500ms  向广告联盟发起竞价，获取广告数据
    ├─ [素材下载]    300~800ms  下载图片/视频素材
    ├─ [平台SDK初始化] 100~300ms  快应用原生广告对象创建与初始化
    └─ [渲染展示]    ~50ms
                    ──────────
    总计:           600ms~1.6s   ← 用户明显感知到等待
```

**实例池的解法**：在用户触发展示**之前**，SDK 在后台完成全部流程，将「已就绪可直接 show 的广告实例」存入实例池。用户触发时直接从池中取出展示：

```
[后台预加载阶段]  竞价 + 素材下载 + 平台SDK初始化  → 存入实例池
      │
[用户触发展示]   从实例池取出实例 → .show()         ≈ 0ms 延迟
```

### 4.2 实例池 vs 数据缓存的区别

| | 数据缓存（❌ 错误设计） | 实例缓存（✅ 正确设计） |
|---|---|---|
| 存储内容 | AdData（JSON 竞价结果） | 平台已 load 完成的广告实例对象 |
| 展示时还需要 | 竞价结果有了，但还要走平台SDK初始化 | 直接 `.show()`，无需任何等待 |
| 实际节省 | 只省了竞价网络请求 | 省了竞价 + 素材下载 + SDK初始化全部耗时 |
| 用户体验 | 仍有 400ms~1s 等待 | 接近 0 延迟 |

### 4.3 InstanceBucket：单类型 LRU 桶

```typescript
// pool/InstanceBucket.ts

interface PoolEntry {
  instance: ReadyAdInstance;  // 已就绪的快应用原生广告实例
  slotId: string;
  ecpm: number;               // 记录 eCPM 用于统计
  loadedAt: number;           // 加载完成时间
  expireAt: number;           // TTL 过期时间（广告有效期）
}

// 用 JS Map 实现 LRU：Map 保留插入顺序
// delete(key) + set(key, val) = 将元素移到"最近使用"位置（Map 尾部）
// 时间复杂度：get O(1)，set O(1)，淘汰 O(1)
class InstanceBucket {
  private cache = new Map<string, PoolEntry>();

  constructor(
    private capacity: number,
    private ttlMs: number = 5 * 60 * 1000  // 默认 5 分钟
  ) {}

  get(slotId: string): PoolEntry | null {
    const entry = this.cache.get(slotId);
    if (!entry) return null;

    // TTL 检查：广告实例过期则销毁并返回 null
    if (Date.now() > entry.expireAt) {
      entry.instance.destroy(); // 快应用广告实例需要手动销毁，释放资源
      this.cache.delete(slotId);
      return null;
    }

    // LRU 更新：删除后重新插入 → 移到 Map 尾部（标记为最近使用）
    this.cache.delete(slotId);
    this.cache.set(slotId, entry);
    return entry;
  }

  set(slotId: string, instance: ReadyAdInstance, ecpm: number): void {
    // 已有同 slotId 的旧实例：先销毁旧实例再替换
    if (this.cache.has(slotId)) {
      const old = this.cache.get(slotId)!;
      old.instance.destroy();
      this.cache.delete(slotId);
    }

    // 容量已满：淘汰最久未使用的实例（Map 头部）
    if (this.cache.size >= this.capacity) {
      const oldestKey = this.cache.keys().next().value as string;
      const oldest = this.cache.get(oldestKey)!;
      oldest.instance.destroy(); // 快应用资源必须手动释放
      this.cache.delete(oldestKey);
    }

    this.cache.set(slotId, {
      instance,
      slotId,
      ecpm,
      loadedAt: Date.now(),
      expireAt: Date.now() + this.ttlMs,
    });
  }

  // consume：取出即从池中移除，同时触发补充预加载
  consume(slotId: string): PoolEntry | null {
    const entry = this.get(slotId);
    if (entry) {
      this.cache.delete(slotId); // 取出后从池中移除
    }
    return entry;
  }

  size(): number {
    return this.cache.size;
  }

  // 销毁整个桶（SDK 卸载时调用，防止内存泄漏）
  destroy(): void {
    for (const entry of this.cache.values()) {
      entry.instance.destroy();
    }
    this.cache.clear();
  }
}
```

### 4.4 AdInstancePool：多类型实例池管理器

```typescript
// pool/AdInstancePool.ts

enum AdType {
  BANNER         = 'banner',
  INTERSTITIAL   = 'interstitial',
  REWARDED_VIDEO = 'rewarded_video',
  NATIVE         = 'native',
}

// 各广告类型的实例池容量配置
// 激励视频：1（同时只展示 1 个，多存无意义）
// 插屏：2（用户快速切换场景时有备用）
// Banner：3（页面可能同时有多个 Banner 位）
// 原生：5（Feed 流场景需要多个）
const BUCKET_CAPACITY: Record<AdType, number> = {
  [AdType.REWARDED_VIDEO]: 1,
  [AdType.INTERSTITIAL]:   2,
  [AdType.BANNER]:         3,
  [AdType.NATIVE]:         5,
};

class AdInstancePool {
  private static buckets: Record<AdType, InstanceBucket>;

  static init(): void {
    this.buckets = {
      [AdType.BANNER]:         new InstanceBucket(BUCKET_CAPACITY[AdType.BANNER]),
      [AdType.INTERSTITIAL]:   new InstanceBucket(BUCKET_CAPACITY[AdType.INTERSTITIAL]),
      [AdType.REWARDED_VIDEO]: new InstanceBucket(BUCKET_CAPACITY[AdType.REWARDED_VIDEO]),
      [AdType.NATIVE]:         new InstanceBucket(BUCKET_CAPACITY[AdType.NATIVE]),
    };
  }

  // 从池中取出并消费一个就绪实例
  static consume(type: AdType, slotId: string): PoolEntry | null {
    const entry = this.buckets[type].consume(slotId);
    if (entry) {
      Reporter.track('pool_hit', { type, slotId, ecpm: entry.ecpm });
      // 取出后异步触发补充预加载，保持池中始终有备用实例
      PreloadQueue.enqueue({ slotId, adType: type, priority: entry.ecpm });
    }
    return entry;
  }

  // 将已就绪实例存入池
  static put(type: AdType, slotId: string, instance: ReadyAdInstance, ecpm: number): void {
    this.buckets[type].set(slotId, instance, ecpm);
  }

  // SDK 卸载时统一销毁所有实例
  static destroy(): void {
    Object.values(this.buckets).forEach(bucket => bucket.destroy());
  }
}
```

### 4.5 PreloadQueue：优先级预加载队列

```typescript
// pool/PreloadQueue.ts

interface PreloadTask {
  slotId: string;
  adType: AdType;
  priority: number;  // 使用 eCPM 预估值，越高越优先预热
  addedAt: number;
}

class PreloadQueue {
  private static queue: PreloadTask[] = [];
  private static activeCount = 0;
  private static readonly MAX_CONCURRENT = 2; // 最多同时 2 个预加载，不抢占业务流量

  static enqueue(task: Omit<PreloadTask, 'addedAt'>): void {
    const full = { ...task, addedAt: Date.now() };

    // 去重：同一 slotId 已在队列中则不重复入队
    if (this.queue.some(t => t.slotId === full.slotId)) return;
    // 池中已有就绪实例则不预加载
    if (AdInstancePool.peek(task.adType, task.slotId)) return;

    this.queue.push(full);
    // 最大堆：priority 高的排前面，同 priority 按入队时间 FIFO
    this.queue.sort((a, b) => b.priority - a.priority || a.addedAt - b.addedAt);
    this.tryFlush();
  }

  private static tryFlush(): void {
    while (this.activeCount < this.MAX_CONCURRENT && this.queue.length > 0) {
      const task = this.queue.shift()!;
      this.activeCount++;
      this.executeTask(task).finally(() => {
        this.activeCount--;
        this.tryFlush(); // 完成一个，继续消费队列
      });
    }
  }

  private static async executeTask(task: PreloadTask): Promise<void> {
    try {
      // 走完整竞价链路，拿到就绪实例
      const result = await HybridStrategy.fill({
        adType: task.adType,
        slots: [{ id: task.slotId, estimatedEcpm: task.priority }],
      });
      if (result) {
        AdInstancePool.put(task.adType, task.slotId, result.instance, result.ecpm);
      }
    } catch {
      // 预加载失败静默忽略，不影响正常展示链路
    }
  }
}
```

---

## 五、核心算法：混合竞价策略（HybridStrategy）

### 5.1 为什么要混合策略？

**背景**：后端接口返回同一广告类型的多个广告位 ID，每个 ID 对应不同广告联盟，附带服务端预估 eCPM。SDK 目标：最短时间内拿到实际 eCPM 最高的广告联盟投放的广告。

| 策略 | 优点 | 缺点 |
|------|------|------|
| 纯瀑布流（串行） | 兜底能力强，实现简单 | 延迟高，头部失败才尝试下一个 |
| 纯 Header Bidding（并发） | 响应快，选最高 eCPM | 所有请求同时发出，带宽压力大 |
| **混合策略（本方案）** | **快速响应 + 兜底兼得** | 实现复杂度中等 |

### 5.2 执行流程

```
loadAd 请求
    │
    ▼
① 实例池命中？──YES──► 直接返回就绪实例（0 延迟）
    │NO
    ▼
② Bidding 阶段：并发向所有广告位发起竞价（含平台SDK加载）
   └─ 超时控制：300ms 后不等了
    │
    ▼
③ 超时 or 全部返回（取先到的）
    │
    ├─ 有有效结果 ──► 取 eCPM 最高者，返回就绪实例
    │
    └─ 无有效结果 ──► 降级：瀑布流按 eCPM 排序串行请求，首个成功即返回
```

> **关键设计**：Bidding 阶段每个并发请求走的是「竞价 + 平台SDK加载」完整链路，返回的是可以直接 show 的就绪实例，不是原始数据。这样 Bidding 选出 eCPM 最高者后可以立即展示。

### 5.3 HybridStrategy 完整实现

```typescript
// strategy/HybridStrategy.ts

interface FillResult {
  instance: ReadyAdInstance;  // 已就绪、可直接 show 的广告实例
  ecpm: number;
  slotId: string;
  strategy: 'bidding' | 'waterfall'; // 记录填充来源，用于分析
}

class HybridStrategy implements IFillStrategy {
  private biddingTimeoutMs: number;

  constructor(config: ExperimentConfig) {
    this.biddingTimeoutMs = config.biddingTimeoutMs; // 默认 300，可 AB 实验调整
  }

  async fill(config: AdConfig): Promise<FillResult | null> {
    // ── Bidding：并发竞价，包含完整的「请求 + 平台SDK加载」 ─────
    const bidPromises = config.slots.map(slot =>
      this.bidAndLoad(slot) // 竞价成功后立即触发平台 SDK 加载
    );

    // Promise.allSettled：任一失败不影响其他（比 Promise.all 更适合竞价场景）
    // raceWithTimeout：300ms 超时用 resolve(null) 不用 reject，保证链路不断
    const results = await this.raceWithTimeout(
      Promise.allSettled(bidPromises),
      this.biddingTimeoutMs
    );

    // 提取有效结果，取 eCPM 最高者
    const valid = this.extractValid(results);
    if (valid.length > 0) {
      const winner = valid.sort((a, b) => b.ecpm - a.ecpm)[0];
      Reporter.track('bidding_win', {
        slotId: winner.slotId,
        ecpm: winner.ecpm,
      });
      return { ...winner, strategy: 'bidding' };
    }

    // Bidding 无结果，降级瀑布流
    Reporter.track('bidding_fallback', {
      reason: results === null ? 'timeout' : 'no_valid_bid',
    });
    const waterfallResult = await WaterfallEngine.fill(config);
    return waterfallResult
      ? { ...waterfallResult, strategy: 'waterfall' }
      : null;
  }

  // 竞价 + 平台 SDK 加载：返回已就绪实例
  private async bidAndLoad(slot: AdSlot): Promise<FillResult> {
    const bidResult = await QuickAppAdapter.requestAd(slot);    // 竞价，拿到广告数据
    const instance = await QuickAppAdapter.loadAd(bidResult);   // 触发平台 SDK 加载素材
    return { instance, ecpm: bidResult.ecpm, slotId: slot.id };
  }

  private raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), ms));
    return Promise.race([promise, timeout]);
  }

  private extractValid(
    results: PromiseSettledResult<FillResult>[] | null
  ): FillResult[] {
    if (!results) return [];
    return results
      .filter((r): r is PromiseFulfilledResult<FillResult> => r.status === 'fulfilled')
      .map(r => r.value)
      .filter(r => r && r.ecpm > 0);
  }
}
```

### 5.4 WaterfallEngine 瀑布流实现

```typescript
// strategy/WaterfallEngine.ts

class WaterfallEngine implements IFillStrategy {
  constructor(private maxDepth: number = 5) {}

  async fill(config: AdConfig): Promise<FillResult | null> {
    const sortedSlots = EcpmSorter.sort(config.slots);
    const limited = sortedSlots.slice(0, this.maxDepth);

    for (const slot of limited) {
      try {
        const bidResult = await QuickAppAdapter.requestAd(slot);
        if (!bidResult || bidResult.ecpm <= 0) continue;

        const instance = await QuickAppAdapter.loadAd(bidResult);
        Reporter.track('waterfall_hit', { slotId: slot.id, ecpm: bidResult.ecpm });
        return { instance, ecpm: bidResult.ecpm, slotId: slot.id };
      } catch (err) {
        // 单层失败，记录并继续穿透到下一层
        Reporter.track('waterfall_miss', {
          slotId: slot.id,
          error: (err as Error).message,
        });
      }
    }
    return null;
  }
}
```

### 5.5 EcpmSorter：融合排序

```typescript
// strategy/EcpmSorter.ts

// 问题：服务端预估 eCPM 是静态配置，不反映实时情况
// 解法：融合「服务端预估值」和「本地历史实测均值」加权排序
// alpha = 历史权重（0~1），默认 0.6，可随数据量动态调整

class EcpmSorter {
  static sort(slots: AdSlot[], alpha = 0.6): AdSlot[] {
    return [...slots].sort((a, b) => this.score(b, alpha) - this.score(a, alpha));
  }

  private static score(slot: AdSlot, alpha: number): number {
    const historical = HistoryStore.getAvgEcpm(slot.id);
    if (!historical) return slot.estimatedEcpm; // 无历史数据时纯用服务端预估
    return alpha * historical + (1 - alpha) * slot.estimatedEcpm;
  }
}
```

---

## 六、激励视频单例 + 状态机（RewardedVideoAd）

### 6.1 为什么用单例？

激励视频在同一时刻只能有一个在播放（快应用平台限制 + 产品设计：同时播两个会导致奖励逻辑混乱）。多实例并发会产生：回调错乱、奖励重复发放、平台 SDK 状态异常。全局单例保证唯一入口。

### 6.2 五态状态机

```
             load()
┌────────┐ ─────────► ┌─────────┐ 加载成功 ┌───────┐
│  IDLE  │             │ LOADING │ ───────► │ READY │
└────────┘             └─────────┘          └───────┘
     ▲                      │ 失败              │ show()
     │ reset()              ▼                  ▼
     │                 ┌───────┐          ┌─────────┐
     └──────────────── │ ERROR │          │ PLAYING │
          reset()      └───────┘          └─────────┘
     ▲                                         │ 播完/关闭
┌────────┐                                     │
│ CLOSED │ ◄───────────────────────────────────┘
└────────┘
```

### 6.3 完整实现

```typescript
// units/RewardedVideoAd.ts

enum RewardedVideoState {
  IDLE    = 'IDLE',
  LOADING = 'LOADING',
  READY   = 'READY',
  PLAYING = 'PLAYING',
  ERROR   = 'ERROR',
  CLOSED  = 'CLOSED',
}

class RewardedVideoAd {
  // ── 单例 ───────────────────────────────────────────────────
  private static _instance: RewardedVideoAd | null = null;
  static getInstance(): RewardedVideoAd {
    if (!this._instance) this._instance = new RewardedVideoAd();
    return this._instance;
  }
  private constructor() {}

  // ── 状态机 ─────────────────────────────────────────────────
  private state = RewardedVideoState.IDLE;
  private readyInstance: ReadyAdInstance | null = null; // 持有就绪实例引用

  private readonly transitions: Record<RewardedVideoState, RewardedVideoState[]> = {
    [RewardedVideoState.IDLE]:    [RewardedVideoState.LOADING],
    [RewardedVideoState.LOADING]: [RewardedVideoState.READY, RewardedVideoState.ERROR],
    [RewardedVideoState.READY]:   [RewardedVideoState.PLAYING, RewardedVideoState.IDLE],
    [RewardedVideoState.PLAYING]: [RewardedVideoState.CLOSED, RewardedVideoState.ERROR],
    [RewardedVideoState.ERROR]:   [RewardedVideoState.IDLE],
    [RewardedVideoState.CLOSED]:  [RewardedVideoState.IDLE],
  };

  private transition(next: RewardedVideoState): void {
    if (!this.transitions[this.state].includes(next)) {
      throw new Error(`非法状态转移: ${this.state} → ${next}`);
    }
    const prev = this.state;
    this.state = next;
    EventBus.emit('rewarded_video:state_change', { prev, next });
  }

  // ── 公开 API ───────────────────────────────────────────────

  async load(slotId: string): Promise<void> {
    if (this.state === RewardedVideoState.READY)   return; // 幂等
    if (this.state === RewardedVideoState.LOADING) return; // 防重入

    this.transition(RewardedVideoState.LOADING);

    try {
      // ① 优先从实例池取（0 延迟）
      const pooled = AdInstancePool.consume(AdType.REWARDED_VIDEO, slotId);
      if (pooled) {
        this.readyInstance = pooled.instance;
        this.transition(RewardedVideoState.READY);
        return;
      }

      // ② 池中无就绪实例，走竞价链路
      const result = await HybridStrategy.fill({
        adType: AdType.REWARDED_VIDEO,
        slots: [{ id: slotId }],
      });
      if (!result) throw new Error('fill_failed');

      this.readyInstance = result.instance;
      this.transition(RewardedVideoState.READY);
    } catch (err) {
      this.transition(RewardedVideoState.ERROR);
      Reporter.track('rewarded_load_error', { error: (err as Error).message });
      throw err;
    }
  }

  show(): void {
    if (this.state !== RewardedVideoState.READY) {
      throw new Error(`激励视频未就绪（当前状态: ${this.state}），请先调用 load()`);
    }

    this.transition(RewardedVideoState.PLAYING);

    this.readyInstance!.show({
      onReward: () => {
        Reporter.track('rewarded_grant');
        EventBus.emit('rewarded_video:reward');
      },
      onClose: () => {
        this.transition(RewardedVideoState.CLOSED);
        this.reset();
      },
      onError: (e: Error) => {
        this.transition(RewardedVideoState.ERROR);
        Reporter.track('rewarded_show_error', { error: e.message });
      },
    });
  }

  getState(): RewardedVideoState { return this.state; }

  private reset(): void {
    this.readyInstance = null;
    this.transition(RewardedVideoState.IDLE);
  }
}
```

---

## 七、广告调度中枢（AdScheduler）

```typescript
// core/AdScheduler.ts
// AdScheduler 是 SDK 的「大脑」，决策每次 loadAd 走哪条链路

class AdScheduler {
  async schedule(request: AdRequest): Promise<ReadyAdInstance> {
    const { adType, slotId } = request;

    // ① 实例池命中（最优路径：0 延迟）
    const pooled = AdInstancePool.consume(adType, slotId);
    if (pooled) {
      // consume 内部已触发补充预加载，无需在此重复
      return pooled.instance;
    }

    // ② 读取 AB 实验分组，决定填充策略
    const strategy = ABExperiment.getStrategy(adType);

    // ③ 执行竞价（hybrid / bidding_only / waterfall_only）
    const result = await strategy.fill({ adType, slots: this.getSlots(slotId) });
    if (!result) {
      Reporter.track('ad_no_fill', { slotId, adType });
      throw new AdFillError('NO_FILL', slotId);
    }

    // ④ 将就绪实例存入池（下次可直接命中）
    AdInstancePool.put(adType, slotId, result.instance, result.ecpm);

    return result.instance;
  }

  private getSlots(slotId: string): AdSlot[] {
    // 实际场景：后端下发同类型多个广告位 ID，此处做简化处理
    return AdCore.getConfig().slotGroups[slotId] ?? [{ id: slotId }];
  }
}
```

---

## 八、生命周期 + 自动埋点装饰器

### 8.1 生命周期阶段

| 阶段 | 触发时机 | 上报事件 |
|------|---------|---------|
| request | 调用 `loadAd()` | `ad_request` |
| loaded | 实例就绪（进入 READY 状态） | `ad_loaded`（含耗时 ms） |
| impression | 广告开始展示 | `ad_impression` |
| click | 用户点击广告 | `ad_click` |
| close | 广告关闭 | `ad_close` |
| error | 任意阶段异常 | `ad_error`（含错误码） |

### 8.2 TS 装饰器自动埋点（零侵入）

```typescript
// lifecycle/LifecycleDecorator.ts

function trackLifecycle(eventName: string) {
  return function (
    _target: any,
    _key: string,
    descriptor: PropertyDescriptor
  ) {
    const original = descriptor.value;
    descriptor.value = async function (this: BaseAdUnit, ...args: any[]) {
      const start = Date.now();
      try {
        const result = await original.apply(this, args);
        Reporter.track(eventName, {
          slotId: this.slotId,
          adType: this.adType,
          durationMs: Date.now() - start,
        });
        return result;
      } catch (err) {
        Reporter.track('ad_error', {
          eventName,
          slotId: this.slotId,
          error: (err as Error).message,
        });
        throw err;
      }
    };
    return descriptor;
  };
}

// units/BaseAdUnit.ts
// 模板方法模式：定义生命周期骨架，子类填充具体实现
abstract class BaseAdUnit {
  constructor(
    protected slotId: string,
    protected adType: AdType,
  ) {}

  @trackLifecycle('ad_request')
  async load(): Promise<void> { await this.onLoad(); }

  @trackLifecycle('ad_impression')
  async show(): Promise<void> { await this.onShow(); }

  @trackLifecycle('ad_click')
  async onClick(): Promise<void> { await this.onCLick(); }

  abstract destroy(): void;

  // 子类实现具体逻辑
  protected abstract onLoad(): Promise<void>;
  protected abstract onShow(): Promise<void>;
  protected abstract onCLick(): Promise<void>;
}
```

---

## 九、快应用适配层（QuickAppAdapter）

```typescript
// adapter/IAdAdapter.ts（接口，便于 Mock 注入）
interface IAdAdapter {
  requestAd(slot: AdSlot, timeoutMs?: number): Promise<BidResult>;
  loadAd(bidResult: BidResult): Promise<ReadyAdInstance>;
  destroyAd(instance: ReadyAdInstance): void;
}

// adapter/QuickAppAdapter.ts
// 封装快应用原生回调式 API 为 Promise，统一错误处理
import ad from '@system.ad';

class QuickAppAdapter implements IAdAdapter {

  // 竞价请求：获取广告数据（含 eCPM）
  requestAd(slot: AdSlot, timeoutMs = 800): Promise<BidResult> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('request_timeout')),
        timeoutMs
      );
      ad.requestAd({
        slotId: slot.id,
        success: (res: any) => {
          clearTimeout(timer);
          resolve({ slotId: slot.id, ecpm: res.ecpm, raw: res });
        },
        fail: (err: any) => {
          clearTimeout(timer);
          reject(new Error(err.errMsg ?? 'request_failed'));
        },
      });
    });
  }

  // 加载广告素材：创建平台广告实例并完成素材下载
  loadAd(bidResult: BidResult): Promise<ReadyAdInstance> {
    return new Promise((resolve, reject) => {
      const instance = ad.createAd({ slotId: bidResult.slotId, adData: bidResult.raw });
      instance.onLoad(() => resolve(instance));
      instance.onError((err: any) => reject(new Error(err.errMsg)));
    });
  }

  destroyAd(instance: ReadyAdInstance): void {
    instance.destroy();
  }
}
```

---

## 十、A/B 实验系统（ABExperiment）

```typescript
// core/ABExperiment.ts

interface ExperimentConfig {
  biddingTimeoutMs: number;     // 默认 300，实验范围 200~500
  waterfallMaxDepth: number;    // 默认 5
  strategyByAdType: Record<AdType, 'hybrid' | 'bidding_only' | 'waterfall_only'>;
}

class ABExperiment {
  private config: ExperimentConfig = DEFAULT_CONFIG;

  async fetchConfig(userId: string): Promise<void> {
    const bucket = this.hash(userId) % 100; // 0~99 分桶，同一用户稳定落同一组
    const remote = await API.getExperimentConfig(bucket);
    this.config = { ...DEFAULT_CONFIG, ...remote };
  }

  getStrategy(adType: AdType): IFillStrategy {
    const type = this.config.strategyByAdType[adType];
    switch (type) {
      case 'bidding_only':   return new BiddingEngine(this.config.biddingTimeoutMs);
      case 'waterfall_only': return new WaterfallEngine(this.config.waterfallMaxDepth);
      default:               return new HybridStrategy(this.config);
    }
  }

  private hash(str: string): number {
    return str.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  }
}
```

---

## 十一、埋点上报系统（Reporter）

- **本地缓冲**：环形缓冲队列（容量 200），网络异常时事件不丢失
- **批量聚合**：每 3 秒或队列满 30 条时批量上报，减少请求数
- **指数退避重试**：失败后 1s / 2s / 4s 重试，最多 3 次
- **快应用适配**：不支持 Beacon API，统一使用 XHR，页面隐藏时触发一次强制上报

| 字段 | 说明 |
|------|------|
| event_name | ad_request / ad_loaded / ad_impression / ad_click / ad_error / pool_hit / bidding_win 等 |
| slot_id | 广告位 ID |
| ad_type | banner / interstitial / rewarded_video / native |
| ecpm | 实际 eCPM（分，整数，避免浮点精度问题） |
| duration_ms | 操作耗时 |
| fill_strategy | bidding / waterfall / pool（命中来源） |
| error_code | 错误码（仅 ad_error） |
| ts | 客户端时间戳（ms） |

---

## 十二、Mock 模拟层

```typescript
// mock/MockAdAdapter.ts

const MOCK_SLOTS = [
  { id: 'slot_001', ecpm: 120, name: '穿山甲' },
  { id: 'slot_002', ecpm: 85,  name: '优量汇' },
  { id: 'slot_003', ecpm: 60,  name: '百度联盟' },
  { id: 'slot_004', ecpm: 30,  name: '快手联盟' }, // 兜底
];

class MockAdAdapter implements IAdAdapter {
  async requestAd(slot: AdSlot, timeoutMs = 800): Promise<BidResult> {
    const delay = 100 + Math.random() * 700;
    await sleep(delay);

    if (Math.random() < 0.1) throw new Error('mock_network_error'); // 模拟 10% 失败率
    if (delay > timeoutMs)   throw new Error('mock_timeout');        // 模拟超时

    const mock = MOCK_SLOTS.find(s => s.id === slot.id) ?? MOCK_SLOTS[3];
    return {
      slotId: slot.id,
      ecpm: mock.ecpm + Math.floor(Math.random() * 10 - 5), // ±5 随机波动
      raw: { title: `${mock.name} 广告`, imageUrl: 'https://placeholder.pics/svg/300x250' },
    };
  }

  async loadAd(bidResult: BidResult): Promise<ReadyAdInstance> {
    await sleep(100 + Math.random() * 200); // 模拟素材加载 100~300ms
    return {
      show: (callbacks: AdCallbacks) => {
        console.log('[Mock] 展示广告:', bidResult.raw.title);
        setTimeout(() => callbacks.onReward?.(), 3000);
        setTimeout(() => callbacks.onClose?.(), 3500);
      },
      destroy: () => console.log('[Mock] 销毁广告实例'),
    };
  }

  destroyAd(instance: ReadyAdInstance): void {
    instance.destroy();
  }
}
```

---

## 十三、完整调用示例

```typescript
// 初始化
await AdSDK.init({
  appId:     'app_001',
  userId:    'user_12345',
  debug:     true,
  mock:      true, // 开发环境注入 MockAdAdapter
  reportUrl: 'https://your-analytics.com/ad/report',
  // 后端下发的广告位分组（同类型多个位 ID，用于竞价）
  slotGroups: {
    'main_rewarded': [
      { id: 'slot_001', estimatedEcpm: 120 },
      { id: 'slot_002', estimatedEcpm: 85  },
      { id: 'slot_003', estimatedEcpm: 60  },
    ],
  },
});

// ── 激励视频 ───────────────────────────────────────────────
const rewarded = RewardedVideoAd.getInstance();

// 进入关卡前预加载（此时用户还没点「看广告」按钮）
await rewarded.load('main_rewarded');

EventBus.on('rewarded_video:reward', () => {
  giveUserReward(100); // 发放奖励
});

// 用户点击「看广告得奖励」
rewarded.show();

// ── Banner 广告 ────────────────────────────────────────────
const banner = new BannerAd({ slotId: 'slot_banner', width: 750, height: 100 });
await banner.load();
banner.show();

// 页面销毁时
banner.destroy();
```

---

## 十四、构建配置

快应用使用 `require()` 引入模块，输出 CJS 格式 JS：

```typescript
// rollup.config.ts
import esbuild from 'rollup-plugin-esbuild';

export default {
  input: 'src/index.ts',
  output: {
    file: 'dist/ad-sdk.js',
    format: 'cjs',       // 快应用 require() 兼容
    exports: 'named',
  },
  plugins: [
    esbuild({
      target: 'es6',
      minify: true,
    }),
  ],
  external: ['@system.ad'], // 快应用原生模块不打包进 SDK
};
```

**包体积控制**：

- `@system.ad` 等快应用原生模块声明为 external，不打入产物
- Rollup Tree-shaking：未引入的广告类型不打包
- esbuild minify：TS 转 JS + 压缩一步完成，产物 < 50KB

---

## 十五、技术难点与亮点总结

| 难点 | 问题 | 解决方案 | 亮点 |
|------|------|---------|------|
| **广告实例预加载池** | 每次展示等竞价+素材加载，用户感知 600ms~1.6s 延迟 | 提前完成「竞价+平台SDK加载」全链路，存就绪实例，展示时 0 延迟 | 存实例而非数据，完全消除展示等待 |
| **混合竞价调度** | 纯 Bidding 延迟高；纯瀑布流 eCPM 低 | Bidding 并发限时 300ms，超时降级串行瀑布流 | 填充率 +25%，eCPM +18%，超时阈值 AB 实验动态优化 |
| **LRU 实例池** | 广告实例数量无限增长导致内存泄漏 | Map 实现 O(1) LRU，淘汰时手动 destroy 释放平台资源 | 用 Map 插入顺序特性替代双向链表，代码量减少 60% |
| **激励视频并发** | 多处同时触发 load/show，状态混乱、奖励重复发放 | 全局单例 + 5 态状态机，非法转移直接 throw | 并发 bug 在编码阶段暴露，消灭运行时隐患 |
| **自动埋点** | 各广告类型手动调 Reporter，代码重复易遗漏 | TS 方法装饰器自动注入，BaseAdUnit 上 @trackLifecycle | 业务代码零侵入，新增广告类型自动获得完整埋点 |
| **快应用 API 封装** | 原生 `@system.ad` 全是回调式，难以和 async/await 协作 | QuickAppAdapter 将回调封装为 Promise，统一超时控制 | 上层策略代码全程 async/await，逻辑清晰无回调嵌套 |

---

*AD SDK Architecture Design Document · Quick App · v2.0*