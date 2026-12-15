# dsh-code-search 后端功能 bug 评审（2026-12-16）

评审人：架构治理师 A｜仓：`/workspace/dsh-code-search-veoadoq0`（host-only，package.json 0.7.14）｜方式：只读
计划：`/workspace/dsh-workset-design-verify-n24yvf5v/评审/后端功能评审-计划-2026-12-16.md`

## 0. 结论

7 条缺陷：严重 2、一般 2、轻微 3，无阻塞项。
正常节点下「定位 → 仓库卡 → 分支卡 → 检索 → 打开」能走通，证据过滤、分页、会话分桶、预算分层都符合 AGENTS 硬约束。问题集中在两处：**配置变更后本地状态不失效**（CS-01），**节点回包异常时的对外说法与状态词错**（CS-03、CS-04）。

测试：`npm test` 219 例，216 通过，3 例失败（`test/cancellation.test.mjs`、`test/core.test.mjs`、`test/server-config.test.mjs`），失败原因是仓内没有 `node_modules`，`src/index.ts` 引 `@deepseek-ai/dsh-tools` 报 `ERR_MODULE_NOT_FOUND`，属环境不可用，不是代码结论。
另有 5 个临时脚本（`/tmp/cs-probe-a…e.mjs`，未入库）复现了 CS-01、CS-02、CS-03、CS-04、CS-05、CS-06。

| 编号 | 一句话 | 严重度 | 类别 | 证据 |
|---|---|---|---|---|
| CS-01 | 换节点后缓存与 ticket 不失效，检索用旧 repoId | 严重 | 1 主流程 / 2 结果 | 已复现 |
| CS-02 | `/open` 缺 commit 时跳过校验 | 一般 | 2 结果 | 已复现 |
| CS-03 | `/repos` 回包异常被说成「没有仓库」 | 严重 | 4 提示 | 已复现 |
| CS-04 | 别名写拒绝的归因指向权限与重试 | 一般 | 4 提示 | 已复现 |
| CS-05 | 分支卡页码越界返回空候选 | 轻微 | 2 结果 | 已复现 |
| CS-06 | 空白 cursor 被当成没传 | 轻微 | 1 主流程 | 已复现 |
| CS-07 | 坏命中仍给代码网关退路 | 轻微 | 4 提示 | 静态确认 |

## 1. 缺陷

### CS-01 换节点后 catalog 缓存与已确认目标都不失效，检索打到新节点时用旧 repoId

- 位置：`src/index.ts:238-252`（`code_server` 换/清地址只改 `node` 与 `source`，不碰 `catalog`、`resolver.tickets`、`codeTool.sessions`）；`src/code-tool.ts:205-229`（无仓库时复用 ticket）；`src/catalog-cache.ts:7-8`（TTL 60s）；`src/limits.ts:9`（ticket 2h）。
- 现象：节点换代后，仓库卡片仍来自旧节点（60 秒缓存），已确认的 ticket（2 小时）继续被复用，`/search` 用旧节点 `repoId/gitUrl` 发往新节点。
- 复现（已跑 `/tmp/cs-probe-a.mjs`、`/tmp/cs-probe-d.mjs`）：
  1. 桩节点 A 完成 `code({repo:'pay-center'})` → 仓库卡 → 分支卡 → `ready`（`repoId=a…`）。
  2. 不重启，把 `callNode` 切到节点 B（等价 `code_server` 换成功），B 的 `/repos` 返回 `repoId=b…`。
  3. `code({})` → 仍返回 A 的仓库卡，且这次**没有发出 `/repos`**（命中 60 秒缓存）。
  4. `code({repo:'pay-center'})` 重新定位 → 还是 A 的卡片，仍无节点请求。
  5. `code({query:'needle'})` → `/search` 发往 B，body 里 `repoId=a…`、`gitUrl=https://git.old/...`。
- 实际：`{"status":"error","why":"节点不认这个仓库，仓库不在节点配置里或地址不合法","next":"让用户确认仓库名后重新传 repo…"}`。重新定位也被同一份缓存挡住，60 秒内无出口；60 秒后不重新定位的 `code({query})` 仍会在 2 小时 ticket 有效期内继续报同一个错。
- 期望：换/清地址时清 `CatalogCache` 与本会话 ticket（或缓存键带上 endpoint），旧目标失效时回 `expired`/`need_repo` 并写明「节点已变更，需要重新定位」；不要把它说成仓库名的问题。
- 影响：换节点、清节点之后的全部定位与检索；`code_server` 的文案承诺「之后定位、检索和打开都走新地址」在这段时间内不成立。
- 严重程度：严重。证据等级：已复现。

### CS-02 `/open` 未回显 commit 时跳过 commit 校验，内容被贴上请求的 commit

- 位置：`src/open-flow.ts:178-188`（`typeof data.commit === 'string' && data.commit && …` 才比较，缺字段即放行）。
- 现象：节点回内容但不回 `commit` 时，直接以 `entry.commit` 作为「固定版本证据」返回 `ok`。
- 复现（已跑 `/tmp/cs-probe-c.mjs`）：`/open` 回 `{content:'// 内容其实来自别的提交', startLine, endLine}`（不带 commit）→ `code({ref})`。
- 实际：`{"status":"ok","commit":"bbbb…","startLine":1,"endLine":100,"content":"// 内容其实来自别的提交"}`。
- 期望：AGENTS §3 写的是「内容非空」和「`commit` 与请求一致」两条都必须校验，任一不符回 `unknown`。老节点的兼容口子只写了「不回显行号窗口」，没写不回显 commit。
- 影响：用户据此读到的上下文可能不是该 commit 的代码，却带着固定版本标签进入回复。
- 严重程度：一般（现有夹具的 `/open` 默认回包本身就不带 `commit`，见 `test/code-tool.test.mjs:30`、`:279`，收紧会动一批用例，所以要先确认是不是有意放宽；若确为兼容，需在 AGENTS §3 与测试里把「不回显 commit」写成第二条例外）。证据等级：已复现。

### CS-03 `/repos` 回包结构不可解析被折成空列表，对外说「节点没有配置任何仓库」

- 位置：`src/catalog.ts:80-85`（`readRepoEntries(...) ?? []`）；`src/phrases.ts:96-103`（`notFound` 判定与文案）；对照 `src/protocol.ts:44-45`（解析层把「没有 repositories 数组」与「空数组」分开返回 `undefined` / `[]`）。
- 现象：`/repos` 返回 `{}`、`{items:[]}` 或被代理改写过的结构时，解析层的 `undefined`（结构缺失）在 `Catalog.list` 被抹平成 `[]`，上层按「仓库列表为空」出 `not_found`，并明确要求不要重试。
- 复现（已跑 `/tmp/cs-probe-b.mjs` 第 4 段）：Resolver 的 `/repos` 桩返回 `{items: []}`，`code({})`。
- 实际：`{"status":"not_found","message":"节点没有配置任何仓库。请确认节点 GIT_CONFIG_FILE 中的仓库列表。","next":"…不要重试，也不要自己猜仓库。"}`
- 期望：结构缺失与空列表分开：前者回 `error`/`unknown`，说明「节点回包不是预期结构」（`INVALID_RESPONSE` 系）、可以重试或核对地址/版本；只有真的 `repositories: []` 才回 `not_found`。
- 影响：定位入口在回包异常时给出错误归因，还把模型引向「不要重试」的死路；管理员会被指去查 `GIT_CONFIG_FILE` 而不是查代理/版本。`test/contracts.test.mjs:110-115` 已经在协议层钉住「absent ≠ empty」，折叠发生在 `Catalog` 这一层。
- 严重程度：严重（状态词与归因都错，主流程停摆且被明确要求不要重试）。证据等级：已复现。

### CS-04 别名文件有坏条目时写操作被拒，提示却归因到「读不出来 / 权限」

- 位置：`src/alias.ts:165-176`（`skipped > 0` → `unreadable()`）；文案源头 `src/diagnostics.ts:27`（`LOCAL_CONFIG`：`本机的配置或别名文件读不出来或写不进去` + `重试一次；…检查本机 code-search 目录权限`）。
- 现象：`aliases.json` 里有一条无法识别的条目时，保存/删除别名都被拒，但对外说的是「读不出来或写不进去」，并建议「重试一次」「检查目录权限」——重试永远不会成功，权限也不是原因。
- 复现（已跑 `/tmp/cs-probe-e.mjs`）：临时 home 写两条别名，其中一条 `repoId: 'not-hex'`；`code_alias({name:'支付中心'})` 正常 `found:true`；`code_alias({name:'新别名', repoId, gitUrl})` →
- 实际：`{"status":"error","why":"本机的配置或别名文件读不出来或写不进去","next":"重试一次；仍失败就告知用户检查本机 code-search 目录权限。"}`
- 期望：单独原因（如 `ALIAS_ENTRIES_SKIPPED`），文案写「文件里有 1 条无法识别的条目，写操作已拒绝；修好 `aliases.json` 后再改」，不要提重试和权限。
- 影响：AI/用户会按错误方向排查文件权限；写别名的流程直接卡住且得不到可执行动作。
- 严重程度：一般。证据等级：已复现。

### CS-05 分支卡片页码越界时返回空候选卡

- 位置：`src/branch-page.ts:81-88`（`localPage` 直接 `pool.slice(start, start+pageSize)`，`pageBranches` 不夹页码）；`src/phrases.ts:105-133`（`branchAsk` 无页码钳制）；对照 `src/phrases.ts:20-22`（`repoAsk` 会把 `current` 夹到 `lastPage`）。
- 现象：`page` 超过最后一页时，`need_branch` 卡片 `options: []`，问题文案却写「第 99 页分支（共 7 个），请选择或输入分支名」。
- 复现（已跑 `/tmp/cs-probe-b.mjs`）：7 个分支的仓库卡片确认后，`code({resolutionId, page: 99})`。
- 实际：`{"status":"need_branch","question":"第 99 页分支（共 7 个），请选择或输入分支名：","options":[],"total":7,"hasMore":false}`
- 期望：与 `repoAsk` 一致，把页码夹到最后一页；或回 `invalid` 说明页码越界。
- 影响：模型拿到空选项却被告知「请选择」，容易向用户播报「第 99 页没有分支」。
- 严重程度：轻微。证据等级：已复现。

### CS-06 空白 `cursor` 被静默忽略，返回仓库卡而不是过期提示

- 位置：`src/code-tool.ts:87-93`（`text(args.cursor)` 先 trim，空白串变 `''` 后直接落到正常定位分支）；`src/values.ts:8-10`。
- 现象：传了 `cursor: "   "` 时既不续页也不报错，走到「没有仓库 → 浏览」回 `need_repo` 卡片，还新发了一个 `resolutionId` 与 `taskId`。
- 复现（已跑 `/tmp/cs-probe-b.mjs`）：`code({cursor:'   '})`。
- 实际：`{"status":"need_repo","resolutionId":"r_…","taskId":"task-20261216-…"}`
- 期望：既然传了 `cursor` 就按续页处理；取不到令牌回 `expired`（与 `code({ref:'f_deadbeef'})` 的处理一致），不要换成一次新的定位。
- 影响：模型以为在翻页，实际拿到一张无关的仓库卡片，容易把「重新选仓库」当成结果。
- 严重程度：轻微。证据等级：已复现。

### CS-07 全部命中缺少合法 commit 时，`next` 仍指向备用代码网关

- 位置：`src/search-flow.ts:118-128`（`status: 'unknown'` 的 `next` 末句「…或改用 dsh_hub_code_search（代码网关）」）。
- 现象：节点已正常响应、只是命中缺 `commit/path/line`（数据问题），仍给出网关退路；AGENTS §2 的口径是「只有 `NOT_CONFIGURED` 与传输层原因允许给网关退路」，`allowsGatewayFallback()` 本身也没放行这一类。
- 复现：静态确认；`test/code-tool.test.mjs:214-223` 已把该文案钉住，说明是有意为之。
- 实际：一次坏数据回包会把链路导向另一套工具。
- 期望：要么去掉这句，要么把「坏命中」显式写进 AGENTS §2 作为第三种例外，别让规则与实现各说各话。
- 影响：模型在节点数据异常时切走工具链，后续对话不再回到本插件。
- 严重程度：轻微（测试已固化，属规则/实现不一致）。证据等级：静态确认。

### 未列入缺陷但已注意

- `code({resolutionId, branch: 42})` 这类类型错：`text()` 把非字符串当空串（`src/values.ts:8-10`），于是「分支线索不存在」而不是「branch 类型错」，后续若还缺 `optionValue` 才报参数错（`src/branch-stage.ts:94`）。只是提示不够精确，模型仍能改对，不单列缺陷。
- 批量打开顶层 `status` 只要有一条成功就是 `ok`（`src/open-flow.ts:143-151`），单条失败靠 `results[].status` 表达；模型若只看顶层会漏读失败项。
- `/repos` 全量列表失败不折叠成可恢复错误（`src/catalog.ts:80-85`），属有意设计（全量都没了没法退回），与 CS-03 是同一处代码的另一个侧面。

## 2. 检查面逐条结论（计划 §4）

1. 状态词与失败分类：`unavailable` 只由 `TRANSPORT_REASONS`/传输层推出（`src/status.ts:40-63`），`SERVICE_FAULT`、`HTTP_ERROR` 落 `error` 且不带网关文案，`allowsGatewayFallback` 只放 `NOT_CONFIGURED` 与传输层（`test/contracts.test.mjs:78-84` 通过）。结论：**基本无问题**；两处偏差见 CS-03（`not_found` 被用于回包结构异常）与 CS-07（坏数据也给网关退路）。
2. 证据不变量：命中侧 commit 40/64 位、`path` 非空、`line` 安全正整数、先滤后切窗、全坏回 `unknown`，都对（`src/search-flow.ts:105-132`）。`/open` 侧「内容非空」「回显窗口落在请求窗口内」都对（`src/open-flow.ts:167-203`），**缺 commit 一条有缺口**，见 CS-02。
3. 分页与页令牌：不可变切片、同一令牌并发读一致、TTL/容量由 `TtlMap` 统一、令牌耗尽回 `expired` 并指向下一步，都对（`src/search-page.ts:49-72`、`src/code-tool.ts:267-280`）。卡片页码越界时例外，见 CS-05；空白 `cursor` 被当成没传，见 CS-06。
4. 会话状态：`sessionKey` 分桶、`taskId` 分键、`taskIdFor` 的五级优先级、只有显式来源写 `session.active`，都对（`src/code-tool.ts:119-143`、`:317-322`）。换节点后这些状态不失效，见 CS-01。
5. 分支直达：`optionValue` 或与可见候选同名（含短名）才直签，卡外分支与「跟仓库一起传的 branch」都 `confirmRequired = true`，卡片无候选时交节点校验，都对（`src/branch-stage.ts:66-95`、`src/repo-stage.ts:181-184`）。
6. 预算：`BUDGET_EXHAUSTED` 仍是 `error`、不发请求、`next` 写明「稍后用同一参数重试」、不给网关退路（`src/budget.ts:36-43`、`test/budget.test.mjs:54-63`）；`INDEX_PENDING` 后台同分支去重、失败记忆 60 秒、过期后允许重开，都对（`src/search-flow.ts:169-202`）；同步三段 20+25+15 < 65 < 75，无倒挂。
7. 别名文件：读路径坏条目逐条跳过、好条目照常可用，写路径 `skipped > 0` 拒绝落盘（符合 AGENTS §7 的意图）。写拒绝时的**对外归因**错，见 CS-04。

## 3. 看过且确认无问题

1. `/open` 内容与回显窗口校验：`src/open-flow.ts:167-203`。内容空串或缺失回 `unknown`；回显窗口越界、倒序回 `unknown`；节点给非法行号或完全不回显时退回请求窗口（AGENTS 认可的老节点取舍）。`test/code-tool.test.mjs:267-308` 通过。
2. 批量打开的总体积裁剪：`src/open-flow.ts:70-89`。单条按 12,000 字符、三个引用合计 24,000 字符收口，超出时给截断标记而不是半句话，`status` 仍按逐条结果给出。`test/open-multi.test.mjs`、`test/result-budget.test.mjs` 通过。
3. 回包体积上限单点定义：`src/limits.ts:33-45` + `src/values.ts:12-15`。预览 240 字符、单行 400、卡片标题 48、描述 80，均由 `clip` 裁剪；`test/result-budget.test.mjs` 通过。
4. `TtlMap` 一份实现被四个 store 共用：`src/ttl-map.ts:22-58`。`ResolutionStore` 用 `put` 指定到期、`replace` 不续期、`get({touch:false})` 不前移，卡片过期不会因为被翻页而续命。`test/ttl-map.test.mjs`、`test/resolution-store` 相关断言通过。
5. 取消语义：`src/diagnostics.ts:84-87` + `src/search-flow.ts:158-202`。取消只结束本次调用，后台 `/sync` 显式不带调用方 signal；取消回包只带 `reason`/`retryable`，其它失败不暴露原因码（`test/code-tool.test.mjs:348-388`）。
6. 本地写盘原子性：`src/atomic-file.ts:19-43`。同目录 tmp + fsync + rename，`EPERM`/`EBUSY`/`EACCES` 重试三次，失败即抛，不留半个 JSON。`test/atomic-file.test.mjs` 通过。

## 4. 未覆盖模块

- `src/index.ts` 的宿主装配（工具注册、`approval` 审批流、`isConcurrencySafe` 声明）：缺 `@deepseek-ai/dsh-tools`，`server-config` / `cancellation` / `core` 三个测试无法加载，真实宿主侧 NOT_RUN。
- `src/presentation.ts` 的 render intent 消费效果（宿主 presenter 侧，沙箱不可验）。
- `src/node-address.ts` home 解析链（`DSH_HOME` / profiles 反推 / APPDATA）只读代码，未做环境矩阵验证。
- `src/local-git.ts` 的 `.git` 直读各布局（worktree、submodule、packed-refs 混合）只读了实现与测试名，未逐路径推演。
- 真实 Zoekt 节点契约（`/sync` 异步语义、老节点缺 `keyword`/`/branches` 的实机行为）：无节点，NOT_RUN。
- AGENTS §7 已登记的「并发未命中共享 pending 绑定首个调用方 signal」限制未复验。

## 5. 范围外登记

- 安全/隐私：TLS 默认不校验证书、源码外发（`insecure-transport` WARN 存在），本轮不出结论。
- 工程：`package.json` 0.7.14 与 AGENTS「当前 0.7.4」不一致；构建产物、`perf/`、打包检查未看。
- 性能：`CatalogCache`/`LocalGitCache` 的容量与淘汰策略未评估。

## 6. 复现与测试记录

- `cd /workspace/dsh-code-search-veoadoq0 && npm test` → 219 例 / 216 过 / 3 例失败（`cancellation`、`core`、`server-config`，均为 `ERR_MODULE_NOT_FOUND: @deepseek-ai/dsh-tools`，仓内无 `node_modules`）。
- `node --experimental-strip-types /tmp/cs-probe-a.mjs` → CS-01（换节点后卡片仍来自旧节点、ticket 复用到新节点）。
- `node --experimental-strip-types /tmp/cs-probe-d.mjs` → CS-01（换节点后同关键词重新定位仍命中 60 秒缓存，未发节点请求）。
- `node --experimental-strip-types /tmp/cs-probe-c.mjs` → CS-02（`/open` 不带 commit 时回 `ok` 并贴上请求的 commit）。
- `node --experimental-strip-types /tmp/cs-probe-b.mjs` → CS-05（`page:99` 空候选卡）、CS-06（`cursor:'   '` 回仓库卡）、CS-03（`/repos` 回 `{items:[]}` → `not_found`）。
- `node --experimental-strip-types /tmp/cs-probe-e.mjs` → CS-04（别名文件含坏条目时写操作被拒，提示指向权限与重试）。
- 脚本只 import 仓内 `src/*.ts`，用桩 `callNode` 直接驱动 `CodeTool`/`Resolver`/`dispatchAlias`，不写仓内文件；评审期间未改仓库任何文件，未做 git 操作。
