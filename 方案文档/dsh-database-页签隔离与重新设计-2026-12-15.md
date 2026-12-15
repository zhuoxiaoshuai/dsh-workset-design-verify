# dsh-database：页签隔离与重新设计

日期：2026-12-15（第 3 版：页签为独立实体，不再挂在会话下）
对象：dsh-database 0.1.0-alpha.12.18（远端 `main` = 5d2b900）
性质：设计文档。只描述目标模型、契约与验收口径，不含业务代码改动。
依据：本仓《DSH 插件体系-全局结构梳理与改造路线-2026-12-15》§R5 与只读评审结论；所有现状引用均标注代码位置。

## 0. 阅读口径

- **证据等级**：`A` = 代码里可直接看到的事实；`B` = 事实清楚、结论依赖运行时行为；`C` = 静态推断，未复现。
- **核心前提**：**页签是独立实体**。页签不挂在会话下，会话也不拥有页签；`paneId`（宿主 `tab.id`）是页签状态的根键。会话只承载 AI 交互（AI 协作文档、执行记录、AI 默认连接），是页签在需要 AI 时**在调用瞬间解析到的运行时引用**，不是页签的归属。
- **两层页签**：本文区分「外层页签」（DSH 右侧栏里 kind=`database` 的面板实例，宿主管理，即页签实体）与「内层页签」（面板内的 查询 / 对象 / AI / 经验库 页签，插件管理，是页签实体内部布局）。两者生命周期不同，不能混用一套设计。
- **术语**：`paneId` = 外层页签实例 id（页签状态根键）；`queryTabId` = 内层查询页签 id；`conversationId` = 执行/AI 交互的归属会话（运行时引用，不落页签键）；`generation` = 连接实时会话代次。
- 第 8 节是验收口径，可直接转成测试用例；标 `NOT_RUN` 的项表示本轮未执行。

---

## 1. 目标与现状差距

### 1.1 四条可检验的设计目标

| 编号 | 目标 | 检验方式 |
|---|---|---|
| G1 | 任一页签的常规操作不改变另一个页签的**可见状态**（显式全局命令除外） | 双页签并排，操作 A 页签，B 页签 DOM 无变化 |
| G2 | 任一页签关闭后，其独占状态不再参与其它页签的读写 | 关 A 页签后 B 页签的布局、草稿、激活项均不变；重载后也不会被 A 的旧数据覆盖 |
| G3 | 任一页签在任何时刻呈现 加载 / 空 / 错误 / 内容 之一，**不允许全白** | 故障注入后页面有可读文案与可执行动作 |
| G4 | **页签自持、与会话解耦**：`paneId` 是页签状态的根键；切换/删除会话不改变页签状态；会话不拥有页签 | 切主视图会话后页签内容与请求均不变；删除会话后页签文件仍在且可继续使用 |

### 1.2 现状为什么不符合要求

| # | 差距 | 现状证据 | 违反 |
|---|---|---|---|
| D1 | **页签没有身份**。外层页签的 `tab.id` 与 `tab.signal` 取到即丢，插件内不存在页签维度的键 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L59-L61) | G1 G2 G4 |
| D2 | **页签状态按会话分桶**。布局存在 `conversation-workbenches/<hash(conversationId)>.json`，同会话两个页签共用一份可写布局，后写赢 | [conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L48-L51)、[workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L92-L119) | G1 G2 G4 |
| D3 | **全局单值指针**。`lastActiveId` 只有一个，任一页签切连接都改它，并 bump 全局 revision，诱发所有页签重新拉取 | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L268-L275)、[connection-api.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-api.ts#L185-L188) | G1 |
| D4 | **连接偏好写成全局行**。`visibleSchemas` 落在保存连接上，一个页签的过滤影响所有页签 | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L276-L293) | G1 |
| D5 | **关闭语义缺失**。关闭页签只是卸载视图；卸载回调反而把状态写回（复活）；会话删除路径不清会话级数据（`archive()` 零调用点，且语义只是移入归档） | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L120-L130)、[conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L112-L121)、[register.ts](file:///workspace/dsh-database-8oppt5h2/src/host/register.ts#L61) | G2 |
| D6 | **"当前"按位置推导**。内层页签关闭后激活最后一个而非相邻；连接删除用下标兜底 | [workspace-navigation.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/source/workspace-navigation.ts#L22-L31)、[database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L210-L224) | G1 |
| D7 | **会话解析被当成页签身份**。`conversationId` 同时充当"页签的身份 + 请求分桶键 + AI 归属"；`sessions.current` 在 0.2.x 快照不存在，是死支；`uiSession` 未注入使第二来源失效 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L48-L54)、[current-resolver.ts](file:///workspace/dsh-database-8oppt5h2/src/client/current-resolver.ts#L17) | G3 G4 |
| D8 | **没有错误边界**。`workspaceSources.get()` 对未知 source 直接 throw，面板级无 boundary → 整块白 | [workspace-registry.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/parts/workspace-registry.ts#L22-L26)、[workbench-shell.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/workbench-shell.tsx#L214-L218) | G3 |
| D9 | **三态未区分**。"加载中 / 无连接 / 读取失败"共用空态文案和 toast，失败后界面与"没有数据"无法区分 | [database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L109-L130)、[:286-L299](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L286-L299) | G3 |
| D10 | **隐藏页签仍在工作**。宿主可见性被硬编码为 `visible: true`，隐藏页签照常 4s 轮询、400ms 写盘 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L61)、[database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L145-L163) | G1 |
| D11 | **关闭的查询页签会隐式复活**。关掉的查询页签进 `closedDrafts` 栈，"新建查询"会把它弹回来 | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L66-L71)、[:234-L248](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L234-L248) | G2 |
| D12 | **会话与页签生命周期耦合**。`conversationId` 变化时按 `session` 模式换掉 workbench，页签的 queryTabs / schema / 激活项被整体替换；会话删除又会连带影响页签状态 | [database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L131-L144)、[refresh.ts](file:///workspace/dsh-database-8oppt5h2/src/client/schema/refresh.ts#L44-L47) | G4 |

一句话总结：**现状把"页签"实现成了"会话的一个视图"**——身份用会话 id，状态按会话存，切会话就换内容，删会话会影响布局。用户要的是相反的关系：**页签是实体，会话只是它调用 AI 时读到的参数**。

---

## 2. 状态模型

### 2.1 四层

| 层 | 键 | 内容 | 寿命 | 写者 | 可见范围 | 持久化 |
|---|---|---|---|---|---|---|
| L1 连接 | `conn:<id>` + `generation` | 定义、能力、实时健康、可见库偏好 | 跨页签、跨会话 | Host，仅显式命令 | 全部页签 | `database-workspace.json`（定义）+ `visibleSchemas` |
| L2 会话（AI 面） | `conv:<conversationId>` | AI 协作文档、执行记录、AI 默认连接指针、AI 知识范围 | 会话创建 → 会话删除 | Host + AI 工具 | 在该会话里发起 AI 调用的页签 | `conversations/<hash>.json`、`executions/*` |
| L3 页签（实体） | `pane:<paneId>` | 激活连接、schema、内层 queryTabs、activeTabId、页签私有草稿、视图偏好 | 页签创建 → 关闭（记录保留）→ GC 或重开 | 仅本页签 | 仅本页签 | `panes/<hash(paneId)>.json` |
| L4 组件瞬态 | 组件实例 | 搜索词、侧栏宽度、展开集合、菜单、busy、对话框 | 挂载 → 卸载 | 组件 | 仅本页签 | 不持久化 |

四条不变量：

1. **L3 是根，不挂会话**：页签状态只认 `paneId`；任何以 `conversationId` 为键的页签布局都是回退，不允许。
2. **L2 只承载 AI**：会话拥有 AI 文档与执行记录，不拥有页签；页签在 AI 调用发生的瞬间解析当前会话，调用结束不保留归属。
3. **L1 只读引用**：页签是连接的引用者而不是所有者；断开/删除/编辑是"影响所有页签"的显式命令，服务端先落盘再广播。
4. **L4 不上浮**：组件瞬态不参与持久化，也不被其它层读取。

### 2.2 paneId 与运行时会话

- `paneId` 取自宿主 `TabBodyProps.useTabInfo().tab.id`，是页签实体身份，也是所有 L3 读写的根键。当前该值被丢弃，只保留了 `sessionId` 作兜底（D1/D7）。
- 页签**不保存** `conversationId`。需要会话的只有两类动作：
  - **AI Query / 执行记录 / AI 协作文档**：调用瞬间从主视图解析（`uiSession.adapter.current.key`，经 `sessions.list.byId` 校验），作为该次请求的 `conversationId` 参数；
  - **AI 默认连接指针**：由 AI 侧按会话维护，页签切换连接**不**改写它。
- 解析失败（无会话、会话已被删除）时：页签照常浏览与执行只读查询（按连接维度），只有 AI 相关入口置灰并提示"请先在主视图选择一个对话"。
- 请求口径：连接/布局类请求 `?paneId=…`；执行/AI 类请求 `?paneId=…&conversationId=…`（`conversationId` 仅在该次调用有效，不写入页签状态）。

### 2.3 tab.id 生命周期验证方案

`tab.id` 是否在重载、隐藏、重新打开后保持，决定方案是"直接用"还是"加认领"。本轮**未执行**（需要 DSH Desktop ≥0.2.2-rc.2），实施前必须先做：

| 步骤 | 操作 | 记录 |
|---|---|---|
| V1 | 打开数据库页签，控制台打印 `tab.id`、`visible` | `id` 是否非空、格式（uuid? 序号?） |
| V2 | 主视图切到另一个会话再切回 | 同一页签 `tab.id` 是否不变；页签是否发生重挂载 |
| V3 | 再开一个数据库页签（若宿主允许同 kind 多实例） | 两个 `tab.id` 是否不同 |
| V4 | 隐藏侧栏 / 折叠面板（若宿主提供） | `visible` 是否为 `false`；未提供时是否为 `undefined` |
| V5 | 关闭页面重新打开（宿主重载） | `tab.id` 是否恢复为原值 |
| V6 | 关闭其中一页再重开 | 新页签 `tab.id` 是复用还是新建 |

判定与降级：

| 观察结果 | 结论 | 采用策略 |
|---|---|---|
| V1–V6 全部稳定且唯一 | `tab.id` 可作长期键 | **S1：直接使用** |
| V5 变化，其余稳定 | 重载后身份丢失 | **S2：认领**（见下） |
| V2 或 V6 变化 | 仅单次会话内稳定 | **S2 + 每次挂载都写回**（认领后立即更新记录） |
| V3 两个页签同 id | 宿主不支持同 kind 多实例 | **S3：单页签多查询**，隐藏"复制页签"，多布局能力收敛到内层页签 |

**S2 认领规则**（只在 V5/V6 失败时启用，且**与会话无关**）：

1. 页签挂载时先按 `tab.id` 找 `panes/<hash>.json`；
2. 找不到则找 `closedAt` 非空、`lastSeenAt` 最新的**孤立页签记录**（未 `adoptedBy`）；
3. 恰好一条 → 直接认领并改写键；多条 → 取 `updatedAt` 最新的一条，其余保留为"可恢复布局"，UI 提供「恢复上一次布局」入口，不静默合并；
4. 没有 → 新建空页签；
5. 认领是**单向改写**，不合并，避免把两个页签的布局混在一起。

S2 的代价是"重载后可能认领到另一个页签的布局"，必须配合 8.4 的 S-R4 验证；若产品不接受，退化为 S3。

---

## 3. 生命周期

### 3.1 总表

| 事件 | 责任方 | 页签（L3） | 会话（L2） | 连接（L1） | 持久化动作 |
|---|---|---|---|---|---|
| 新建外层页签 | 宿主 + 插件 | 惰性创建页签记录；激活连接 = 最近使用的连接（本地偏好）→ 否则第一条 live → 否则空态 | 不读取、不引用 | 不变 | 首次写入时才落盘 |
| 切换外层页签 | 宿主 | 不动数据；`visible` 变化触发订阅开关 | 不变 | 不变 | 无 |
| **切换主视图会话** | 宿主 | **页签不重挂载、不换布局、不发请求**（除 AI 入口） | 仅 AI 调用按新会话解析 | 不变 | 无 |
| 切换内层页签 | 插件 | `activeTabId` 变，写本页签 | 不变 | 不变 | 本页签 CAS 写 |
| 复制页签 | 宿主（能力探测）+ 插件 | 新 `paneId`，深拷贝源页签布局，**不共享引用**；新页签立即落盘 | 不变 | 不变，只增加引用 | 新记录 + 源记录不变 |
| 关闭当前外层页签（非末尾） | 宿主 | 卸载前 CAS flush 脏草稿 → 标 `closedAt` → 停止订阅 | 不变 | 不变（不断开） | 只写本页签 |
| 关闭最后一个外层页签 | 宿主 | 同上；面板消失 | 不变 | 不变 | 同上 |
| 关闭内层查询页签 | 插件 | 从 `queryTabs` 移除；激活右邻→左邻→`fallback`；不再进隐式草稿栈 | 不变 | 不变 | 本页签 CAS 写 |
| **会话删除** | 宿主事件 | **不清理、不改写**；页签继续可用 | 删除 AI 文档、执行记录、结果文件、AI 默认连接指针 | **不变** | `purgeConversation(conversationId)`，不触碰 `panes/*` |
| 连接断开 | Host 命令 | 该连接 `live=false`，布局保留；in-flight 变 `unknown` 不重试 | 不变 | 实时会话销毁 | 广播 `CONNECTION_CHANGED` |
| 连接编辑换代 | Host 命令 | 重置执行身份、清 in-flight 结果、保留草稿 | 不变 | 新 `generation` | 广播 + 页签清结果 |
| 宿主重载 | 插件 | 按 `paneId` 恢复；失败走 S2 认领；再失败新建 | 不参与 | 宿主进程内连接已丢失 → `live=false`，等待重连 | 读 `panes/*` |
| 插件卸载 | 插件 | effect 释放，取消订阅 | 不变 | 不主动断开（交给 Host dispose） | 无 |
| 页签 GC | Host 启动/定时 | 删除 `closedAt` 超过 30 天或 `lastSeenAt` 超过 30 天的孤立记录 | 不参与 | 不参与 | 删 `panes/*` |

### 3.2 硬规则

**R1 关闭 ≠ 删除，删除会话也 ≠ 关页签。** 关闭外层页签只结束"视图 + 该页签的独占状态参与度"，不删会话、不断开连接、不删执行记录。反向同样成立：**删除会话不关闭页签、不删页签布局、不改页签激活连接**。UI 必须在两处分别写清影响面。

**R2 关闭必须幂等且不回写。** 卸载回调只允许在**脏**时写，且必须带 `revision` CAS；CAS 失败就丢弃本地改动并记录一条诊断，不允许无条件覆盖。现状的 unmount flush 是 D5 的直接来源，必须改掉。

**R3 会话删除只清理会话级数据。** `api-session/removed` 现有接线只做 `releaseOwner`（终止连接尝试 + 取消执行），要补 `purgeConversation(conversationId)`：删除该会话的 AI 文档、执行记录与结果文件、AI 默认连接指针；**不得**触碰 `panes/*`。清理失败要进 `storageDegraded` 并留可定位诊断，但不阻止会话删除完成。删除不可回退，入口需明确提示。

**R4 连接不随会话销毁。** 连接是 workspace 资源，只有"断开共享连接"与"删除连接"两个显式命令能改变它。这条要在用户文档与 UI 文案里写死，否则"关掉页签会话还在"永远会被当成 bug。

**R5 页签自持。** 页签状态只按 `paneId` 存取；任何布局字段都不允许以 `conversationId` 为键。切换会话时页签可以不发任何请求（AI 入口除外），这是本设计最强的一条验收线。

**R6 复制页签是能力探测项。** 宿主若不允许同 `kind` 多实例（见 V3），"复制页签"降级为"新建查询页签"，并在设计文档与 UI 上都标注为受限能力。

---

## 4. 行为规范

### 4.1 关闭当前页签后激活谁

| 层 | 规则 | 理由 |
|---|---|---|
| 内层 | 优先**右邻**，无右邻取**左邻**，都没有则回 `fallback`（`home`） | 与主流编辑器一致；现状取"最后一个"制造"我关的是这个、怎么跳到那个"的错觉（D6） |
| 外层 | **宿主决定，插件不接管** | 插件没有激活 API；插件能做的是保证"宿主切到哪个页签，读的就是那个页签自己的状态" |

外层这条是本次设计的核心：不改宿主行为，也能消除"关 A 导致 B 变样"。

### 4.2 多个页签同时打开

- 布局、内层页签、激活连接、schema 全部独立（L3），**包括同一会话下打开的两个页签**。
- 共享：连接列表与实时状态（L1）、可见库偏好（L1）。
- 会话级共享只发生在 AI 面：同一会话下的两个页签各自发起 AI Query 时，读写同一份 AI 文档与执行记录（见 §7）；这不影响它们的布局。
- 禁止：任一页签的定时器/卸载回调写入另一个 `paneId`。

### 4.3 不同连接的页签

- 连接树选中项、schema、查询页签互不影响。
- 可见库偏好全局共享（"这个连接我想看哪些库"是连接属性），但必须带 `revision` 并显示"该偏好在所有页签生效"的提示；不接受静默 last-write-wins。

### 4.4 切换会话

- 页签不重挂载、不重置布局、不重新拉取连接列表（连接列表是 L1，本来就与会话无关）。
- 仅当用户使用 AI Query / 执行记录 / AI 协作文档时，按**当前**会话解析 `conversationId`；页签上保留草稿，但标记"草稿来自会话 A，尚未同步到会话 B"。
- 主视图没有选中会话时：浏览与只读查询照常，AI 入口置灰并给出提示。

### 4.5 隐藏页签是否轮询 / 写盘

| 宿主 `visible` | 轮询 | 写盘 | 请求 |
|---|---|---|---|
| `false` | 停止 | 暂停 debounce，仅在脏时保留内存 | 取消在途只读请求 |
| `true` 且刚从隐藏变可见 | 立即做一次 revision 对比，再恢复 4s | 恢复 | — |
| `undefined`（旧宿主） | 降频到 10s | 允许 | 不得据此判定"不可见"而销毁资源 |

依据：kit 的 `visible` 可为 `undefined`，且"未知可见性不能停掉资源"；本设计在此基础上补"未知就降频"。

---

## 5. 空白与错误

### 5.1 四态

| 态 | 触发 | 呈现 | 动作 |
|---|---|---|---|
| 加载 | 首次读取页签记录或连接列表未回 | 骨架屏（左树 3 行占位 + 主区一条 40px 占位），保留页签外壳 | 无；超过 8s 显示"仍在读取…" |
| 空 | 加载成功且 `connections.length === 0` | "选择或添加数据库连接" + 添加按钮 | 添加连接 |
| 错误 | 加载失败（网络/401/403/500） | 错误卡片：一句结论 + 状态码 + `requestId`（如有）+ "重试" + "复制诊断" | 重试仅针对读；写操作不自动重试（沿用现有执行边界） |
| 内容 | 正常 | 工作台 | — |

现状把"错误"折进 toast + 空态（D9），必须拆开：**空态不得含任何错误文案，错误态不得表现为空列表**。

### 5.2 error boundary 边界

三层，逐层收窄：

| 层 | 范围 | 失败后 |
|---|---|---|
| B1 面板级 | 整个页签 body | 显示"此页签渲染失败" + 复制诊断（`paneId`、错误摘要、`requestId`）+ "重新载入此页签"；其它页签不受影响 |
| B2 工作区级 | `WorkbenchShell` 的 source 渲染区（`workspaceSources.get(...).render`） | 显示"此数据源暂不可用" + 当前连接名与 dialect + "切换连接"；保留左侧树 |
| B3 行级 | 单条连接 / 单个对象节点 | 该行显示失败标记 + 行内重试；列表其余项照常 |

必须做 B2 的理由：`workspaceSources.get()` 对未知 source 直接 throw（[workspace-registry.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/parts/workspace-registry.ts#L22-L26)），而连接列表是全局共享的——一条数据异常会拖垮整个页签（D8）。B1 是兜底，B3 是体验。

诊断内容脱敏口径：不含 SQL 正文、不含密码、不含主机名以外凭据；`paneId` 截断到 64 字符，不写 `conversationId`（页签与会话解耦后，会话 id 属于执行侧诊断）。

---

## 6. 持久化与迁移

### 6.1 页签独立存储

页签状态独立目录，与会话文件分离：

```
<dsh home>/database/
  panes/<sha256(paneId)[0..32]>.json     ← 新增：页签布局（L3）
  conversations/<sha256(convId)[0..32]>.json  ← 改造：只放 AI 文档 + AI 默认连接（L2）
  executions/*                                ← 不变：执行记录（L2）
  database-workspace.json                     ← 不变：连接定义 + 可见库偏好（L1）
```

页签文件结构（`version: 1`）：

```jsonc
{
  "version": 1,
  "paneId": "tab-…",              // 原样保留，用于认领、诊断与 GC
  "connectionId": "conn-…",       // 本页签激活连接
  "schema": "app",
  "view": "query",
  "queryTabs": [{ "id": "sql:…", "name": "SQL-1", "sql": "select 1" }],
  "activeTabId": "sql:…",
  "draft": {
    "text": "…", "revision": 7,
    "baseRevision": 3,
    "connectionGeneration": "g-…",
    "conversationId": "conv-…"    // 仅记录草稿最近一次同步到的会话，用于提示，不用于分桶
  },
  "updatedAt": "2026-12-15T10:00:00.000Z",
  "lastSeenAt": "2026-12-15T10:00:00.000Z",
  "closedAt": null
}
```

约定：

| 项 | 规则 |
|---|---|
| 文件名 | `sha256(paneId)` 前 32 位；`paneId` 原文写在文件内。禁止把 `paneId` 直接当文件名（可能含路径字符） |
| 写 | 原子写（同目录 tmp + rename），同 `paneId` 串行；写失败置 `storageDegraded`，保留内存态 |
| 读 | 挂载时按 `paneId` 读；文件损坏 → 改名 `.corrupt.<ts>` 留证并降级为空页签，不阻止打开 |
| 上限 | 单页签 `queryTabs` ≤ 8、单条 `sql` ≤ 现有 `SQL_FIELD_MAX_LENGTH`；磁盘页签文件 ≤ 64，超出按 `lastSeenAt` 淘汰 |
| GC | `closedAt` 超过 30 天，或 `lastSeenAt` 超过 30 天的孤立记录（`adoptedBy` 为空且不在线），启动时清理 |
| 缩略 | 不需要目录索引；枚举目录即可，文件数受上限约束 |

### 6.2 恢复时机

1. 页签 body 挂载 → 并行发起「读页签记录」与「读连接列表」；
2. 页签记录命中 → 应用布局（激活连接、schema、内层页签、激活页）；连接列表回来后再校正（连接缺失 → 空态 + 提示，不静默换连接）；
3. 页签记录未命中 → 新建空页签（激活连接取本地最近使用，其次第一条 live）；
4. AI 相关数据（AI 文档、执行记录）**不参与挂载恢复**，只在用户打开 AI Query / 执行记录时按当前会话拉取；
5. 恢复期间展示骨架屏（§5.1 加载态），不显示空态，避免"打开就是没有"的错觉。

宿主重载后：`tab.id` 稳定 → 按 1–5 恢复；不稳定 → 走 §2.3 的 S2 认领；认领失败 → 新建，并在页签头部提示"未恢复上次布局"。

### 6.3 会话级数据清理

| 对象 | 处理 | 说明 |
|---|---|---|
| AI 协同文档（`conversations/<hash>.json` 中该会话段） | 物理删除 | 会话删除即删，不留档 |
| 执行记录与结果文件（`executions/*`） | 物理删除 | 进行中的执行先 cancel 再删 |
| AI 默认连接指针 | 随会话删除 | 属会话级偏好 |
| **页签布局（`panes/*`）** | **不处理** | 页签与会话解耦；删除会话后页签仍可用，只是 AI 入口提示"请选择对话" |
| 连接定义与实时会话（L1） | 不处理 | 见 R4 |
| 归档目录 | 不创建 | 会话数据删除即删，不保留副本 |

删除会话不可回退：入口需明确"AI 文档与执行记录将一并删除且无法恢复；页签布局不受影响"。

### 6.4 旧数据迁移（会话级 workbench → 独立页签）

旧数据形态：`conversation-workbenches/<hash(conversationId)>.json`（v1/v2），`workbenches[connectionId]` 混装了页签布局与 AI 文档。

拆分规则：

| 旧字段 | 去向 | 说明 |
|---|---|---|
| `schema` / `view` / `queryTabs` / `activeTabId` | 页签记录（L3） | 布局部分 |
| `aiDocument` / `sharedQuery` / `aiCollab` | 会话记录（L2） | 只保留文档与控制权，不保留布局 |
| `templates` / `history` | 丢弃 | 新版本模板/历史已由知识库与执行记录承担 |
| `visibleSchemas` | 连接定义（L1） | 现有行为不变 |

转换规则（推荐 M1）：

1. 首次启动新版本时扫描 `conversation-workbenches/`；
2. 每个会话只取**最近更新**的一条 `workbenches[connectionId]` 转为一条"遗留页签记录"，`paneId = "legacy-" + sha256(conversationId + connectionId)[0..16]`，`closedAt = 关闭时间`、`adoptedBy = null`；
3. 其余 `connectionId` 的布局**丢弃**（避免一个会话炸成 N 个页签），并在迁移报告里列出被丢弃的连接名；
4. 会话级字段按 §6.4 上表写入新的 `conversations/<hash>.json`；
5. 旧目录整体保留 30 天（只读，不再写入），30 天后由 GC 删除；期间禁止回退安装旧版（见 §6.5）。

丢弃策略（备选 M2，若产品要求简单）：

- 不转换布局，只迁移 AI 文档与执行记录；首次打开旧页签时给一次性提示"旧布局已不再迁移"，旧目录同样保留 30 天后删除。
- 适用条件：旧版使用面很小、且不接受"认领可能对上别的会话"的不确定性。

选用建议：**M1**。理由是旧布局对老用户价值最高的信息是 queryTabs 与 schema，丢弃会造成明显回退；M1 的代价只是多一个"遗留页签"概念与 30 天 GC。

认领：遗留页签记录参与 §2.3 的 S2 认领；认领后写回 `adoptedBy`，其余遗留记录在 UI 的「恢复上一次布局」入口可见。

### 6.5 兼容性风险

- 若同一 profile 里同时存在旧版（读会话级 workbench）与新版插件，两边会各写各的：旧版继续写 `conversation-workbenches/`，新版写 `panes/`，互不覆盖，但旧版看不到新布局。**因此新版本上线必须与"禁止回退安装旧版"写在同一条发布说明里**，并在 30 天 GC 之后再彻底删除旧目录。
- 页签文件独立后，`paneId` 成为唯一索引；若宿主重载后 `tab.id` 变化且认领失败，会产生孤立记录，依赖 30 天 GC 收敛，不做自动合并。

---

## 7. AI 共编文档与页签独占查询状态

### 7.1 冲突本质

AI 工具只有一份文档（`ExecutionDocument`，按 `conversationId + connectionId` 存取）；而"每页签独占查询状态"要求每个页签有自己的编辑内容。两者不能同时满足"AI 看到的就是用户在编辑的"。页签与会话解耦后，这个冲突多了一层：**同一个页签可能在不同时间服务不同会话**。

### 7.2 三个选项

| 选项 | 做法 | 优点 | 代价 | 判定 |
|---|---|---|---|---|
| O1 全共享 | 所有页签读写同一份会话文档 | AI 上下文稳定，改动最小 | 页签互抢、revision 409、控制权互相覆盖 | 不满足 G1 |
| O2 全独占 | 每页签一份文档，AI 只认页签 | 隔离彻底 | 宿主没有"当前页签"语义，AI 工具契约要改；AI 在无页签时看不到内容 | 成本过高，暂不选 |
| **O3 分层（推荐）** | 会话级「AI 协作文档」+ 页签级「私有草稿」 | 隔离与 AI 上下文兼得 | 需要一次同步动作与 UI 提示 | **推荐** |

### 7.3 O3 的具体规则

1. **会话文档**仍是 `aiDocument`，是 AI 工具唯一读写的对象，归 L2。
2. **页签草稿** `panes/<hash>.json` 的 `draft` 归 L3，带四个锚：`revision`（草稿版本）、`baseRevision`（fork 时会话文档版本）、`connectionGeneration`、`conversationId`（最近一次同步到的会话，仅用于提示）。
3. 页签打开/切连接时：若本地无草稿 → 从**当前会话**文档 fork，`baseRevision = 文档 revision`；若有草稿 → 沿用，不覆盖。
4. 执行始终用**草稿快照**，`identity` 里带 `(connectionId, generation, revision, sql 摘要)`，回执落到当前会话的执行记录；这一步不改现有执行边界，只换"文档来源"。
5. 回写会话文档只发生在两个显式时机：用户点「发送到 AI 协作」；或控制权为 `user` 且用户执行成功。回写时若 `baseRevision` 已落后 → 走既有"冲突"分支：提示、保留草稿、**不覆盖**。
6. AI 写入时若页签草稿 `dirty`：不覆盖草稿，只在页签上打"AI 有新版本"标记，用户点开才接受。
7. **切换会话后**：草稿保留，`draft.conversationId` 与当前会话不同则标记"草稿来自会话 A，尚未同步到会话 B"；允许继续执行（记录落到当前会话），但不自动回写会话文档。
8. UI 必须能看出差异：页签标题加 `•` 表示"草稿未同步"，AI 面板显示"当前会话文档版本 r7 / 本页签基于 r3"。

### 7.4 需要产品确认的两点

- 是否允许"页签草稿未同步时执行"（当前设计：允许，执行走草稿快照）；若不允许，则执行前强制同步，代价是打断"试一下"的流程。
- AI 在会话里回答时引用的是会话文档，可能与用户页签里正在改的 SQL 不同；文案上需要一句"AI 看到的是已同步版本"。

---

## 8. 验收标准

### 8.1 环境与前置

- 宿主：DSH Desktop ≥0.2.2-rc.2（`sessions.list` 只有 `byId`，`uiSession` 必须注入）。
- 数据：至少 2 个连接（1 个 MySQL + 1 个 Redis 或 Kafka，用于验证 source 差异），2 个会话。
- 分层报告：单测 / 受控 UI / 真实宿主分开写，未执行标 `NOT_RUN`。

### 8.2 身份与解耦（对应 G1 G4）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-I1 | 打开数据库页签，记录 `tab.id` | 请求 URL 带 `paneId` 且等于 `tab.id`；DOM 上 `[data-pane]` 一致；布局请求**不带** `conversationId` |
| S-I2 | 再开一个数据库页签，A/B 各选不同连接 | 两个页签的请求 `paneId` 不同；各自 `activeConnectionId` 不互相改写 |
| S-I3 | 在页签 1 新建 SQL 页签、改 schema；观察页签 2 | 页签 2 的 queryTabs / schema / 激活项完全不变 |
| S-I4 | 在页签 1 改可见库过滤 | 页签 2 收到 `CONNECTION_CHANGED` 后列表一致，但页签 2 的 `schema`/`queryTabs` 不变；提示语说明"全局偏好" |
| S-I5 | 每个页签的 `panes/<hash>.json` | 写入只命中自己的文件；服务端日志出现跨 `paneId` 写入即失败 |
| S-I6 | 页签隐藏（`visible=false`） | 4s 轮询停止；无布局写请求；恢复可见后有一次 revision 对比请求 |
| **S-I7** | **主视图从会话 A 切到会话 B，再切回 A** | **页签不重挂载**；树、schema、queryTabs、激活连接、激活内层页签全部不变；除 AI Query 外**没有任何带 `conversationId` 的请求**；无新的布局读写 |
| **S-I8** | **两个页签同时指向同一会话并使用 AI Query** | 两者布局互不影响；AI 文档与执行记录按会话共享；各自草稿独立，`baseRevision` 可不同 |
| **S-I9** | **主视图无选中会话时打开页签** | 浏览与只读查询可用；AI 入口置灰并提示选择对话；不出现空白 |

### 8.3 关闭语义（对应 G2）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-C1 | 三个外层页签，关闭中间那个 | 剩余两个页签布局、激活项、草稿均不变；被关页签记录 `closedAt` 非空 |
| S-C2 | 关闭当前页签后立即重开 | 新页签要么恢复该记录（S1），要么按 S2 认领；**不得**把相邻页签的 queryTabs 显示出来 |
| S-C3 | 关闭时存在未保存草稿 | 有一次 CAS 写；若 CAS 失败，写入丢弃并产生一条诊断，不覆盖服务端 |
| S-C4 | 关闭最后一个页签 | 连接仍 `live`（除非显式断开）；执行记录仍在；重开后布局恢复 |
| S-C5 | 关闭内层查询页签（非末尾） | 激活右邻；右邻不存在则左邻；再否则 `home`；`closedDrafts` 不再隐式复活；"最近关闭"需显式入口（若实现） |
| **S-C6** | **删除会话 A** | `panes/*` 文件与 `closedAt` 标记**均不变**（`existsSync === true`，内容哈希一致）；页签继续可用；该会话的 AI 文档、执行记录与结果文件被删除；连接列表不变；磁盘上不出现归档目录 |
| S-C6b | 删除会话时清理失败（只读目录） | 会话删除本身完成；`storageDegraded=true`；诊断里能定位残留文件；不得把残留重新写回 AI 文档 |
| S-C7 | 断开共享连接 | 所有页签该连接 `live=false`；布局保留；页签内提示"登录已断开，需重新登录"；不出现空白 |
| **S-C8** | **删除会话后重开该页签** | 布局从 `panes/*` 正常恢复；AI Query 提示"请选择对话"；不出现空白、不回退到默认布局 |

### 8.4 状态与恢复（对应 G3）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-R1 | 断开网络后打开页签 | 错误态卡片（含状态码 + 重试 + 复制诊断），不是空态、不是白屏 |
| S-R2 | 故障注入：让 `workspaceSources.get()` 抛错 | 仅该 source 区域显示"此数据源暂不可用"，左侧树与页签栏仍在；其它页签不受影响 |
| S-R3 | 故障注入：让页签渲染抛错 | 面板级 boundary 生效，其它页签可用；诊断含 `paneId` 且不含 SQL 正文 |
| **S-R4** | **宿主重载** | **页签按 `paneId` 恢复（不依赖会话）**；若认领，认领来源可解释（提示"已恢复上一次布局"）；无跨页签串台；无会话参与的请求 |
| S-R5 | 无任何连接 | 空态文案与"添加连接"按钮；不出现任何错误文案 |
| S-R6 | `visible` 为 `undefined`（旧宿主模拟） | 轮询降频到 10s，不销毁工作台，不误判为隐藏 |
| **S-R7** | **重载后先删掉会话，再打开页签** | 布局仍完整恢复；仅 AI 入口受影响；证明页签恢复与会话无关 |

### 8.5 迁移（对应 §6.4）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-M1 | 用旧 v2 文件启动（M1 策略） | 生成 `legacy-*` 页签记录（每会话一条）与新的 `conversations/<hash>.json`；`aiDocument`/`sharedQuery` 出现在会话记录中，布局字段只出现在页签记录中 |
| S-M2 | 旧会话有多个连接布局 | 只有最近更新的那条被转换；其余按规则丢弃，并在迁移报告中列出被丢弃的连接名 |
| S-M3 | 新页签首次打开且存在遗留记录 | 按 S2 认领成功并写回 `adoptedBy`；UI 提示"已恢复上次布局"；不出现跨会话串台 |
| S-M4 | 30 天后 | 旧 `conversation-workbenches/` 目录被 GC 删除；未认领的遗留页签记录一并清理 |
| S-M5 | 写盘失败 | `storageDegraded=true`，UI 顶部"布局存储降级"，后续编辑不丢内存态 |
| S-M6 | 禁止回退 | 发布说明包含"禁止回退安装旧版"；回退后新版 `panes/*` 不被旧版读取（旧版报空布局，不删文件） |

### 8.6 AI 共编（对应 §7）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-A1 | 页签 1 打开 AI Query，页签 2 也打开（同会话） | 两个页签各自显示 `baseRevision`；编辑互不影响 |
| S-A2 | 页签 1 执行 | 执行 identity 使用页签草稿快照；回执落到页签 1 的结果网格与当前会话执行记录；页签 2 结果不变 |
| S-A3 | 页签 1 点「发送到 AI 协作」 | 会话文档 revision+1；页签 2 收到新版本标记但不被覆盖 |
| S-A4 | AI 在会话里改写文档，页签 1 有未同步草稿 | 草稿保留，页签 1 显示"AI 有新版本"，不自动覆盖 |
| **S-A5** | **页签在会话 A 有草稿，主视图切到会话 B 后执行** | 草稿保留并提示"来自会话 A"；执行记录落到会话 B；不自动回写会话 B 的文档；页签布局不变 |

### 8.7 自动化分层

| 层 | 入口 | 覆盖 |
|---|---|---|
| 单测 | `npm run check`（typecheck + test + build） | 页签 store（读/写/GC/上限）、`paneId` 键构造、会话清理边界（只删 L2）、旧数据拆分迁移、CAS 写、关闭激活规则 |
| 受控 UI | `npm run test:sql-workspace`（`scripts/sql-workspace-ui-acceptance.mjs`） | S-I3、S-I7、S-C5、S-C6、S-A1~A2、S-R2 |
| 真实宿主 | `scripts/*-ui-acceptance.mjs` + 手测 | S-I1~I9、S-C1~C8、S-R1~R7、S-M1~M6（本轮 **NOT_RUN**） |

### 8.8 通过判据

- G1–G4 全部满足，且下列"反例断言"全绿（现状会失败、修好后必须通过）：
  - **S-I7 切换会话页签不变**（含"无带 conversationId 的布局请求"）；
  - **S-C6 删除会话不影响页签**（`panes/*` 内容哈希不变）；
  - **S-R4 / S-R7 重载后页签恢复**（且不依赖会话存在）；
  - **S-I3 页签之间布局互不影响**。
- 全量回归：4 个数据源 × 深浅色 × 420/768/1200px 无布局回归；无白屏；关闭页签后 5 分钟内不得出现指向已关闭 `paneId` 的写请求。

---

## 9. 实施顺序与风险

| 阶段 | 内容 | 依赖 | 风险 |
|---|---|---|---|
| P0 止血 | B1/B2 boundary、四态拆分、`uiSession` 注入与 kit 对齐、卸载不回写 | 无 | 低；可独立上线 |
| P1 身份 | `paneId` 贯通请求与持久化、内层关闭激活相邻、可见性开关、切会话不再换布局 | V1–V6 结论 | 中；`tab.id` 不稳定时走 S2，需额外认领测试 |
| P2 模型 | 页签独立存储 + 会话 store 拆分 + 旧数据迁移 + 会话删除只清 L2 | P1 | 中高；迁移与 GC 需一次真实数据演练 |
| P3 共编 | O3 草稿分层与跨会话提示 | 产品确认 §7.4 | 高；改 AI 语义，需与 AI 工具负责人对齐 |

风险清单：

1. **`tab.id` 不稳定** → S2 认领可能与"独占"冲突；缓解见 §2.3 第 5 条与 S-R4。
2. **宿主不支持同 kind 多实例** → "复制页签"不可用，收敛为内层页签（S3）。
3. **迁移把会话布局炸成多个页签** → 已用"每会话只转一条"约束；仍需 S-M2 演练。
4. **孤立页签文件堆积** → 依赖 30 天 GC 与 64 文件上限；需监控 `panes/` 文件数。
5. **O3 改 AI 语义** → 需要产品与 AI 工具侧共同确认；未确认前 `aiDocument` 保持会话级，仅做"不互相覆盖"的最小保护。
6. **与在途修复并行** → P0/P1 与当前 bugfix 可能改同一批文件（`index.tsx`、`database-workspace.tsx`、`workspace-bindings.tsx`、`conversation-workbench-store.ts`），落地前需先对齐改动范围。

## 10. 非目标

- 不引入远程终端式的页签独占锁。
- 不做跨页签共享查询面板。
- 不改执行/写入边界、AI 工具集合、凭证与脱敏策略。
- 不接管宿主的外层页签激活顺序。
- 不为"完整性"新增公共状态框架；L3 状态由独立页签 store 承载，客户端只做键隔离。
- 不保留会话数据的归档副本（删除即删）；页签布局也不做版本归档。
