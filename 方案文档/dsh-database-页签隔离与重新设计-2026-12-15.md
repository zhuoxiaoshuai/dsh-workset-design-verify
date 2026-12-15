# dsh-database：页签隔离与重新设计

日期：2026-12-15
对象：dsh-database 0.1.0-alpha.12.18（远端 `main` = 5d2b900）
性质：设计文档。只描述目标模型、契约与验收口径，不含业务代码改动。
依据：本仓《DSH 插件体系-全局结构梳理与改造路线-2026-12-15》§R5 与只读评审结论；所有现状引用均标注代码位置。

## 0. 阅读口径

- **证据等级**：`A` = 代码里可直接看到的事实；`B` = 事实清楚、结论依赖运行时行为；`C` = 静态推断，未复现。
- **两层页签**：本文区分「外层页签」（DSH 右侧栏里 kind=`database` 的面板实例，宿主管理）与「内层页签」（面板内的 查询 / 对象 / AI / 经验库 页签，插件管理）。两者生命周期不同，不能混用一套设计。
- **术语**：`conversationId` = DSH 会话 id；`paneId` = 外层页签实例 id；`queryTabId` = 内层查询页签 id；`generation` = 连接实时会话代次。
- 第 8 节是验收口径，可直接转成测试用例；标 `NOT_RUN` 的项表示本轮未执行。

---

## 1. 目标与现状差距

### 1.1 四条可检验的设计目标

| 编号 | 目标 | 检验方式 |
|---|---|---|
| G1 | 任一页签的常规操作不改变另一个页签的**可见状态**（显式全局命令除外） | 双页签并排，操作 A 页签，B 页签 DOM 无变化 |
| G2 | 任一页签关闭后，其独占状态不再参与其它页签的读写 | 关 A 页签后 B 页签的布局、草稿、激活项均不变；重载后也不会被 A 的旧数据覆盖 |
| G3 | 任一页签在任何时刻呈现 加载 / 空 / 错误 / 内容 之一，**不允许全白** | 故障注入后页面有可读文案与可执行动作 |
| G4 | 页签身份可双向判定：`pane → conversation` 与 `conversation → panes` | 任一时刻能从持久化数据反查某会话有几个页签、各是什么布局 |

### 1.2 现状为什么不符合要求

| # | 差距 | 现状证据 | 违反 |
|---|---|---|---|
| D1 | **页签没有身份**。外层页签的 `tab.id` 与 `tab.signal` 取到即丢，插件内不存在页签维度的键 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L59-L61) | G1 G2 G4 |
| D2 | **状态按"会话 + 连接"分桶，没有页签维度**。同会话两个页签共用一份可写布局，后写赢 | [conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L48-L51)、[workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L92-L119) | G1 G2 |
| D3 | **全局单值指针**。`lastActiveId` 只有一个，任一页签切连接都改它，并 bump 全局 revision，诱发所有页签重新拉取 | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L268-L275)、[connection-api.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-api.ts#L185-L188) | G1 |
| D4 | **连接偏好写成全局行**。`visibleSchemas` 落在保存连接上，一个页签的过滤影响所有会话 | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L276-L293) | G1 |
| D5 | **关闭语义缺失**。关闭页签只是卸载视图；卸载回调反而把状态写回（复活）；会话删除路径不清理布局与执行记录 | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L120-L130)、[conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L112-L121)（`archive()` 零调用点，且语义只是移入归档而非删除）、[register.ts](file:///workspace/dsh-database-8oppt5h2/src/host/register.ts#L61) | G2 |
| D6 | **"当前"按位置推导**。内层页签关闭后激活最后一个而非相邻；连接删除用下标兜底 | [workspace-navigation.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/source/workspace-navigation.ts#L22-L31)、[database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L210-L224) | G1 |
| D7 | **uid 解析只有一条腿**。`sessions.current` 在 0.2.x 快照不存在，是死支；`uiSession` 未注入使第二来源失效 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L48-L54)、[current-resolver.ts](file:///workspace/dsh-database-8oppt5h2/src/client/current-resolver.ts#L17) | G3 G4 |
| D8 | **没有错误边界**。`workspaceSources.get()` 对未知 source 直接 throw，面板级无 boundary → 整块白 | [workspace-registry.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/parts/workspace-registry.ts#L22-L26)、[workbench-shell.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/workbench-shell.tsx#L214-L218) | G3 |
| D9 | **三态未区分**。"加载中 / 无连接 / 读取失败"共用空态文案和 toast，失败后界面与"没有数据"无法区分 | [database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L109-L130)、[:286-L299](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L286-L299) | G3 |
| D10 | **隐藏页签仍在工作**。宿主可见性被硬编码为 `visible: true`，隐藏页签照常 4s 轮询、400ms 写盘 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L61)、[database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L145-L163) | G1 |
| D11 | **关闭的查询页签会隐式复活**。关掉的查询页签进 `closedDrafts` 栈，"新建查询"会把它弹回来 | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L66-L71)、[:234-L248](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L234-L248) | G2 |

一句话总结：**现状是"会话级工作台 + 按位置选当前"，不是"页签级工作台 + 按身份选当前"**。用户说"完全不符合要求"，对应的是 D1+D2+D5 三条结构性缺口，其余是它们的症状。

---

## 2. 状态模型

### 2.1 四层

| 层 | 键 | 内容 | 寿命 | 写者 | 可见范围 | 持久化 |
|---|---|---|---|---|---|---|
| L1 连接 | `conn:<id>` + `generation` | 定义、能力、实时健康、可见库偏好 | 跨会话、跨页签 | Host，仅显式命令 | 全部页签 | `database-workspace.json`（定义）+ `visibleSchemas` |
| L2 会话 | `conv:<conversationId>` | 执行记录、AI 协作文档、AI 默认连接指针、知识范围 | 会话创建 → 会话删除 | Host + AI 工具 | 本会话全部页签 | `executions/*`、`conversation-workbenches/<hash>.json` 的 `conversation` 段 |
| L3 页签 | `pane:<conversationId>::<paneId>` | 激活连接、schema、内层 queryTabs、activeTabId、页签私有草稿、视图偏好 | 页签创建 → 关闭（记录保留）→ 会话删除时物理删除 | 仅本页签 | 仅本页签 | 同文件 `panes[paneId]` |
| L4 组件瞬态 | 组件实例 | 搜索词、侧栏宽度、展开集合、菜单、busy、对话框 | 挂载 → 卸载 | 组件 | 仅本页签 | 不持久化 |

三条不变量：

1. **L1 只读引用**：页签是连接的引用者而不是所有者；断开/删除/编辑是"影响所有页签"的显式命令，服务端先落盘再广播。
2. **L2 不因页签关闭而改变**：关页签不改执行记录、不改 AI 文档、不改 AI 默认连接。
3. **L3 只被本页签写**：任何写都带 `paneId` 与 `revision`（CAS），跨页签写入视为 bug。

### 2.2 paneId 的来源

首选 **宿主 `tab.id`**：`TabBodyProps.useTabInfo().tab.id` 已经是页签实例身份（kit 的 `PluginPageContext.tabId` 同源），当前被丢弃。使用它不需要插件维护页签目录，符合 kit「不维护第二份会话目录或页签表」的约定。

要求：

- `paneId` 必须同时出现在**前端请求**（`?conversationId=…&paneId=…`）与**持久化键**（`panes[paneId]`）。
- `paneId` 不得参与任何跨页签键（如 `visibleSchemas`、执行记录）。
- `paneId` 进入日志/错误面板时必须截断（≤64 字符），不写入 SQL 正文。

### 2.3 tab.id 生命周期验证方案

`tab.id` 是否在重载、隐藏、重新打开后保持，决定方案是"直接用"还是"加认领"。本轮**未执行**（需要 DSH Desktop ≥0.2.2-rc.2），实施前必须先做：

| 步骤 | 操作 | 记录 |
|---|---|---|
| V1 | 会话 A 打开数据库页签，控制台打印 `tab.id`、`sessionId`、`visible` | `id` 是否非空、格式（uuid? 序号?） |
| V2 | 切到会话 B，再切回 A | 同一页签 `tab.id` 是否不变；`visible` 是否切换 |
| V3 | 会话 A 再开一个数据库页签（若宿主允许同 kind 多实例） | 两个 `tab.id` 是否不同 |
| V4 | 隐藏侧栏 / 折叠面板（若宿主提供） | `visible` 是否为 `false`；未提供时是否为 `undefined` |
| V5 | 关闭页面重新打开（宿主重载） | `tab.id` 是否恢复为原值 |
| V6 | 关闭其中一页再重开 | 新页签 `tab.id` 是复用还是新建 |

判定与降级：

| 观察结果 | 结论 | 采用策略 |
|---|---|---|
| V1–V6 全部稳定且唯一 | `tab.id` 可作长期键 | **S1：直接使用** |
| V5 变化，其余稳定 | 重载后身份丢失 | **S2：认领**（见下） |
| V2 或 V6 变化 | 仅单次会话内稳定 | **S2 + 每次挂载都写回**（认领后立即更新记录） |
| V3 两个页签同 id | 宿主不支持同 kind 多实例 | **S3：会话单面板**，隐藏"复制页签"，内层页签承担多查询 |

**S2 认领规则**（只在 V5/V6 失败时启用）：

1. 页签挂载时先按 `tab.id` 找 `panes[paneId]`；
2. 找不到则在该 conversation 下找 `closedAt` 为空、且未被其它在线页签占用的记录；恰好一条 → 直接认领并改写键；
3. 多条 → 取 `updatedAt` 最新的一条认领，其余保留为"可恢复布局"，UI 提供「恢复上一次布局」入口，不静默合并；
4. 没有 → 新建空页签；
5. 认领是**单向改写**，不做合并，避免把两个页签的页签列表混在一起。

S2 的代价是"重载后可能认领到同会话另一个页签的布局"，因此必须配合 8.3 的断言 S-R4 验证；若产品不接受，退化为 S3（会话单面板），把多布局能力收敛到内层页签。

---

## 3. 生命周期

### 3.1 总表

| 事件 | 责任方 | 页签（L3） | 会话（L2） | 连接（L1） | 持久化动作 |
|---|---|---|---|---|---|
| 新建外层页签 | 宿主 + 插件 | 惰性创建 `panes[paneId]`；激活连接 = `conversation.lastConnectionId` → 否则第一条 live → 否则空态 | 不变 | 不变 | 首次写入时才落盘 |
| 切换外层页签 | 宿主 | 不动数据；`visible` 变化触发订阅开关 | 不变 | 不变 | 无 |
| 切换内层页签 | 插件 | `activeTabId` 变，写本页签 | 不变 | 不变 | 本页签 CAS 写 |
| 复制页签 | 宿主（能力探测）+ 插件 | 新 `paneId`，深拷贝源页签布局，**不共享引用**；新页签立即落盘 | 不变 | 不变，只增加引用 | 新记录 + 源记录不变 |
| 关闭当前外层页签（非末尾） | 宿主 | 卸载前 CAS flush 脏草稿 → 标 `closedAt` → 停止订阅 | 不变 | 不变（不断开） | 只写本页签 |
| 关闭最后一个外层页签 | 宿主 | 同上；面板消失 | 不变 | 不变 | 同上 |
| 关闭内层查询页签 | 插件 | 从 `queryTabs` 移除；激活右邻→左邻→`fallback`；不再进隐式草稿栈 | 不变 | 不变 | 本页签 CAS 写 |
| 会话删除 | 宿主事件 | 全部页签记录物理删除，内存缓存同步移除 | 会话级执行记录删除（不留档），AI 文档一并删除 | **不变**（明确写死） | `purge(conversationId)` 接线：删布局文件与其备份 |
| 连接断开 | Host 命令 | 该连接 `live=false`，布局保留；in-flight 变 `unknown` 不重试 | 不变 | 实时会话销毁 | 广播 `CONNECTION_CHANGED` |
| 连接编辑换代 | Host 命令 | 重置执行身份、清 in-flight 结果、保留草稿 | 不变 | 新 `generation` | 广播 + 页签清结果 |
| 宿主重载 | 插件 | 按 `paneId` 恢复；失败走 S2 认领；再失败新建 | 不变 | 宿主进程内连接已丢失 → `live=false`，等待重连 | 读 v3 |
| 插件卸载 | 插件 | effect 释放，取消订阅 | 不变 | 不主动断开（交给 Host dispose） | 无 |

### 3.2 关键规则

**R1 关闭 ≠ 删除。** 关闭外层页签只结束"视图 + 该页签的独占状态参与度"，不删除会话、不断开连接、不删执行记录。UI 必须在关闭确认里写清影响面（"仅关闭此页签，数据库登录与执行记录保留"）。

**R2 关闭必须幂等且不回写。** 卸载回调只允许在**脏**时写，且必须带 `revision` CAS；CAS 失败就丢弃本地改动并记录一条诊断，不允许无条件覆盖。现状的 unmount flush 是 D5 的直接来源，必须改掉。

**R3 会话删除必须清理，且不留档。** `api-session/removed` 的现有接线只做 `releaseOwner`（终止连接尝试 + 取消执行），要补 `purge(conversationId)`：删除该会话的 v3 布局文件及同目录的 `.v2.bak` / `.corrupt.bak`，移除内存缓存条目，并删除该会话的执行记录（含已落盘的结果文件）。不创建归档目录、不保留可恢复副本——删除即不可回退，因此该语义必须写进用户文档，并在任何可能触发删除的入口做明确提示。`Entry.session` 要么接入归属校验，要么删掉，不能继续做死字段。

**R4 连接不随会话销毁。** 连接是 workspace 资源，只有"断开共享连接"与"删除连接"两个显式命令能改变它。这条要在用户文档与 UI 文案里写死，否则"关掉页签会话还在"永远会被当成 bug。

**R5 复制页签是能力探测项。** 宿主若不允许同 `kind` 多实例（见 V3），"复制页签"降级为"新建查询页签"，并在设计文档与 UI 上都标注为受限能力。

---

## 4. 行为规范

### 4.1 关闭当前页签后激活谁

| 层 | 规则 | 理由 |
|---|---|---|
| 内层 | 优先**右邻**，无右邻取**左邻**，都没有则回 `fallback`（`home`） | 与主流编辑器一致；现状取"最后一个"制造"我关的是这个、怎么跳到那个"的错觉（D6） |
| 外层 | **宿主决定，插件不接管** | 插件没有激活 API；插件能做的是保证"宿主切到哪个页签，读的就是那个页签自己的状态" |

外层这条是本次设计的核心：不改宿主行为，也能消除"关 A 导致 B 变样"。

### 4.2 同会话多页签

- 布局、内层页签、激活连接、schema 全部独立（L3）。
- 共享：执行记录（L2）、AI 协作文档（见 §7）、连接列表与实时状态（L1）、可见库偏好（L1）。
- 禁止：任一页签的定时器/卸载回调写入另一个页签的 `paneId`。

### 4.3 不同连接的页签

- 连接树选中项、schema、查询页签互不影响。
- 可见库偏好全局共享（"这个连接我想看哪些库"是连接属性），但必须带 `revision` 并显示"该偏好在所有页签生效"的提示；不接受静默 last-write-wins。

### 4.4 隐藏页签是否轮询 / 写盘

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
| 加载 | 首次 `listWorkspace` 未回或 `seeded=false` | 骨架屏（左树 3 行占位 + 主区一条 40px 占位），保留页签外壳 | 无；超过 8s 显示"仍在读取…" |
| 空 | 加载成功且 `connections.length === 0` | "选择或添加数据库连接" + 添加按钮 | 添加连接 |
| 错误 | 加载失败（网络/401/403/500） | 错误卡片：一句结论 + 状态码 + `requestId`（如有）+ "重试" + "复制诊断" | 重试仅针对读；写操作不自动重试（沿用现有执行边界） |
| 内容 | 正常 | 工作台 | — |

现状把"错误"折进 toast + 空态（D9），必须拆开：**空态不得含任何错误文案，错误态不得表现为空列表**。

### 5.2 error boundary 边界

三层，逐层收窄：

| 层 | 范围 | 失败后 |
|---|---|---|
| B1 面板级 | 整个页签 body | 显示"此页签渲染失败" + 复制诊断（`paneId`、`conversationId`、错误摘要、`requestId`）+ "重新载入此页签"；其它页签不受影响 |
| B2 工作区级 | `WorkbenchShell` 的 source 渲染区（`workspaceSources.get(...).render`） | 显示"此数据源暂不可用" + 当前连接名与 dialect + "切换连接"；保留左侧树 |
| B3 行级 | 单条连接 / 单个对象节点 | 该行显示失败标记 + 行内重试；列表其余项照常 |

必须做 B2 的理由：`workspaceSources.get()` 对未知 source 直接 throw（[workspace-registry.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/parts/workspace-registry.ts#L22-L26)），而连接列表是全局共享的——一条数据异常会拖垮整个页签（D8）。B1 是兜底，B3 是体验。

诊断内容脱敏口径：不含 SQL 正文、不含密码、不含主机名以外凭据；`paneId`/`conversationId` 截断到 64 字符。

---

## 6. 持久化与迁移

### 6.1 v3 结构

文件仍按会话分文件：`<dsh home>/database/conversation-workbenches/<sha256(conversationId)[0..32]>.json`。

```jsonc
{
  "version": 3,
  "conversation": {
    "lastConnectionId": "conn-…",     // 仅用于新页签 seed 与 AI 默认连接
    "updatedAt": "2026-12-15T10:00:00.000Z"
  },
  "panes": {
    "<paneId>": {
      "connectionId": "conn-…",        // 该页签当前激活连接
      "schema": "app",
      "view": "query",
      "queryTabs": [{ "id": "sql:…", "name": "SQL-1", "sql": "select 1" }],
      "activeTabId": "sql:…",
      "draft": { "text": "…", "revision": 7, "baseRevision": 3, "connectionGeneration": "g-…" },
      "updatedAt": "…",
      "closedAt": null
    }
  }
}
```

字段归属：

| 字段 | 归属 | 说明 |
|---|---|---|
| `conversation.lastConnectionId` | L2 | AI 默认连接 + 新页签 seed；页签切换连接时同时更新，但**不**用于覆盖其它页签 |
| `panes[paneId].connectionId` | L3 | 页签激活连接 |
| `schema` / `view` / `queryTabs` / `activeTabId` | L3 | 从 v2 `ConnectionWorkbench` 平移 |
| `draft` | L3 | 新增：页签私有 SQL 草稿 + 锚（见 §7） |
| `visibleSchemas` | L1 | **留在连接定义**，不进页签；带 `visibleSchemasRevision` |
| `sharedQuery` / `aiDocument` | L2 | 会话级 AI 协作面，不进页签 |

上限（沿用现值，避免一次改动过多）：`panes` ≤ 16/会话、`queryTabs` ≤ 8/页签、单条 `sql` ≤ 现有 `SQL_FIELD_MAX_LENGTH`、内存缓存仍 200 会话 LRU。

### 6.2 v2 → v3 迁移

| 阶段 | 动作 |
|---|---|
| 读 | 先按 v3 解析；`version===2` 时把 `workbenches[connectionId]` 映射成 `panes["legacy:" + connectionId]`，`conversation` 段用 `workbenches` 里最后一次 `activeTabId` 推断 `lastConnectionId` |
| 备份 | 升级前写 `<file>.v2.bak`；已存在则不覆盖 |
| 写 | 首次成功迁移后才输出 v3；失败保持 v2 只读 + `storageDegraded=true`，UI 显示"布局存储降级，修改不会保存" |
| 兼容窗口 | v3 写入器必须能读 v2；**禁止**从 v3 降级写回 v2 |
| 认领 | `legacy:<conn>` 记录参与 §2.3 的 S2 认领，保证老用户第一次打开能接上旧布局 |
| 删除 | 会话删除时 `purge(conversationId)` 物理删除 v3 文件及 `*.v2.bak` / `*.corrupt.bak`，移除内存缓存；不创建 `removed-conversation-workbenches` 之类归档目录 |

### 6.3 会话删除的清理范围

| 对象 | 处理 | 说明 |
|---|---|---|
| `<hash>.json`（v3 布局） | 物理删除 | 含 `conversation` 段与全部 `panes` |
| `<hash>.json.v2.bak` / `.corrupt.bak` | 物理删除 | 迁移备份随会话一起清理，不留档 |
| 内存缓存条目（200 会话 LRU） | 移除 | 防止删除后又被内存快照写回 |
| 执行记录（`executions/*` 与该会话的结果文件） | 物理删除 | 含已落盘的结果正文；进行中的执行先 cancel 再删 |
| 连接定义与实时会话（L1） | **不处理** | 见 R4；只有"断开共享连接 / 删除连接"能改它 |
| 归档目录 | **不创建** | 目标状态不存在 `removed-conversation-workbenches`；若历史实验遗留该目录，按一次性清理处理，不属于设计语义 |

删除是不可回退操作，因此：删除入口必须明确告知"布局、草稿、执行记录将一并删除且无法恢复"；清理失败时不能吞错，要在 `storageDegraded` 中体现并记录一条可查诊断（残留文件需可定位），但不得因此阻止会话删除本身完成。

### 6.4 兼容性风险

- 若同一 profile 里同时存在旧版（读 v2、写 v2）与新版插件，会出现 v3 被旧版当损坏文件改名 `.corrupt` 的情况。缓解：v3 文件保留 `version: 3` 且旧版 `parse` 的版本白名单只有 1/2 —— 旧版会走 `.corrupt.bak` 分支，不删数据但会让新版读不到。**因此 v3 上线必须与"禁止回退安装旧版"写在同一条发布说明里**，或在旧版无法识别时按 `null` 处理而不是改名（需旧版配合，属于跨版本约定）。

---

## 7. AI 共编文档与页签独占查询状态

### 7.1 冲突本质

AI 工具只有一份文档（`ExecutionDocument`，按 `conversationId + connectionId` 存取）；而"每页签独占查询状态"要求每个页签有自己的编辑内容。两者不能同时满足"AI 看到的就是用户在编辑的"。

### 7.2 三个选项

| 选项 | 做法 | 优点 | 代价 | 判定 |
|---|---|---|---|---|
| O1 全共享 | 维持现状：所有页签读写同一份 `aiDocument` | AI 上下文稳定，改动最小 | 页签互抢、revision 409、控制权互相覆盖（D2 的一部分） | 不满足 G1 |
| O2 全独占 | 每页签一份文档，AI 只认"页签" | 隔离彻底 | 宿主没有"当前页签"语义，AI 工具契约要改；AI 在无页签时会看不到内容 | 成本过高，暂不选 |
| **O3 分层（推荐）** | 会话级「AI 协作文档」+ 页签级「私有草稿」 | 隔离与 AI 上下文兼得 | 需要一次同步动作与 UI 提示 | **推荐** |

### 7.3 O3 的具体规则

1. **会话文档**仍是 `aiDocument`，是 AI 工具唯一读写的对象，归 L2。
2. **页签草稿** `panes[paneId].draft` 归 L3，带三个锚：`revision`（草稿版本）、`baseRevision`（fork 时会话文档版本）、`connectionGeneration`。
3. 页签打开/切连接时：若本地无草稿 → 从会话文档 fork，`baseRevision = 文档 revision`；若有草稿 → 沿用，不覆盖。
4. 执行始终用**草稿快照**，`identity` 里带 `(connectionId, generation, revision, sql 摘要)`，保证回执可对齐；这一步不改现有执行边界，只是把"文档来源"从会话文档换成草稿快照。
5. 回写会话文档只发生在两个显式时机：
   - 用户点「发送到 AI 协作」（或执行成功后按产品配置自动同步）；
   - 控制权为 `user` 且用户执行成功。
   回写时若 `baseRevision` 已落后于当前文档 revision → 走既有"冲突"分支：提示、保留草稿、**不覆盖**（与 api-workbench 的 dirty 不覆盖策略一致）。
6. AI 写入时若页签草稿 `dirty`：不覆盖草稿，只在页签上打"AI 有新版本"标记，用户点开才接受。
7. UI 必须能看出差异：页签标题加 `•` 表示"草稿未同步"，AI 面板显示"当前会话文档版本 r7 / 本页签基于 r3"。

### 7.4 需要产品确认的两点

- 是否允许"页签草稿未同步时执行"（当前设计：允许，因为执行走草稿快照）；若不允许，则执行前强制同步，代价是打断"试一下"的流程。
- AI 在会话里回答时引用的是会话文档，可能与用户页签里正在改的 SQL 不同；文案上需要一句"AI 看到的是已同步版本"。

---

## 8. 验收标准

### 8.1 环境与前置

- 宿主：DSH Desktop ≥0.2.2-rc.2（`sessions.list` 只有 `byId`，`uiSession` 必须注入）。
- 数据：至少 2 个连接（1 个 MySQL + 1 个 Redis 或 Kafka，用于验证 source 差异），2 个会话。
- 分层报告：单测 / 受控 UI / 真实宿主分开写，未执行标 `NOT_RUN`。

### 8.2 身份与隔离（对应 G1 G4）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-I1 | 会话 A 打开数据库页签，记录 `tab.id` | 请求 URL 带 `paneId` 且等于 `tab.id`；DOM 上 `[data-pane]` 一致 |
| S-I2 | 会话 A 再开一个数据库页签，A/B 各选不同连接 | 两个页签的请求 `paneId` 不同；各自 `activeConnectionId` 不互相改写 |
| S-I3 | 在页签 1 新建 SQL 页签、改 schema；观察页签 2 | 页签 2 的 queryTabs / schema / 激活项完全不变 |
| S-I4 | 在页签 1 改可见库过滤 | 页签 2 收到 `CONNECTION_CHANGED` 后列表一致，但页签 2 的 `schema`/`queryTabs` 不变；提示语说明"全局偏好" |
| S-I5 | 每个页签的 `panes[paneId]` 记录 | 写入只命中自己的键；服务端日志出现跨 `paneId` 写入即失败 |
| S-I6 | 页签隐藏（`visible=false`） | 4s 轮询停止；无 `workbench` 写请求；恢复可见后有一次 revision 对比请求 |

### 8.3 关闭语义（对应 G2）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-C1 | 三个外层页签，关闭中间那个 | 剩余两个页签布局、激活项、草稿均不变；被关页签记录 `closedAt` 非空 |
| S-C2 | 关闭当前页签后立即重开 | 新页签要么恢复该记录（S1），要么按 S2 认领；**不得**把相邻页签的 queryTabs 显示出来 |
| S-C3 | 关闭时存在未保存草稿 | 有一次 CAS 写；若 CAS 失败，写入丢弃并产生一条诊断，不覆盖服务端 |
| S-C4 | 关闭最后一个页签 | 连接仍 `live`（除非显式断开）；执行记录仍在；重开后布局恢复 |
| S-C5 | 关闭内层查询页签（非末尾） | 激活右邻；右邻不存在则左邻；再否则 `home`；`closedDrafts` 不再隐式复活；"最近关闭"需显式入口（若实现） |
| S-C6 | 删除会话 A | `conversation-workbenches/<hash>.json` 与 `*.v2.bak` / `*.corrupt.bak` 均被物理删除（`existsSync === false`）；执行记录与结果文件被删除；连接列表不变；磁盘上不出现任何归档目录 |
| S-C6b | 删除会话时清理失败（只读目录） | 会话删除本身完成；`storageDegraded=true`；诊断里能定位残留文件；不得把残留重新写回布局 |
| S-C7 | 断开共享连接 | 所有页签该连接 `live=false`；布局保留；页签内提示"登录已断开，需重新登录"；不出现空白 |

### 8.4 状态与恢复（对应 G3）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-R1 | 断开网络后打开页签 | 错误态卡片（含状态码 + 重试 + 复制诊断），不是空态、不是白屏 |
| S-R2 | 故障注入：让 `workspaceSources.get()` 抛错 | 仅该 source 区域显示"此数据源暂不可用"，左侧树与页签栏仍在；其它页签不受影响 |
| S-R3 | 故障注入：让页签渲染抛错 | 面板级 boundary 生效，其它页签可用；诊断含 `paneId`/`conversationId` 且不含 SQL 正文 |
| S-R4 | 宿主重载 | 页签按 `paneId` 恢复；若认领，认领来源可解释（提示"已恢复上一次布局"）；无跨页签串台 |
| S-R5 | 无任何连接 | 空态文案与"添加连接"按钮；不出现任何错误文案 |
| S-R6 | `visible` 为 `undefined`（旧宿主模拟） | 轮询降频到 10s，不销毁工作台，不误判为隐藏 |

### 8.5 迁移（对应 §6）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-M1 | 用 v2 文件启动 | 首次读取成功，生成 `legacy:<conn>` 页签记录；`.v2.bak` 存在；写入后文件为 v3 |
| S-M2 | v3 文件被旧版读 | 旧版不得删除数据（表现为 `.corrupt.bak` + 空布局）；发布说明写明禁止回退 |
| S-M3 | 写盘失败 | `storageDegraded=true`，UI 顶部"布局存储降级"，后续编辑不丢内存态 |
| S-M4 | 迁移后老用户打开 | 原有 queryTabs / schema / 可见库均可见，无重复、无丢失 |

### 8.6 AI 共编（对应 §7）

| 编号 | 场景 | 断言 |
|---|---|---|
| S-A1 | 页签 1 打开 AI Query，页签 2 也打开 | 两个页签各自显示 `baseRevision`；编辑互不影响 |
| S-A2 | 页签 1 执行 | 执行 identity 使用页签草稿快照；回执落到页签 1 的结果网格；页签 2 结果不变 |
| S-A3 | 页签 1 点「发送到 AI 协作」 | 会话文档 revision+1；页签 2 收到新版本标记但不被覆盖 |
| S-A4 | AI 在会话里改写文档，页签 1 有未同步草稿 | 草稿保留，页签 1 显示"AI 有新版本"，不自动覆盖 |

### 8.7 自动化分层

| 层 | 入口 | 覆盖 |
|---|---|---|
| 单测 | `npm run check`（typecheck + test + build） | 状态 reducer（fork/回写/冲突）、`paneId` 键构造、v2→v3 迁移、CAS 写、关闭激活规则 |
| 受控 UI | `npm run test:sql-workspace`（`scripts/sql-workspace-ui-acceptance.mjs`） | S-I3、S-C5、S-A1~A2、S-R2 |
| 真实宿主 | `scripts/*-ui-acceptance.mjs` + 手测 | S-I1~I6、S-C1~C7、S-R1~R6、S-M1~M4（本轮 **NOT_RUN**） |

### 8.8 通过判据

- G1–G4 全部满足，且 S-I3 / S-C1 / S-C2 / S-R3 四条"反例断言"全绿（这四条是现状会失败、修好后必须通过的）。
- 全量回归：4 个数据源 × 深浅色 × 420/768/1200px 无布局回归；无白屏；关闭页签后 5 分钟内不得出现指向已关闭 `paneId` 的写请求。

---

## 9. 实施顺序与风险

| 阶段 | 内容 | 依赖 | 风险 |
|---|---|---|---|
| P0 止血 | B1/B2 boundary、四态拆分、`uiSession` 注入与 kit 对齐、卸载不回写 | 无 | 低；可独立上线 |
| P1 身份 | `paneId` 贯通请求与持久化、内层关闭激活相邻、可见性开关 | V1–V6 结论 | 中；`tab.id` 不稳定时走 S2，需额外认领测试 |
| P2 模型 | v3 存储 + 迁移 + `lastConnectionId` 收敛 + 会话删除清理（布局与执行记录，不留档） | P1 | 中高；删除不可回退，跨版本回退需发布说明配合 |
| P3 共编 | O3 草稿分层与同步入口 | 产品确认 §7.4 | 高；改 AI 语义，需与 AI 工具负责人对齐 |

风险清单：

1. **`tab.id` 不稳定** → S2 认领可能与"独占"冲突；缓解见 §2.3 第 5 条与 S-R4。
2. **宿主不支持同 kind 多实例** → "复制页签"不可用，收敛为内层页签（S3）。
3. **跨版本回退** → v3 被旧版当损坏；必须写发布约束（§6.4）。
4. **O3 改 AI 语义** → 需要产品与 AI 工具侧共同确认；未确认前 `aiDocument` 保持会话级，仅做"不互相覆盖"的最小保护。
5. **与在途修复并行** → P0 与当前 bugfix 可能改同一批文件（`index.tsx`、`database-workspace.tsx`、`workspace-bindings.tsx`、`conversation-workbench-store.ts`），落地前需先对齐改动范围。

## 10. 非目标

- 不引入远程终端式的页签独占锁。
- 不做跨会话共享查询面板。
- 不改执行/写入边界、AI 工具集合、凭证与脱敏策略。
- 不接管宿主的外层页签激活顺序。
- 不为"完整性"新增公共状态框架；L3 状态由现有 Host 存储承载，客户端只做键隔离。
