# 复验：dsh-code-search CS-01 / CS-03 返工（2026-12-16）

- 复验人：架构治理师 B（只读）
- 修改人：架构治理师 A
- 依据：`评审/严重缺陷返工派工-2026-12-16.md` 验收判据；明细见 `评审/评审结论-dsh-code-search-2026-12-16.md` CS-01（第 26-39 行）、CS-03（第 51-59 行）
- 仓库：`/workspace/dsh-code-search-veoadoq0`（改动未提交；派工单写的 `veadoq0` 少一个字母，其余一致）
- 环境：Linux，Node **v22.23.4**，npm 10.9.9；仓内无 `node_modules`，测试在 `/tmp/cs-verify`（`cp -a` 副本 + `npm ci`）与 `/tmp/cs-baseline`（`git archive HEAD` 基线）里跑
- 本轮未改仓库任何文件、未 commit、未建分支；临时脚本只写 `/tmp/cs-probe-*.mjs`

## 结论速览

| 缺陷 | 结论 | 一句话依据 |
|---|---|---|
| CS-01 换节点后缓存与 ticket 不失效 | **未消解**（主体已修，残留页令牌路径可复现） | 换地址 / reset / 清地址三条路径都调到了 `resetNodeState()`，ticket／待确认卡片／`f_` ref／`/repos`·`/branches` 缓存全部作废（真 `apply()` + 双 HTTP 桩节点实测）；但 `SearchPageStore`（`q_` 页令牌）没清，换节点后 `code({cursor})` 仍回 `ready`，派生出的 ref 带旧 `repoId` 打到新节点 `/open`，回「节点不认这个仓库」——判据明令禁止的那条 |
| CS-03 `/repos` 结构不可解析被抹成空列表 | **已消解** | 6 种坏结构全部 `unavailable` + 可重试文案且不指向 `GIT_CONFIG_FILE`；`repositories: []` 仍 `not_found` 且文案逐字未改；13 个状态词未变；`retryable` 与网关退路无冲突 |

---

## 一、diff 边界

`git status --porcelain`：

```
 M src/catalog-cache.ts
 M src/catalog.ts
 M src/code-tool.ts
 M src/diagnostics.ts
 M src/index.ts
 M src/resolution-store.ts
 M src/resolver.ts
 M src/result-store.ts
 M src/tickets.ts
 M src/ttl-map.ts
 M test/code-tool.test.mjs
?? test/node-reset.test.mjs
```

`git diff --stat`：11 文件 / +89 −6，加 1 个未跟踪测试文件。逐块核对：

- `src/index.ts`：仅 2 处 `codeTool.resetNodeState()`（第 248、254 行），无其它改动。
- `src/resolver.ts`：仅 `resetNodeState()`（第 74-82 行，3 行实现 + 注释）。
- `src/code-tool.ts`：仅 `resetNodeState()`（第 105-114 行）。
- `src/catalog.ts`：`invalidRepoList()`（第 30-37 行）、`list()` 去掉 `?? []`（第 88-95 行）、`reset()`（第 97-100 行）。`isRecoverable` / `UNRECOVERABLE` / `repos()` / `branches()` **一个字没动**。
- `src/diagnostics.ts`：仅 `INVALID_RESPONSE` 的 message/suggestion（第 15 行）与 `retryable` 列表追加一项（第 78 行）。
- `src/catalog-cache.ts` / `tickets.ts` / `resolution-store.ts` / `result-store.ts` / `ttl-map.ts`：各 +5 行 `clear()`，都只做 `this.entries.clear()`。
- `test/code-tool.test.mjs`：仅 +19 行两条新用例。

**没有** CS-02（`open-flow.ts` 未动）、CS-04（`alias.ts` 未动）、格式化噪声、重构、`package.json` / 版本号改动、`limits.ts` 上限改动、状态词集合改动、新增依赖。**边界合格。**

## 二、断言有没有被放宽

`git diff test/code-tool.test.mjs` 只有一个 hunk，全部是 `+`（19 行，无 `-`），插在第 486 行 `should report not_found when the node has no repositories` 之后。该既有用例逐字未改：

```
assert.equal(result.status, 'not_found')   // 仍是 {repositories: []} 的合法空列表
```

新增两条覆盖情况：

- `an unparseable /repos payload is unavailable instead of an empty node`（第 492-502 行）：循环 `{items: []}`、`{}`、`{repositories: 'nope'}` 三种，断言 `status === 'unavailable'`、`why` 命中 `/回包|预期/`、`next` 不含 `GIT_CONFIG_FILE`、不含 `不要重试`。**三种都在。**
- `a keyword lookup falls through to the full list and still reports unavailable`（第 504-509 行）：关键字路径回 `{items: []}` 时跌回全量列表仍报 `unavailable`，且不发 `/search`。

`test/node-reset.test.mjs` 3 条：缓存失效（`/repos` 计数 +1 且卡片换 `repoId`）、旧 ticket 失效（`need_repo`，且新节点 `/search` 计数为 0）、旧 `ref` 与待确认卡片失效（`expired`）。

**红转绿证据**（`/tmp/cs-baseline` = `git archive HEAD` + 工作区测试）：

```
not ok 1 - a node change drops the repository cache so cards come from the new node
not ok 2 - a ticket signed by the old node is dropped instead of searching the new node with its repoId
not ok 3 - refs and pending cards from the old node expire after the change
# tests 3 / # pass 0 / # fail 3

not ok 35 - an unparseable /repos payload is unavailable instead of an empty node
not ok 36 - a keyword lookup falls through to the full list and still reports unavailable
# tests 37 / # pass 35 / # fail 2
```

5 条新用例在基线全红、在工作区全绿。**没有改软、没有删。**

## 三、CS-01 逐条验

### 3.1 三条路径是否都调到（已验）

`src/index.ts:238-255` 只有两个分支，`reset` 与「清地址」共用第一个分支：

- 换地址：`saveNodeAddress(canonical)` → `node.setUrl(canonical)` → `codeTool.resetNodeState()`（第 251-254 行）。
- `reset:true` 且配置里有地址：落盘文件删掉、`node.setUrl(configured)`、`source='config'` → `resetNodeState()`（第 239-242、248 行）。
- `reset:true` 且无配置地址：`node.clear()`、`source='none'` → 同一处 `resetNodeState()`（第 244-248 行）。

未变更的分支不调（第 218、222、223 行三处早退），符合「地址没变就别动状态」。两处调用都在**审批通过之后、成功返回之前**，审批被拒时走第 225-237 行的 `denied` 提前返回，不会误清。

端到端实测（`/tmp/cs-probe-wiring.mjs`：真 `apply(ctx, ...)` + 两个本地 HTTP 桩节点，生产装配下 `CatalogCache` 是开着的）：

```
1) 节点 A 的仓库卡 = repo:aaaa… | A /repos 次数 = 1
2) 缓存窗口内再浏览：A /repos 次数 = 1 （不变=命中缓存）
3) code_server 换地址 → http://127.0.0.1:39045 | 审批次数 = 1
4) 换地址后仓库卡 = repo:bbbb… | B /repos 次数 = 1 | A /repos 次数 = 1
5) reset → {"nodeUrl":"http://127.0.0.1:40673","source":"config"} | 审批次数 = 2
6) reset 后仓库卡 = repo:aaaa… | A /repos 次数 = 2 (增 1 = 缓存已失效)
```

换节点后不再出旧仓库卡片、`/repos` 缓存确实整体作废，两条路径都对。

### 3.2 清掉的状态覆盖（已验）

`CodeTool.resetNodeState()`（`src/code-tool.ts:110-114`）→ `results.clear()` + `sessions.clear()` + `resolver.resetNodeState()`；`Resolver.resetNodeState()`（`src/resolver.ts:78-82`）→ `tickets.clear()` + `resolutions.clear()` + `stages.catalog.reset()`。逐项对账：

| 状态 | 是否清 | 位置 |
|---|---|---|
| ticket（2h） | 是 | `tickets.ts:33` |
| 待确认卡片（`r_`，10min） | 是 | `resolution-store.ts:59` |
| `f_` ref（30min） | 是 | `result-store.ts:40` |
| 会话 ticket 指针 / `session.active` / `pending` | 是 | `code-tool.ts:112`（整桶清） |
| `/repos`、`/branches` 短缓存（60s） | 是 | `catalog.ts:98-100` → `catalog-cache.ts:63` |
| `q_` 页令牌（10min） | **否** | `search-page.ts` 无 `clear()`，`SearchPageStore` 未接进 `resetNodeState` |

旧 ticket 的实际回包是 `need_repo`（新节点的新卡片）或 `expired`（旧 `resolutionId` / 旧 `ref`），**不是** `INVALID_REPOSITORY`，与判据一致。

### 3.3 没清的 `q_` 页令牌会不会拿旧 `repoId` 打新节点（**会，已复现**）

分两层看：

1. 切片本身不打节点：`code-tool.ts:278-291` → `search-flow.ts:208-225` 只读本地 `pages`，返回 `ready` + `matches`，`/search` 计数不增。就这一层而言「页令牌不打节点」成立。
2. 但 `toMatches()`（`search-flow.ts:227-232`）会拿**旧记录里的 `repoId`/`gitUrl`** 现造一批新 `f_` ref 写回 `ResultStore`；随后 `code({ref})` 走 `open-flow.ts:162-165`，把旧 `repoId` 发到**新节点** `/open`。

`/tmp/cs-probe-cursor.mjs`（25 条命中产生 `more.cursor` → 换节点 → `resetNodeState()`）：

```
1) 检索后 cursor = q_2e047fc4 | 命中 20
2) 换节点后 code({cursor}) → {"status":"ready","count":5,"more":false}
   这一步发出新节点请求数 = 0 （/open 之前）
3) code({ref}) → {"status":"error","why":"节点不认这个仓库，仓库不在节点配置里或地址不合法"}
   /open 实际发往节点 = new | repoId 前 4 位 = aaaa | gitUrl = https://git.old/team/pay-center
   旧节点 repoId 前 4 位 = aaaa | 新节点 repoId 前 4 位 = bbbb
```

判据原文是「换/清节点后……**不拿旧 `repoId` 打新节点**；旧 ticket 回 `expired`/`need_repo`，不是 `INVALID_REPOSITORY`」。这里 `status` 先给模型一个 `ready`（等于告诉它这批结果对当前节点有效），再由 `/open` 回「节点不认这个仓库」——正是 CS-01 首轮记录的那条伪业务错误，只是换了个入口。触发窗口是 `PAGE_TTL_MS` 10 分钟，条件是模型上下文里还留着 `more.cursor`（长对话里很常见）。

最小修法（与本次已写的代码同一处，约 3 行）：给 `SearchPageStore` 加 `clear()`，在 `CodeTool.resetNodeState()` 里调一次，并补一条「换节点后旧 cursor 回 `expired`」的用例。顺带可考虑同函数里清 `SearchFlow.syncs`（后台索引失败记忆，键含 `repoId`，换节点后在 60 秒内可能误挡一次同分支检索；因为键不同，不构成跨节点串用，只是多一次 `error`）。

### 3.4 别名路径（边界，不阻塞，建议登记）

`code_alias` 记录的 `repoId`/`gitUrl` 属本地用户数据，换节点不清（清等于删用户数据，属产品取舍）。实测两条：

- 别名只记仓库：换节点后得到一张**空候选**分支卡（`need_branch`，`options: []`），不会打到 `/search`。
- 别名记了 `branch` 且本次带 `query`：`/search` 发往**新节点**、`repoId` 是旧节点的 `aaaa`（`/tmp/cs-probe-alias3.mjs` 第 2 步 `status:error`、末尾 `/search 发往 = new | repoId 前 4 位 = aaaa`）。

第二条与 `q_` 属同一类「旧 `repoId` 打新节点」，但根因是用户数据而不是插件缓存，且首轮 CS-01 的位置清单（`index.ts` / `code-tool.ts` / `catalog-cache.ts` / `limits.ts`）与期望修法都没提别名。建议登记为已知限制（AGENTS §6 或 §10），并给「别名指向的仓库不在当前节点」一条专门文案，**不要求本轮返工**。

## 四、CS-03 逐条验

### 4.1 结构不可解析 → `unavailable` + 可重试（已验）

`/tmp/cs-probe-cs03.mjs`，六种坏结构：

```
{}                → {"status":"unavailable","why":"节点回的响应不可解析：…缺少预期的数组字段（如 /repos 的 repositories）",…}  /search 调用 = false
{"items":[]}      → 同上
{"repositories":"nope"} → 同上
{"repositories":42}     → 同上
null              → 同上
"text"            → 同上
```

- `why` 是新文案，`next` 以「可以重试一次；仍不可解析就告知用户核对节点地址、代理与版本，并把 requestId 交给服务端。」开头，**不含** `GIT_CONFIG_FILE`、**不含**「不要重试」。
- `Diagnostic.retryable === true`（`diagnostics.ts:78`）。注意 `retryable` 不随 `unavailable` 外露（`error-payload.ts:33` 只在 `aborted` 时带出），所以判据里的「可重试」在对外回包上体现为 `next` 文案，这是既有设计，不是本次改动引入的缺口。
- 关键字路径：`catalog.repos()` 的 `INVALID_RESPONSE` 不在 `UNRECOVERABLE` 里，被折成 `undefined` 后回退 `list()`，`list()` 再抛，最终仍是 `unavailable`，且不打 `/search`。

### 4.2 合法空列表仍是 `not_found`（已验）

```
{"repositories":[]} → {"status":"not_found","message":"节点没有配置任何仓库。请确认节点 GIT_CONFIG_FILE 中的仓库列表。","next":"告知用户节点没有配置任何仓库，并让管理员检查节点仓库配置；不要重试，也不要自己猜仓库。"}
```

`phrases.ts:96-103` 的 `notFound()` 未改，文案逐字一致。

### 4.3 13 个状态词未变（已验）

```
STATUSES 个数 = 13 | 列表 = ready,ok,indexing,need_repo,need_branch,unknown,invalid,expired,not_found,denied,unavailable,error,aborted
```

`statusOf('INVALID_RESPONSE') = unavailable`，`contracts` / `diagnostics` / `ttl-map` 三份测试 35/35 通过。

### 4.4 `retryable` 与 `TRANSPORT_REASONS` / `allowsGatewayFallback` 是否冲突（不冲突，但有一条要记口径）

- `INVALID_RESPONSE` **改动前就在** `TRANSPORT_REASONS`（`status.ts:43`，本 diff 未动），`allowsGatewayFallback()` 读的是这个集合、不读 `retryable`，所以本次改动**没有**让 `INVALID_RESPONSE` 新获得网关退路。
- 实测：`allowsGatewayFallback(INVALID_RESPONSE) = true`、`(SERVICE_FAULT) = false`、`(HTTP_ERROR) = false`，与 AGENTS §2「只有 `NOT_CONFIGURED` 与传输层原因允许网关退路」一致——AGENTS 把「非法响应」明确归在 `unavailable` 可接受的集合里，`src/core.ts:116-118` 早就对「回包不是 JSON 对象」这么处理。
- 要记的一条：本次把 `/repos` 的**结构缺失**也导入 `INVALID_RESPONSE` 之后，这类回包的 `next` 末尾会多出「没有可用节点时，先用 `dsh_hub_project_list` …」那句。这与 CS-07「坏命中仍给代码网关退路」是同一口径问题（首轮登记为轻微、本轮不在范围）。语义上不违反 AGENTS，但「节点有响应、只是回包结构不对」是否该把模型导向另一套工具，建议在 CS-07 那条一起定，**不阻塞 CS-03**。

### 4.5 残留窄边（建议登记，不阻塞）

`repositories` 是数组、但条目全部缺 `repoId`/`gitUrl` 时仍落 `not_found`：

```
{"repositories":[{}]}                        → {"status":"not_found","message":"节点没有配置任何仓库。请确认节点 GIT…"}
{"repositories":[{"repoId":1},{"gitUrl":2}]} → 同上
```

`readRepoList`（`protocol.ts:48-52`）逐条丢弃非法条目，全丢光就成 `[]`。数组结构与 `repositories: []` 无法区分，属首轮没登记的窄边；真要区分得给 `readRepoList` 加「条目数 vs 有效数」的第三态，属协议层改动，不建议塞进本轮。

## 五、独立复跑（我自己的数字）

在 `/tmp/cs-verify`（`cp -a` 副本，`npm ci` 装依赖）：

```
$ npm test
1..240
# tests 240
# pass 240
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 6383.377242
```

```
$ npm run verify            # typecheck → test → build → perf:guard → pack:check
# tests 240 / # pass 240 / # fail 0
ok   rankRepos(300): 4.23 ms (budget 12 ms)
ok   rankBranches(1000): 6.09 ms (budget 20 ms)
# tests 2 / # pass 2 / # fail 0
VERIFY_EXIT=0
```

与修改人自报的 `240 / 240 / 0` 一致（数字对得上，不是照抄）。单跑 `test/node-reset.test.mjs` 3/3 通过；`test/contracts|diagnostics|ttl-map` 35/35 通过。

## 六、perf:guard 三次

`/tmp/cs-verify` 连跑三次（`npm run perf:guard`）：

| 次 | rankRepos(300) | rankBranches(1000) | cold flow | 结论 |
|---|---|---|---|---|
| 1 | **6.15 ms** | 7.53 ms | 3.94 ms | 全过 |
| 2 | **5.20 ms** | 13.52 ms | 0.49 ms | 全过 |
| 3 | **10.53 ms** | 6.08 ms | 2.34 ms | 全过 |
| （另一次 `verify` 内） | **4.23 ms** | 6.09 ms | 0.52 ms | 全过 |

`rankRepos` 中位耗时 4.23–10.53 ms，预算 12 ms；`rankBranches` 在 6.08–13.52 ms 之间摆动（预算 20 ms）。4 次采样全部通过，但同一条路径一个数量级的抖动是真实的，修改人遇到的 12.81 ms 越界属同一抖动区间。`rank.ts`、`perf/guard.mjs` 都不在 diff 里，**判抖动、未归因本次改动**；同时也不宜据此宣布「性能已定版」——压测基线要看多次中位数而不是单次。

## 七、NOT_RUN 复核

| 项 | 修改人自报 | 复核意见 |
|---|---|---|
| 真实 Zoekt 节点 | NOT_RUN | **属实，未被写成通过。** 沙箱无节点；我用本地 HTTP 桩节点（`/tmp/cs-probe-wiring.mjs`）只能证明插件侧状态机与装配接线，不能证明真实节点契约（`/sync` 异步语义、老节点缺 `keyword`/`/branches`）。本轮仍 NOT_RUN。 |
| 宿主审批链路 | NOT_RUN | **属实。** 单测里的 `ctx.approval` 是桩（`server-config.test.mjs:37-42`）；真机里用户点确认、`denied` / `unavailable`（无审批方）分支未验。可静态确认的一点：两处 `resetNodeState()` 都在审批通过之后，`denied` 提前返回不会误清状态（`index.ts:225-237`）。 |
| perf 定版 | 抖动 | **属实，但结论要收窄。** 我 4 次采样全过，未复现越界；这只能说「不是稳定回归」，不等于性能定版通过。 |
| `tsc --noEmit` / `build` / `pack:check` | 通过 | 属实，我在 `/tmp` 副本里全部复跑通过（`npm run verify` 退出码 0）。 |
| 全量测试 | 240/240 | 属实，我复跑同数字。 |

## 八、其他发现（次级，不影响两条的结论）

1. `CatalogCache.clear()` 只清 `entries`，**挡不住已经发出的 pending**（`catalog-cache.ts:42-53`）：换节点瞬间若有一次 `/repos` 在途，它 resolve 后仍会 `remember()` 把旧节点数据写回缓存（`code` 声明并发安全、`code_server` 是另一个工具，两者可并发）。概率很低（要恰好撞上），但「清缓存」因此不是单调的。真要收口得给 `clear()` 配一个 generation/epoch 判断。
2. `{repositories: [{repoId: '…', gitUrl: ''}]}`（`gitUrl` 为空串）会被当成合法仓库出卡（`protocol.ts:51`），属既有宽松校验，与本轮无关，仅登记。
3. 装配点（`index.ts` 的两处调用）目前**没有**端到端单测 —— `node-reset.test.mjs` 是直接调 `tool.resetNodeState()`。我用 `/tmp` 探针补了这一层验证，建议把这层沉淀进 `server-config.test.mjs`（那里已经有真 `apply()` + 桩审批的骨架）。

## 九、结论

**CS-03：已消解，可关闭。** 判据三条（结构不可解析→`unavailable` 可重试、合法空→`not_found` 且文案不变、13 状态词不变）逐条实测通过，`retryable` 改动不触碰网关退路口径，diff 无夹带。建议只把「`repositories:[{}]` 仍落 `not_found`」和「结构问题也附带网关退路文案」两小条登记到评审的待验/轻微清单。

**CS-01：未消解，不建议关闭。** 主体（缓存、ticket、待确认卡片、`f_` ref、会话指针）确实按判据修好了，装配点两条路径我端到端验过；但「不拿旧 `repoId` 打新节点」这条仍被 `q_` 页令牌破口——换节点后 `code({cursor})` 给 `ready`，派生的 ref 带旧 `repoId` 打到新节点 `/open`，回「节点不认这个仓库」，与判据禁止的 `INVALID_REPOSITORY` 伪业务错误同义。改动落在修改人自己新写的那个函数里，约 3 行 + 1 条用例即可闭合。

**要不要让架构 A 返工：要，但范围很小。** 只做一件事：`SearchPageStore.clear()` + `CodeTool.resetNodeState()` 里调用 + 一条「换节点后旧 `cursor` 回 `expired`、且不发 `/open`」的用例（可顺带清 `SearchFlow.syncs`）。不要顺手动别名、`CatalogCache` 的 pending 竞态或 `readRepoList` 的三态——那三项按本文第三节 3.4、第八节登记即可，属产品取舍/协议层，不该混进这条返工。

（本轮全部只读：仓库文件、`git` 状态、`lib/` 均未改动；`/tmp/cs-verify`、`/tmp/cs-baseline`、`/tmp/cs-probe-*.mjs` 为临时产物，不入库。）
