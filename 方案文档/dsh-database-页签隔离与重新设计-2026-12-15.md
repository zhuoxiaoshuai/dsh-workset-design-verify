# dsh-database 页签重新设计

2026-12-15　对象 dsh-database 0.1.0-alpha.12.18（远端 `main` = 5d2b900）　性质：设计，不含代码改动。

页签是独立实体：`paneId`（宿主 `tab.id`）是页签状态的根键，会话不拥有页签，只在 AI 调用的瞬间被解析成参数。现状把页签做成了"会话的一个视图"——身份用会话 id、布局写进会话文件、切会话换内容、删会话牵连布局。要改的是这层关系，不是补几个特判。

下文区分两层页签：外层是 DSH 右侧栏里的 `database` 面板实例（宿主管理，即页签实体），内层是面板内的查询/对象/AI/经验库页签（插件管理，属于页签内部布局）。`generation` 是连接实时会话代次。第 8 节的断言可直接转测试用例，标 `NOT_RUN` 的项本轮未执行。

硬约束：除 AI 侧数据（AI 文档、执行记录含结果文件、AI 默认连接指针）外，一切按 `conversationId` 绑定的内容全部删掉。布局、当前连接、schema、queryTabs、activeTabId、草稿、可见库过滤只按 `paneId` 存；请求里除 AI 调用外不带 `conversationId`；页签记录不保存 `conversationId`。

## 1. 现状哪里不符合要求

按后果分四类：页签没有身份（D1/D7）、状态挂在会话下（D2/D12）、全局可写状态串台（D3/D4）、关闭与错误语义缺失（D5/D6/D8/D9/D10/D11）。

| # | 事实 | 位置 | 后果 |
|---|---|---|---|
| D1 | 外层页签的 `tab.id`、`tab.signal` 取到即丢，插件内没有页签维度的键 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L59-L61) | 无法按页签隔离 |
| D2 | 布局存 `conversation-workbenches/<hash(conversationId)>.json`，同会话两个页签共用一份可写布局，后写赢 | [conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L48-L51)、[workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L92-L119) | 同会话页签互相覆盖 |
| D3 | `lastActiveId` 全局单值，任一页签切连接都改它并 bump 全局 revision | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L268-L275)、[connection-api.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-api.ts#L185-L188) | 所有页签被动刷新 |
| D4 | `visibleSchemas` 写在保存连接的全局行上 | [connection-service.ts](file:///workspace/dsh-database-8oppt5h2/src/host/connection-service.ts#L276-L293) | 一个页签的过滤影响全部页签 |
| D5 | 关闭页签只是卸载视图，卸载回调还把状态写回；会话删除路径不清会话级数据（`archive()` 零调用点，且语义只是移入归档） | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L120-L130)、[conversation-workbench-store.ts](file:///workspace/dsh-database-8oppt5h2/src/host/conversation-workbench-store.ts#L112-L121)、[register.ts](file:///workspace/dsh-database-8oppt5h2/src/host/register.ts#L61) | 关掉的页签复活；会话数据残留 |
| D6 | 内层页签关闭后激活"最后一个"而不是相邻；连接删除用下标兜底 | [workspace-navigation.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/source/workspace-navigation.ts#L22-L31)、[database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L210-L224) | 关错页签的错觉 |
| D7 | `conversationId` 同时当页签身份、请求分桶键和 AI 归属；`sessions.current` 在 0.2.x 快照不存在（死支），`uiSession` 未注入使第二来源失效 | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L48-L54)、[current-resolver.ts](file:///workspace/dsh-database-8oppt5h2/src/client/current-resolver.ts#L17) | 解耦无从谈起 |
| D8 | `workspaceSources.get()` 对未知 source 直接 throw，面板没有 boundary | [workspace-registry.ts](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/parts/workspace-registry.ts#L22-L26)、[workbench-shell.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/workbench-shell.tsx#L214-L218) | 整块白屏 |
| D9 | 加载、无连接、读取失败共用空态文案和 toast | [database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L109-L130) | 分不清"没数据"和"读失败" |
| D10 | 宿主可见性被硬编码 `visible: true` | [index.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/index.tsx#L61) | 隐藏页签仍 4s 轮询、400ms 写盘 |
| D11 | 关掉的查询页签进 `closedDrafts` 栈，"新建查询"会弹回来 | [workspace-bindings.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/sql/workspace-bindings.tsx#L66-L71) | 关不掉的错觉 |
| D12 | `conversationId` 变化时按 `session` 模式整体换掉 workbench | [database-workspace.tsx](file:///workspace/dsh-database-8oppt5h2/src/client/workspace/shell/database-workspace.tsx#L131-L144)、[refresh.ts](file:///workspace/dsh-database-8oppt5h2/src/client/schema/refresh.ts#L44-L47) | 切会话即换布局 |

验收目标就四条：页签自有状态互不影响（连接定义与实时会话仍全局共享，断开、删除、改参数会影响所有页签，这是有意的）；关掉的页签不再参与读写；任何页签不允许全白；`paneId` 是根键，切/删会话不改变页签状态。

## 2. 状态模型

四层，键不同、寿命不同：

| 层 | 键 | 内容 | 寿命 | 持久化 |
|---|---|---|---|---|
| L1 连接 | `conn:<id>` + `generation` | 定义、能力、实时健康；**全局共享，不属于任何页签** | 跨页签跨会话 | `database-workspace.json` |
| L2 会话（只放 AI） | `conv:<conversationId>` | AI 协作文档、执行记录、AI 默认连接指针；结果文件在 `<cwd>/.dsh/database-results/<executionId>.csv` | 会话创建 → 删除 | `conversations/<hash>.json`、`executions/*`；结果文件属会话工作区，不计入插件自有存储 |
| L3 页签 | `pane:<paneId>` | 激活连接、schema、内层 queryTabs、activeTabId、页签草稿、可见库过滤、视图偏好 | 创建 → 关闭（删记录）→ 重开即新页签 | `panes/<hash(paneId)>.json` |
| L4 瞬态 | 组件实例 | 搜索词、侧栏宽度、展开集合、菜单、busy、对话框 | 挂载 → 卸载 | 不持久化 |

页签状态只认 `paneId`，布局、连接选择、schema、内层页签、草稿、可见库过滤一律以 `paneId` 为键，不允许出现第二套会话键。连接相反：定义与实时会话只有一份，全局共享，页签在记录里只存 `{id, generation}` 这一个引用，不缓存连接内部状态（密码、会话句柄、结果集）。断开、删除、改参数是"影响所有页签"的显式命令，服务端先落盘再广播，页签收到后只调整呈现，不改自己的布局。会话只承载 AI 三块数据：页签在发起 AI Query、执行或打开共编时解析当前会话，调用结束不保留归属，也不把结果写回页签记录。瞬态状态不上浮，也不被别人读取。

页签记录里没有 `conversationId` 字段。需要会话的只有 AI Query、执行记录、AI 文档三处，调用瞬间从 `uiSession.adapter.current.key` 取，经 `sessions.list.byId` 校验；AI 默认连接指针由 AI 侧按会话维护，页签切连接不改写它。解析失败（无会话或会话已删）时浏览与只读查询照常，AI 入口置灰并提示"请先在主视图选择一个对话"。请求口径：除 AI 调用外一律只带 `?paneId=…`；AI/执行类带 `?paneId=…&conversationId=…`，后者只在本次调用有效，不落盘、不回填页签。

`paneId` 取宿主 `TabBodyProps.useTabInfo().tab.id`。它是否在重载、隐藏、重开后保持，本轮未验证（需要 DSH Desktop ≥0.2.2-rc.2），落地前先做：

| 步骤 | 操作 | 记录 |
|---|---|---|
| V1 | 打开页签，打印 `tab.id` 与 `visible` | 是否非空、格式 |
| V2 | 主视图切到另一会话再切回 | `tab.id` 是否不变；页签是否重挂载 |
| V3 | 再开一个页签（若宿主支持同 kind 多实例） | 两个 `tab.id` 是否不同 |
| V4 | 隐藏/折叠侧栏 | `visible` 是 `false` 还是 `undefined` |
| V5 | 宿主重载 | `tab.id` 是否恢复原值 |
| V6 | 关闭后重开 | `tab.id` 复用还是新建 |

全部稳定且唯一就用 `tab.id`（S1）。V5 或 V6 失败时走认领（S2）：挂载先按 `tab.id` 找文件；找不到就在本轮启动的孤立记录里找 `adoptedBy` 为空、`updatedAt` 最新的那条（来源只有进程崩溃或重载后宿主换了 id，关闭的页签不产生记录）；恰好一条直接认领改写键，多条取最新一条、其余在启动收尾删除，一条都没有则新建，认领只单向改写不合并。S2 的代价是可能认领到别的页签布局，靠 S-R4 守。若 V3 显示两个页签同 id（宿主不支持同 kind 多实例），退到 S3：单页签多查询，隐藏"复制页签"。

## 3. 生命周期

| 事件 | 页签（L3） | 会话（L2） | 连接（L1） | 持久化 |
|---|---|---|---|---|
| 新建外层页签 | 惰性建记录；激活连接取本地最近使用 → 否则第一条 live → 否则空态 | 不读不引用 | 不变 | 首次写入才落盘 |
| 切换外层页签 | 不动数据；`visible` 变化开关订阅 | 不变 | 不变 | 无 |
| 切换主视图会话 | 不重挂载、不换布局、不发请求（AI 入口除外） | 仅 AI 调用按新会话解析 | 不变 | 无 |
| 切换内层页签 | 改 `activeTabId` | 不变 | 不变 | 本页签 CAS 写 |
| 复制页签 | 新 `paneId` 深拷贝布局，不共享引用 | 不变 | 只增引用 | 新建记录，源记录不变 |
| 关闭当前页签（非末尾） | 取消挂起写、丢弃未落盘改动 → 删记录 → 停订阅 | 不变 | 不断开 | 删 `panes/<hash>.json` |
| 关闭最后一个页签 | 同上，面板消失 | 不变 | 不断开 | 同上 |
| 关闭后重开 | 新页签、空布局，上次内容不出现 | 不变 | 不变 | 新建记录 |
| 关闭内层查询页签 | 移出 `queryTabs`，激活右邻→左邻→`fallback` | 不变 | 不变 | 本页签 CAS 写 |
| 会话删除 | 不清理、不改写，页签继续可用 | 删 AI 文档、执行记录、结果文件、默认连接指针 | 不变 | `purgeConversation`，不碰 `panes/*` |
| 连接断开 | 所有页签该连接 `live=false`，显示失效提示 + 重连入口；布局、schema、queryTabs、草稿不变；在途执行转 `unknown` 不重试 | 不变 | 实时会话销毁 | 广播 `CONNECTION_CHANGED`，页签只改呈现 |
| 修改连接参数（含改密码） | 同上：旧 `generation` 作废，页签重置执行身份、清在途结果，布局与草稿保留 | 不变 | 新 `generation` | 广播 `CONNECTION_CHANGED` |
| 删除连接（`remove`） | 引用该连接的页签显示"连接已删除"+ 选择其它连接入口，记录保留，不自动换连接、不删布局 | 不变 | 实时会话销毁，定义移除 | 广播，页签不写布局 |
| 宿主重载 | 按 `paneId` 恢复；命中不了走 S2 认领；都失败则新建空页签。已关闭页签不参与恢复 | 不参与 | 进程内连接丢失 → `live=false` | 读 `panes/*`；启动收尾删本轮未认领的孤立记录 |

几条硬规则：

**关闭 ≠ 删除，删会话也 ≠ 关页签。** 关闭页签不删会话、不断连接、不删执行记录；删除会话不关页签、不改布局、不改激活连接。两处确认文案分别写清影响面。

**关闭即删除，没有事后回写。** 现状的无条件 unmount flush 是 D5 的来源。关闭时取消挂起的 debounce、丢弃未落盘改动，再删记录；晚到的写请求按"记录不存在"拒绝，不得重建文件，否则等于复活已关页签。需要长期留下的 SQL 走知识库或模板显式保存，不靠页签记录兜底。

**会话删除只清 AI 侧数据。** `api-session/removed` 现在只做 `releaseOwner`（终止连接尝试 + 取消执行），要补 `purgeConversation`：删 AI 文档、执行记录、默认连接指针，并移除该会话的 `conversations/<hash>.json`；会话工作区的结果文件 `<cwd>/.dsh/database-results/<executionId>.csv` 一并删，删不掉只记告警、不进 `storageDegraded`；不碰 `panes/*`。插件自有存储清理失败才进 `storageDegraded` 并留可定位诊断，不阻止删除完成。删除不可回退，入口要写明"AI 文档与执行记录将删除，页签布局不受影响"。

**连接不随会话销毁。** 只有"断开共享连接"和"删除连接"能改变连接；否则"关掉页签会话还在"会被反复当 bug 报。

**连接共享是有意的，页签只隔离自有状态。** 连接定义与实时会话全局一份，`disconnect`、`remove`、改参数会影响所有页签，这是设计意图，不是缺陷。页签不能假设连接独占：不缓存连接句柄与结果集，不假设自己的 `generation` 一直有效；收到 `CONNECTION_CHANGED` 只调整显示与可执行状态，不改布局。反过来，页签自己的布局、schema 选择、可见库过滤、草稿也不会推给别的页签。

**页签自持。** 除 AI 调用外，请求不带 `conversationId`；页签记录不出现该字段。切会话时页签可以不发任何请求。

## 4. 行为

内层页签关闭后激活右邻，没有右邻取左邻，都没有回 `fallback`（home）。外层页签关掉后谁激活由宿主决定，插件不接管——插件只保证"宿主切到哪个页签，读的就是那个页签自己的状态"，这一条不改宿主也能消除"关 A 导致 B 变样"。关闭的页签记录直接删除，重开是空页签；要留下的 SQL 用知识库或模板显式保存。

同时打开的多个页签（包括同一会话下的）布局、内层页签、激活连接、schema、可见库过滤全部独立；共享的只有连接定义与实时状态，这是有意的（见 §2、§3 硬规则）。同一会话的两个页签都用 AI Query 时读写同一份 AI 文档与执行记录（见 §7），但不影响布局。任何页签的定时器或卸载回调都不得写另一个 `paneId`。

不同连接的页签，连接树选中项、schema、查询页签互不影响。可见库过滤也是页签私有的：同一个连接在两个页签里可以勾选不同的库，切换页签不互相改写，也不再像现在那样落到全局连接行上。

一个页签断开连接或改密码后，其它页签按现有实现呈现：收到 `CONNECTION_CHANGED` 后该连接 `live=false`，面板顶部显示"连接已断开 / 登录失效"提示和"重新连接"按钮（复用连接列表的 connect），在途执行转 `unknown` 且不自动重试；左侧树保留已加载节点与选中项，queryTabs、草稿、当前 schema、可见库过滤都不动。重连成功后回到可执行状态，不刷新布局、不重置内层页签。不新造跨页签通知机制，继续用现有广播 + 单连接状态。

切会话时页签不重挂载、不重置布局、不重拉连接列表；用到 AI 时按当前会话解析，草稿保留（草稿不绑会话，也不标"来自哪个会话"），执行仍走草稿快照；页签与会话文档的版本关系由会话侧的 `paneSeen` 水位与写前 CAS 记（§7），用户看到的是按页签的"AI 已修改〈页签名〉，当前第 N 版"与冲突恢复入口。主视图没有会话时浏览与只读查询照常，AI 入口置灰。

隐藏页签按宿主可见性处理：

| `visible` | 轮询 | 写盘 | 在途请求 |
|---|---|---|---|
| `false` | 停 | 暂停 debounce，脏态留内存 | 取消只读请求 |
| `true`（刚从隐藏变可见） | 先做一次 revision 对比，再恢复 4s | 恢复 | — |
| `undefined`（旧宿主） | 降频到 10s | 允许 | 不停资源 |

`undefined` 不等于不可见，不能据此销毁工作台。

## 5. 空白与错误

| 态 | 触发 | 呈现 | 动作 |
|---|---|---|---|
| 加载 | 页签记录或连接列表未回 | 骨架屏（左树 3 行 + 主区 40px 占位），保留页签外壳 | 8s 后加"仍在读取…" |
| 空 | 加载成功且无连接 | "选择或添加数据库连接" + 按钮 | 添加连接 |
| 错误 | 网络/401/403/500 | 结论 + 状态码 + `requestId` + 重试 + 复制诊断 | 只对读重试，写不自动重试 |
| 内容 | 正常 | 工作台 | — |

空态不能含错误文案，错误态不能表现为空列表——现状把失败折进 toast 和空态（D9）。

boundary 三层：面板级（整个页签 body，失败显示"此页签渲染失败"+ `paneId` 诊断 + 重新载入，其它页签不受影响）；工作区级（`WorkbenchShell` 的 source 渲染区，失败显示"此数据源暂不可用"+ 连接名与 dialect + 切换连接，保留左侧树）；行级（单条连接或单个节点，行内标记与重试）。工作区级是必须的：`workspaceSources.get()` 对未知 source 直接 throw，而连接列表全局共享，一条坏数据能拖垮整个页签（D8）。诊断脱敏：不含 SQL 正文与密码，`paneId` 截断 64 字符，不写 `conversationId`（解耦后它属于执行侧诊断）。

## 6. 持久化

```
<dsh home>/database/
  panes/<sha256(paneId)[0..32]>.json     页签布局（L3）
  conversations/<sha256(convId)[0..32]>.json  只放 AI 文档 + AI 默认连接（L2）
  executions/*                            执行记录（L2）
  <cwd>/.dsh/database-results/<executionId>.csv  结果文件（会话工作区；结果文件属会话工作区，不计入插件自有存储）
  database-workspace.json                 连接定义（L1）
```

页签文件：

```jsonc
{
  "version": 1,
  "paneId": "tab-…",
  "connectionId": "conn-…",
  "schema": "app",
  "view": "query",
  "queryTabs": [{ "id": "sql:…", "name": "SQL-1", "sql": "select 1" }],
  "activeTabId": "sql:…",
  "visibleSchemas": ["app", "report"],
  "draft": {
    "text": "…", "revision": 7, "baseRevision": 3,
    "connectionGeneration": "g-…"
  },
  "updatedAt": "2026-12-15T10:00:00.000Z"
}
```

`adoptedBy` 只在 S2 认领时写入。没有 `closedAt`、`lastSeenAt` 之类的留存字段：关闭即删文件，崩溃后才可能留下没有归属的孤立记录。

文件名用 `sha256(paneId)` 前 32 位，`paneId` 原文写在文件里（可能含路径字符，不能直接当文件名）。文件里除 `paneId` 外不出现任何会话 id 字段，schema 校验要拒绝 `conversationId`、`sessionId` 之类的键。写用同目录 tmp + rename，同 `paneId` 串行；失败置 `storageDegraded` 并保留内存态。读损坏时改名 `.corrupt.<ts>` 留证并降级为空页签，不阻止打开。上限：单页签 `queryTabs` ≤ 8、单条 SQL ≤ 现有 `SQL_FIELD_MAX_LENGTH`、磁盘页签文件 ≤ 64（正常只等于当前打开的页签数，超限拒绝新建并提示先关页签，不淘汰在用记录）。不做目录索引，枚举即可；启动时枚举一次，收尾删除本轮未被认领的孤立记录。

恢复时机：页签挂载时并行读页签记录和连接列表；记录命中就应用布局，连接列表回来后校正（连接缺失显示空态并提示，不静默换连接）；记录未命中则新建空页签（激活连接取本地最近使用的，没有就用第一条 live）。AI 数据不参与挂载恢复，只在打开 AI Query 或执行记录时按当前会话拉。恢复期间显示骨架屏，不显示空态。宿主重载后 `tab.id` 稳定就直接恢复，不稳定走 S2，认领失败则新建并在页签头提示"未恢复上次布局"。已关闭页签没有记录，重载不会出现。

会话删除的清理范围：

| 对象 | 处理 |
|---|---|
| 会话文件 `conversations/<hash>.json`（只含 AI 文档与默认连接指针） | 整个删除，不留档 |
| 执行记录 | 物理删除，在途先 cancel |
| 结果文件 `<cwd>/.dsh/database-results/<executionId>.csv` | 物理删除；删不掉只记告警，不动 `storageDegraded`（结果文件属会话工作区，不计入插件自有存储） |
| `panes/*` | **不处理**，页签继续可用，AI 入口提示选择对话 |
| 连接定义与实时会话 | 不处理（见 R4） |

旧数据是 `conversation-workbenches/<hash(conversationId)>.json`（v1/v2），`workbenches[connectionId]` 混装了布局与 AI 文档。拆分：`schema`/`view`/`queryTabs`/`activeTabId` 进页签记录；`aiDocument`/`sharedQuery`/`aiCollab` 进 `conversations/<hash>.json`；`templates`/`history` 丢弃（已由知识库和执行记录承担）；`visibleSchemas` 进页签记录（旧值是全局的，导入到被认领的遗留页签，新页签默认全选）。

转换推荐 M1：首次启动扫描旧目录，每个会话只取最近更新的一条 `workbenches[connectionId]` 转成"遗留页签"记录，`paneId = "legacy-" + sha256(conversationId + connectionId)[0..16]`，`adoptedBy = null`；同一会话其余的 `connectionId` 布局丢弃，并在迁移报告里列出被丢弃的连接名。会话侧只写 AI 三块（AI 文档、默认连接指针，执行记录已在 `executions/*`）。**导入成功后立即删除旧目录，不留任何会话键**；导入失败则保留旧目录、置 `storageDegraded` 并提示重试，不允许半迁移。遗留记录只在本进程"导入→首次页签挂载"的窗口内存在：被 S2 认领就写回 `adoptedBy` 并转正；启动收尾时仍未认领的一律删除，不跨进程保留。

备选 M2（丢弃布局）：只迁 AI 文档与执行记录，首次打开旧页签给一次性提示"旧布局不再迁移"，旧目录同样在导入成功后立即删除。适合旧版用量很小、且不接受"认领可能对上别的会话"的情况。建议 M1：老用户价值最高的是 queryTabs 和 schema，丢掉是明显回退，代价只是多一个"遗留页签"概念。

兼容风险：新旧版本同时存在时各写各的（旧版写 `conversation-workbenches/`，新版写 `panes/`），互不覆盖但旧版看不到新布局；因此新版上线要和"禁止回退安装旧版"写进同一条发布说明。旧目录在导入成功时即删，不回退就没有第二份数据。`tab.id` 变化且认领失败会产生孤立记录，由启动收尾删除，不自动合并。

## 7. AI 共编与页签独占

冲突有两层：AI 工具只有一份文档（按 `conversationId + connectionId` 存取），而每个页签要有自己的编辑内容；解耦后同一页签还可能在先后服务不同会话。

| 选项 | 做法 | 代价 | 判定 |
|---|---|---|---|
| O1 全共享 | 所有页签读写同一份会话文档 | 页签互抢、revision 409、控制权互覆盖 | 不满足"互不影响" |
| O2 全独占 | 每页签一份文档，AI 只认页签 | 宿主没有"当前页签"语义，AI 工具契约要改 | 成本过高 |
| O3 分层（推荐） | 会话级 AI 协作文档 + 页签级私有草稿 | 需要一次显式同步与提示 | 采用 |

O3 规则：会话文档仍是 `aiDocument`，是 AI 工具唯一读写对象，归 L2；页签草稿在 `panes/<hash>.json` 的 `draft`，只带三个锚 `revision`、`baseRevision`、`connectionGeneration`，不存 `conversationId`；页签打开或切连接时本地无草稿就从当前会话文档 fork，有草稿则沿用不覆盖；执行用草稿快照，`identity` 带 `(connectionId, generation, revision, sql 摘要)`，回执落当前会话的执行记录，执行边界本身不改；回写会话文档只发生在用户点「发送到 AI 协作」或控制权为 user 且执行成功，回写时 `baseRevision` 落后就走冲突分支（提示、保留草稿、不覆盖）；AI 写入遇到 dirty 草稿不覆盖，只在页签上打"AI 有新版本"；切换会话后草稿保留、不绑会话，不再用内存里的"最近同步会话"给提示（2026-12-16 口径变更：原"草稿来自会话 A"靠内存提示会串会话，且与草稿快照执行冲突，改为会话文档侧页签水位 + 写前 CAS，见下段），允许继续执行（记录落当前会话）但不自动回写；页签标题用 `•` 表示草稿落后，AI 面板显示"会话文档 r7 / 本页签基于 r3"。

**页签水位与写前 CAS（2026-12-16 起，替代"草稿来自会话 A"）**

- **三要素**：会话文档 `conversations/<hash>.json` 加 `paneSeen`，键是 `paneId`，值是 `{ seenRevision, lastWriteRevision }`——`seenRevision` 是该页签读到过的版本，`lastWriteRevision` 是它（或代它写文档的 AI）最后一次写入的版本，`0` 表示还没写过。页签记录里的 `PaneDraft` 不新增字段，仍只有正文、`revision`、`baseRevision`、`connectionGeneration`。
- **写前 CAS**：页签读文档时只登记 `seenRevision`（不动 `lastWriteRevision`）；写文档前要求 `seenRevision` 等于当前 `revision`，不等就抛 `DOCUMENT_SEEN_CONFLICT`，绝不静默覆盖用户或 AI 的写入；写成功后 `seenRevision` 与 `lastWriteRevision` 一起推进到新版本。
- **AI 写登记到所有页签**：AI 直接写会话文档时，把该会话里所有接触过文档的页签的 `lastWriteRevision` 推进到新版本、`seenRevision` 保持不动，于是"AI 越过了谁"可判定。
- **`aiModified` 触发条件**：页签草稿落后（`draftBehind`）且该会话所有登记页签的 `lastWriteRevision` 最大值仍等于当前 `revision` 时，快照给 `aiModified: { revision }`；一旦有页签或别的会话把文档写到更高版本，这个提示自动消失。
- **用户看到什么**：页签标题的 `•`（草稿落后）；AI 面板"会话文档 r7 / 本页签基于 r3"；AI 覆盖后页签顶部横幅"AI 已修改〈页签名〉，当前第 N 版。"并可跳到 AI 页签；写冲突 `DOCUMENT_SEEN_CONFLICT` 是**用户可见失败**——失败卡片文案"会话文档已被更新到第 N 版，本页签基于第 M 版"，两个恢复动作：**重新载入到最新版**（重读文档、水位推进、草稿保留并标未同步）与**保留本地草稿**（不动会话文档，草稿继续按落后态显示 `•`）。

待确认两点：页签草稿未同步时是否允许执行（当前设计允许，走草稿快照；不允许则执行前强制同步，会打断"试一下"）；AI 回答引用的是会话文档，可能与页签里正在改的 SQL 不同，文案要说明"AI 看到的是已同步版本"。

## 8. 验收

前置：DSH Desktop ≥0.2.2-rc.2（`sessions.list` 只有 `byId`，`uiSession` 必须注入）；至少 2 个连接（含 1 个非 SQL 源）、2 个会话。单测、受控 UI、真实宿主分开报告，未跑标 `NOT_RUN`。

身份与解耦：

| 编号 | 场景 | 断言 |
|---|---|---|
| S-I1 | 打开页签并记录 `tab.id` | 布局请求带 `paneId` 且等于 `tab.id`，`[data-pane]` 一致；该请求与页签文件里都不含 `conversationId` |
| S-I2 | 两个页签各选不同连接 | 两者 `paneId` 不同，`activeConnectionId` 不互相改写 |
| S-I3 | 页签 1 新建查询、改 schema | 页签 2 的 queryTabs / schema / 激活项不变 |
| S-I4 | 页签 1 改可见库过滤 | 页签 2 的可见库列表、schema、queryTabs 全不变，且没有全局广播；页签 1 重开后过滤仍是自己那份 |
| S-I5 | 检查 `panes/*` 写入 | 只命中自己的文件；服务端日志出现跨 `paneId` 写入即失败 |
| S-I6 | 页签隐藏 | 4s 轮询停止，无布局写请求，恢复可见后有一次 revision 对比 |
| S-I7 | 主视图 A→B→A | 页签不重挂载；树、schema、queryTabs、激活连接、激活内层页签全不变；除 AI Query 外无带 `conversationId` 的请求；无布局读写 |
| S-I8 | 两个页签指向同一会话并用 AI Query | 布局互不影响；AI 文档与执行记录按会话共享；草稿独立，`baseRevision` 可不同 |
| S-I9 | 无选中会话时打开页签 | 浏览与只读查询可用，AI 入口置灰并提示，不出现空白 |
| S-I10 | 静态检查落盘数据 | 页签文件字段白名单里没有 `conversationId`/`sessionId`；`conversations/<hash>.json` 只含 AI 文档与默认连接指针；`executions/*` 只含执行数据 |

关闭与删除：

| 编号 | 场景 | 断言 |
|---|---|---|
| S-C1 | 三个页签关中间那个 | 其余两个布局、激活项、草稿不变；被关页签的 `panes/*` 文件不存在 |
| S-C2 | 关闭后立即重开 | 新建空页签，旧布局、草稿、内层页签都不出现；不得认领到已关闭页签的数据，也不得显示相邻页签的 queryTabs |
| S-C3 | 关闭时有未落盘改动 | 挂起的 debounce 被取消，改动不落盘；关闭后没有针对该 `paneId` 的写请求，晚到的写被拒且不重建文件 |
| S-C4 | 关闭最后一个页签 | 连接仍 `live`（除非显式断开）；执行记录仍在；重开为空页签，不恢复布局 |
| S-C5 | 内层查询页签关闭（非末尾） | 激活右邻→左邻→home；`closedDrafts` 不再隐式复活；"最近关闭"需显式入口 |
| S-C6 | 删除会话 A | `panes/*` 文件与页签内容不变（哈希一致），页签继续可用；该会话的 `conversations/<hash>.json`、执行记录与结果文件被删；磁盘上不再有该会话 id 的残留键；连接列表不变；无归档目录 |
| S-C6b | 删除会话时清理失败 | 前提改了：清理失败 = 插件自有存储写入失败（`conversations/*`、`executions/*`、`panes/*`），此时删除本身完成、`storageDegraded=true`、诊断能定位残留、残留不回写 AI 文档；会话工作区的 CSV 残留不进 `storageDegraded`，只走告警（`conversationId`、`executionId`、`path`、`reason`） |
| S-C7 | 断开共享连接 | 所有页签该连接 `live=false`，布局保留，提示"登录已断开"，不出现空白 |
| S-C8 | 删除会话后重开页签 | 布局正常恢复，AI Query 提示"请选择对话"，不空白、不回退默认布局 |
| S-C9 | 关闭页签后立刻杀进程再重载 | 该页签不出现，`panes/` 无对应文件；启动收尾不重建它，晚到的写被拒 |
| S-C10 | 页签 A 断开共享连接，页签 B 同时打开同一连接 | 页签 B 立即显示连接失效提示 + 重连入口；B 的布局、schema、queryTabs、草稿、可见库过滤一字不变；B 不自动换连接，也不触发布局写；重连后 B 恢复可执行 |

状态与恢复：

| 编号 | 场景 | 断言 |
|---|---|---|
| S-R1 | 断网打开页签 | 错误卡片（状态码 + 重试 + 复制诊断），不是空态不是白屏 |
| S-R2 | 让 `workspaceSources.get()` 抛错 | 仅该 source 区域显示"暂不可用"，左树与页签栏仍在，其它页签不受影响 |
| S-R3 | 让页签渲染抛错 | 面板级 boundary 生效，诊断含 `paneId` 不含 SQL 正文 |
| S-R4 | 宿主重载 | 按 `paneId` 恢复且不依赖会话；认领来源可解释；无跨页签串台、无会话参与的请求 |
| S-R5 | 无任何连接 | 空态 + 添加按钮，无错误文案 |
| S-R6 | `visible` 为 `undefined` | 轮询降频 10s，不销毁工作台，不判为隐藏 |
| S-R7 | 重载后先删会话再开页签 | 布局完整恢复，仅 AI 入口受影响 |

迁移：

| 编号 | 场景 | 断言 |
|---|---|---|
| S-M1 | 旧 v2 文件启动（M1） | 生成 `legacy-*` 页签记录（每会话一条）与只含 AI 数据的会话文件；`aiDocument`/`sharedQuery` 只在会话文件，布局只在页签记录；导入成功后旧目录被删除，磁盘上不再有按会话键的布局 |
| S-M2 | 旧会话有多个连接布局 | 只转最近更新一条，其余丢弃并在迁移报告列出连接名 |
| S-M3 | 新页签首次打开且有遗留记录 | 在同一启动窗口内被 S2 认领，写回 `adoptedBy` 并提示"已恢复上次布局"，无跨会话串台 |
| S-M4 | 导入完成收尾 | 旧目录已删；本轮未认领的 `legacy-*` 记录在启动收尾删除，磁盘不留 legacy 文件；不存在按时间的保留窗口 |
| S-M5 | 写盘失败 | `storageDegraded=true`，顶部提示降级，内存态不丢 |
| S-M6 | 回退安装旧版 | 发布说明含禁止回退；回退后新版 `panes/*` 不被读取（空布局，不删文件） |

AI 共编：

| 编号 | 场景 | 断言 |
|---|---|---|
| S-A1 | 两个页签都开 AI Query | 各自显示 `baseRevision`，编辑互不影响 |
| S-A2 | 页签 1 执行 | 用草稿快照；回执落页签 1 结果网格与当前会话执行记录；页签 2 结果不变 |
| S-A3 | 页签 1 点「发送到 AI 协作」 | 会话文档 revision+1，页签 2 收到新版本标记但不被覆盖 |
| S-A4 | AI 改写文档而页签 1 有未同步草稿 | 草稿保留，显示"AI 有新版本"，不自动覆盖 |
| S-A5 | 页签在会话 A 有草稿，切到 B 后执行 | 草稿保留且不绑会话（`PaneDraft` 不存 `conversationId`）；执行走草稿快照，记录落 B，不回写 B 的文档，布局不变；页签在会话文档上的水位按 `paneSeen{seenRevision,lastWriteRevision}` 记（§7），写前 CAS 落后即抛 `DOCUMENT_SEEN_CONFLICT` |

自动化分层：单测走 `npm run check`，覆盖页签 store（读写/关闭即删/上限/字段白名单拒 `conversationId`）、`paneId` 键构造、会话清理只删 AI 侧数据、旧数据拆分与导入后删目录、启动收尾删未认领记录、关闭激活规则；受控 UI 走 `npm run test:sql-workspace`，覆盖 S-I3、S-I4、S-I7、S-C5、S-C6、S-C9、S-A1~A2、S-R2；真实宿主走 `scripts/*-ui-acceptance.mjs` 加手测，覆盖 S-I1~I10、S-C1~C10、S-R1~R7、S-M1~M6（本轮 `NOT_RUN`）。

通过判据：S-I7、S-C6、S-R4/S-R7、S-I3 四条反例断言必须从"现状失败"变为通过；4 个数据源 × 深浅色 × 420/768/1200px 无布局回归；无白屏；关闭页签后 5 分钟内不出现指向已关闭 `paneId` 的写请求。

## 9. 落地顺序与风险

| 阶段 | 内容 | 依赖 | 风险 |
|---|---|---|---|
| P0 止血 | boundary、四态拆分、`uiSession` 注入、卸载不回写 | 无 | 低，可独立上线 |
| P1 身份 | `paneId` 贯通请求与持久化、内层关闭激活相邻、可见性开关、切会话不换布局 | V1–V6 | 中，`tab.id` 不稳定时走 S2 |
| P2 模型 | 页签独立存储、会话文件只留 AI 三块、旧数据一次性导入后删旧目录、会话删除只清 AI 侧 | P1 | 中高，导入即删旧目录，必须先用真实数据演练失败回滚 |
| P3 共编 | O3 草稿分层 + 页签水位与写冲突恢复 | 产品确认 §7 | 高，改 AI 语义 |

风险：`tab.id` 不稳定时 S2 认领可能对上别的布局（靠 S-R4 守）；宿主不支持同 kind 多实例时"复制页签"不可用（S3）；迁移可能把会话布局炸成多个页签（已用"每会话只转一条"约束，仍需 S-M2 演练）；迁移是"导入成功即删旧目录"，中断路径（导入失败保留旧目录 + 降级提示）必须在演练里走一遍；孤立页签文件不再靠时间清理：正常只等于打开的页签数，64 上限兜异常堆积（超限拒绝新建）；迁移窗口只有一次启动，升级后没打开页签就永久丢失旧布局（等同 M2），要写进发布说明；O3 未获产品确认前 `aiDocument` 保持会话级，只做"不互相覆盖"的最小保护；P0/P1 与在途 bugfix 会改同一批文件（`index.tsx`、`database-workspace.tsx`、`workspace-bindings.tsx`、`conversation-workbench-store.ts`），落地前先对齐范围。

## 10. 不做的事

不做远程终端式页签独占锁；不做跨页签共享查询面板；不改执行/写入边界、AI 工具集合、凭证与脱敏策略；不接管宿主的外层页签激活顺序；不为"完整性"新增公共状态框架（L3 由独立页签 store 承载，客户端只做键隔离）；不保留会话数据归档，也不给页签布局做版本归档。
