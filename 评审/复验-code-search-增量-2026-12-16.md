# 复验（增量）：dsh-code-search CS-01 补修（2026-12-16）

- 复验人：架构治理师 B（只读）
- 修改人：架构治理师 A
- 上一轮报告：`评审/复验-code-search-2026-12-16.md`（卷三 3.3 与第九节「要不要让架构 A 返工」）
- 本轮范围：只核修改人声称的 4 个文件（`src/search-page.ts`、`src/search-flow.ts`、`src/code-tool.ts`、`test/node-reset.test.mjs`），不重审上一轮那 11 个文件
- 仓库：`/workspace/dsh-code-search-veoadoq0`（改动仍未提交）
- 环境：Linux，Node v22.23.4，npm 10.9.9；**沙箱内没有 `rsync`**，副本一律 `tar` 管道生成（`/tmp/cs-final` = 本轮工作区 + 上一轮 `node_modules`；`/tmp/cs-revert` = 只回退三份 src 文件）
- 本轮未改仓库任何文件、未 commit、未建分支；临时产物只写 `/tmp`（`cs-probe-r2*.mjs`）

## 结论速览

| 项 | 结论 |
|---|---|
| **CS-01** | **已消解** —— 上一轮的 `q_` 页令牌破口在「换地址 / reset / 清地址」三条真实路径上都闭合，我自己的探针复跑得到 `expired` + `/open` 计数 0，负对照（回退副本）稳定复现旧破口 |
| 是否再退回 | **不需要。** 无阻塞项；只登记两条次级残留（5.1 `syncs.clear()` 去重、5.3 在途 `/search` 回写 `pages`），不构成本轮返工理由 |

---

## 一、增量边界（只多这 3 处 src + 1 条用例）

上一轮快照留在 `/tmp/cs-verify`（第二轮开始时 `diff -rq` 就是拿它对比的）。整仓逐文件对比：

```
$ diff -rq src /tmp/cs-verify/src
Files src/code-tool.ts    and /tmp/cs-verify/src/code-tool.ts    differ
Files src/search-flow.ts  and /tmp/cs-verify/src/search-flow.ts  differ
Files src/search-page.ts  and /tmp/cs-verify/src/search-page.ts  differ

$ diff -rq test /tmp/cs-verify/test
Files test/node-reset.test.mjs and /tmp/cs-verify/test/node-reset.test.mjs differ
```

相对 `HEAD` 的全量 diff（`git diff --stat`，13 文件 +102 −6，加 1 个未跟踪测试）：

```
 src/search-flow.ts      |  5 +++++      ← 本轮新增
 src/search-page.ts      |  5 +++++      ← 本轮新增
 src/code-tool.ts        | 14 ++++++++++++++   ← 本轮 +4（另有上一轮的 10 行）
 test/code-tool.test.mjs | 19 +++++++++++++++++++   ← 上一轮，本轮未动
```

四处逐行核对，与声称完全一致：

- `src/search-page.ts:74-77`：`clear()` → `this.entries.clear()`（`TtlMap` 的既有实现，未改 `ttl-map.ts` 的语义）。
- `src/search-flow.ts:204-207`：`resetNodeState()` → `this.syncs.clear()`（`syncs` 是裸 `Map`，只有 `repoId|gitUrl|branch` 一个键族）。
- `src/code-tool.ts:111-117`：`results.clear()` + **`pages.clear()`** + `sessions.clear()` + **`search.resetNodeState()`** + `resolver.resetNodeState()`；顺带把方法注释补成「续页时用旧页令牌里的 repoId 现造 ref」。
- `test/node-reset.test.mjs`：`cluster({matches = 1})` 参数化（默认 1 保持原夹具形状）、`/search` 按 `matches` 造命中、新增第 95-115 行 1 条用例。既有 3 条用例的断言逐字未改（回退副本里 1/2/4 号仍绿，见第二节）。

**上一轮我点名的另三项没有碰**：

| 项 | 证据 |
|---|---|
| `catalog-cache.ts` pending 竞态（上轮 8.1） | 该文件与上一轮快照逐字相同（`diff -rq` 未列出），仍是 `clear()` 只清 `entries` |
| `branch-stage.ts` 别名路径（上轮 3.4） | `git diff --stat -- src/branch-stage.ts` 空 |
| `readRepoList` 对 `repositories:[{}]` 的三态判定（上轮 4.5） | `git diff --stat -- src/protocol.ts` 空 |

另一并核过：`src/limits.ts` 空 diff、`package.json` 空 diff（`version` 仍 `0.7.14`，未借机发版）、`src/status.ts` 不在改动列表（13 个状态词由 `contracts` 用例守着，本轮仍绿）、无新增依赖、无格式化噪声。**边界合格。**

## 二、补的用例是不是真咬住（红，不是恒绿）

`/tmp/cs-revert` = 本轮工作区，但只把 `src/search-page.ts`、`src/search-flow.ts`、`src/code-tool.ts` 覆盖回上一轮快照；`test/` 全部是本轮的。跑：

```
$ cd /tmp/cs-revert && node --test --test-concurrency=1 test/node-reset.test.mjs
ok 1 - a node change drops the repository cache so cards come from the new node
ok 2 - a ticket signed by the old node is dropped instead of searching the new node with its repoId
not ok 3 - a cursor issued by the old node expires instead of reaching the new node
  ---
  location: '/tmp/cs-revert/test/node-reset.test.mjs:95:1'
  error: |-
    旧页令牌不能在新节点上继续派生 ref

    'ready' !== 'expired'
  code: 'ERR_ASSERTION'
  expected: 'expired'
  actual: 'ready'
  stack: |-
    TestContext.<anonymous> (file:///tmp/cs-revert/test/node-reset.test.mjs:106:10)
# Subtest: refs and pending cards from the old node expire after the change
ok 4 - refs and pending cards from the old node expire after the change
1..4
# tests 4
# pass 3
# fail 1
```

变红位置正是第 106 行那条 `status === 'expired'`，回包是 `ready`——**真咬住实现，不是恒绿**。

再做了两个消融变体（只为判定「这条用例咬的是哪一行」）：

| 变体 | 改动 | 结果 |
|---|---|---|
| `/tmp/cs-v-nopages` | 只删 `code-tool.ts` 的 `this.pages.clear()` | `not ok 3 … expected 'expired' actual 'ready'`（红） |
| `/tmp/cs-v-nosyncs` | 只删 `code-tool.ts` 的 `this.search.resetNodeState()` | `# tests 4 / # pass 4 / # fail 0`（全绿） |

两条结论：①这条用例确实钉在 `pages.clear()` 上，不是靠别的清理顺手带绿；②**`syncs.clear()` 这条没有任何用例覆盖**（删掉它全套单测仍然 241/241）。后者是本轮引入的新状态清理，属覆盖缺口，登记在 5.1。

顺带核了「用例有没有把别的断言改软」：`cluster({matches = 1})` 的默认值让 `/search` 回包仍是 1 条合法命中，第 3 条既有用例（`refs and pending cards…`）照旧拿 `searched.matches[0].ref` 断言 `expired`；第 109-113 行「`/open` 次数为 0」是比判据更严的额外断言（桩的 `/open` 无条件抛 `INVALID_REPOSITORY`，所以只要打到就必然被计到），没有放宽任何既有口径。

## 三、我自己复跑的数字

`/tmp/cs-final`（本轮工作区 `tar` 副本 + 上一轮 `node_modules`，未重跑 `npm ci`：`package.json`/`package-lock.json` 与上一轮逐字相同，`diff` 已核）：

```
$ npm test
1..241
# tests 241
# pass 241
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 3371.831444

$ npm run verify
ok   rankRepos(300): 4.12 ms (budget 12 ms)
ok   rankBranches(1000): 5.49 ms (budget 20 ms)
ok   cold flow (3 tool calls, in-memory node): 0.5 ms (budget 25 ms)
ok   warm query (cached target, in-memory node): 0.53 ms (budget 10 ms)
ok   local git cached read: 0 ms (budget 3 ms)
# tests 2 / # pass 2 / # fail 0        ← pack:check
VERIFY_EXIT=0
```

与自报的 `241/241`、`verify` 退出码 0 一致（数字对得上，不是照抄）。上一轮 240 → 本轮 241，正好 +1 条新用例，没有别的用例增减。单跑 `test/node-reset.test.mjs` 在本轮代码上 4/4 绿。

## 四、按上一轮的破口逐条复核（自写探针，不是修改人的用例）

两套探针：`/tmp/cs-probe-r2.mjs`（直连 `CodeTool`，旧节点 25 条命中 -> 换节点）与 `/tmp/cs-probe-r2-wiring.mjs`（**真实 `apply(ctx)` 装配 + 两个本地 HTTP 桩节点**，走 `code_server` 换地址）。两套都对 `/tmp/cs-final` 与 `/tmp/cs-revert` 各跑一遍，形成负对照。

### 4.1 单元层（`cs-probe-r2.mjs`）

新版：

```
1) 旧节点检索：status=ready 窗口=20 more.cursor=q_505b20b5 results.size=20
   旧节点待确认卡片 resolutionId = r_787624af339d
2) 换节点 resetNodeState() → results.size=0（旧 ref 已清）
3) code({cursor}) → status=expired why/message=续页令牌已过期。
   续页派生新 f_ 数 = 0（应为 0）| 新节点请求数增量 = 0（应为 0）
3b) 续页没有派生任何 ref，/open 无从发生（无 f_ 可打新节点）
4) code({旧 ref}) → status=expired | /open 总次数 = 0（应仍为 0）
5) 答旧卡片 → status=expired
6) 换节点后无仓库检索 → status=need_repo | /search 增量 = 0（应为 0）
7) 新节点重检索：status=ready cursor=q_e37cbf97 | 续页 status=ready 条数=5 | 新 ref 打开 status=ok 发往=new repoId 前 4 位=bbbb
```

回退副本（负对照，复现上一轮那条破口）：

```
3) code({cursor}) → status=ready why/message=undefined
   续页派生新 f_ 数 = 5（应为 0）
3b) 续页派生的 ref 打开 → status=error | 发往=new repoId 前 4 位=aaaa（新节点应是 bbbb）
4) code({旧 ref}) → status=expired | /open 总次数 = 1（应仍为 0）
```

同一份探针在新版上 `expired` + 派生 0 条 + `/open` 0 次，在回退副本上 `ready` + 派生 5 条 + 拿 `aaaa` 打到新节点——**破口确实闭合**，且探针对这个破口是敏感的。

### 4.2 装配层（`cs-probe-r2-wiring.mjs`，真实 `apply()` + HTTP 桩）

新版：

```
1) A 上检索：status=ready 窗口=20 cursor=q_1689c984 | A /search=1
2) code_server 换地址 → http://127.0.0.1:38271 | 审批次数=1
3) 换地址后 code({cursor}) → status=expired | B /search=0 B /open=0
3b) 没有派生 ref，B 的 /open 无从发生（B /open=0）
4) 旧 ref 打开 → status=expired | B /open=0
5) 新节点重检索：status=ready | 续页 status=ready 条数=5 | 打开 status=ok | B /open=1 repoId 前 4 位=bbbb
   计数：A /search=1 /open=0 | B /search=1 /open=1
```

回退副本（负对照）：

```
3) 换地址后 code({cursor}) → status=ready | B /search=0 B /open=0
3b) 续页派生 ref 打开 → status=ok | B /open=1 repoId 前 4 位=aaaa
   计数：A /search=1 /open=0 | B /search=1 /open=2
```

要点：①`code_server` 换地址这条**真实**装配路径确实调到了 `pages.clear()`（不是只有直接调 `tool.resetNodeState()` 的用例覆盖）；②换地址后旧 cursor 一律 `expired`，新节点 `/open` 计数为 0；③续页不再派生 `f_`；④换节点后**新**的检索/续页/打开照常可用（`bbbb`，`status=ok`），说明清理没有把正常分页一起关掉；⑤旧 `f_`、旧 `r_`（待确认卡片）、旧 ticket（`need_repo` + 新节点 `/search` 增量 0）表现与上一轮一致，未被本轮改动影响。

### 4.3 与判据逐条对账

| 判据 | 本轮实测 |
|---|---|
| 换/清节点后旧 `q_` cursor 不派生 ref | 通过（派生 0 条，两套探针） |
| 不拿旧 `repoId` 打新节点 `/open` | 通过（装配层 `B /open=0`） |
| 旧 ticket 回 `expired`/`need_repo`，不是 `INVALID_REPOSITORY` | 通过（`need_repo` + 新节点 `/search` 增量 0） |
| 旧 `f_` / 待确认卡片表现不变 | 通过（均 `expired`） |
| 三条换地址路径都调到清理 | 通过（`index.ts:248`、`index.ts:254` 两处调用点在上一轮已端到端验过，本轮未动） |

## 五、新引入的风险

### 5.1 `syncs.clear()` 会丢「同分支只跑一条」的去重（有证据，次级）

`SearchFlow.startIndexing()` 用 `this.syncs.has(key)` 去重（`search-flow.ts:178-202`），而 `syncs` 里放的是**正在跑的 job**。`clear()` 只丢记忆、不停 job，于是清理之后同一 `repoId|gitUrl|branch` 的再次检索会**再开一条 90 秒的 `/sync`**：

```
$ CS_ROOT=/tmp/cs-final node --experimental-strip-types /tmp/cs-probe-r2-sync.mjs
1) 第一次检索 → status=indexing syncStarted=true | 后台 /sync 条数=1
2) reset 后同一目标再检索 → status=indexing syncStarted=true | 后台 /sync 条数=2（>1 即同分支跑了两条）
3) 旧 job 失败后（新 job 仍挂起、节点仍回 INDEX_PENDING）再检索 → status=error reason=SERVICE_FAULT
   文案 = 上一次后台索引失败（SERVICE_FAULT），60 秒内不再自动重开；…
   后台 /sync 条数 = 2 （没再新增 = 失败记忆把后续调用挡住了）

$ CS_ROOT=/tmp/cs-revert …（清 syncs 之前的行为）
2) reset 后同一目标再检索 → status=indexing syncStarted=false | 后台 /sync 条数=1
```

- **触发条件窄**：`key` 里带 `repoId`，真换节点后这个 key 不可能再次出现，所以只有「`reset:true` 落回同一地址」或「A→B→A 快速切回」这类同 key 场景才会重复。注意 `index.ts:222` 对「传了 `nodeUrl` 但等于当前地址」是早退的，只有 `reset` 分支（`index.ts:238-250`）不比较地址是否真的变了——**这是唯一能稳定命中的入口**。
- **影响**：节点上对同一分支并发两条 `/sync`（AGENTS §5「同一分支只跑一条」的约束在换节点那一刻被放宽）；旧 job 迟到失败时还会 `syncs.set(key, …)` 覆盖新 job 的记录（`search-flow.ts:191-198`），使新 job 成功时 `get(key)?.job === job` 不成立而不被摘除，于是最长 60 秒内该目标可能收到一次假的「上一次后台索引失败」。
- **判断**：与上一轮 8.1（`CatalogCache.clear()` 挡不住在途 pending）同一类「clear 对在途工作非单调」，量级更小（只多一条后台请求 + 最长 60 秒文案）。**不构成阻塞**，登记即可；要收口就在 `clear()` 配一个 generation 计数，或 `reset` 分支先比较目标地址是否真的变化。

### 5.2 `pages.clear()` 会不会连带清掉当前有效页面之外的东西（核过、无）

- `pages` 只有一份实例（`code-tool.ts:57` 创建，`code-tool.ts:78` 传给 `SearchFlow`），`SearchPageStore` 内部只有一个 `TtlMap<PageEntry>`，`clear()` 就一句 `this.entries.clear()`——**没有第二份状态可连带**。
- 全仓引用点只有 4 处（`search-page.ts` 定义、`search-flow.ts` 的 `create`/`read`、`code-tool.ts` 的 `clear`），没有别处读 `pages`。
- 并发安全上没风险：`pages.read()` 到 `toMatches()` 之间**没有 await**（`search-flow.ts:213-230`），`resetNodeState()` 也是同步段，不存在读到一半被清掉的半状态；另一个会话的在途 `code({cursor})` 最坏就是拿到 `expired`，而这正是换节点后应有的答案。
- 没有动 `PAGE_TTL_MS` / `PAGE_LIMIT` / 页令牌格式（`limits.ts` 空 diff）。

### 5.3 残留窗口：在途 `/search` 迟到返回后，仍会把旧节点的页令牌写回 `pages`（次级，登记）

清理是「先清、后到」，所以换节点**之前**发出、换节点**之后**才 resolve 的那次 `/search` 会在 `search-flow.ts:134-138` 重新 `pages.create(...)`，用旧记录里的 `repoId` 造页令牌 + 在 `results` 里补一批 `f_`（`results` 同样刚被清空）。探针（`/tmp/cs-probe-r2-race.mjs`）：

```
1) 换节点发生在 /search 在途时：resetNodeState() 已执行
2) 在途 /search 迟到返回 → status=ready 窗口=20 cursor=q_3a9b4da0（这个 cursor 属于旧节点）
3) 用这个 cursor 续页 → status=ready 派生 ref=5
4) 派生 ref 打开 → status=error | 发往=new repoId 前 4 位=aaaa（新节点是 bbbb）
```

- **触发条件**：`code` 有一次 `/search` 在途（最长 65 秒）**同时** `code_server` 换地址（`code` 声明并发安全、`code_server` 是另一个工具，两者可并发），且模型随后用那次回的 `more.cursor` 续页。
- **与上一轮的关系**：这正是上一轮 8.1 那条 `CatalogCache` pending 竞态的同构版本（当时判「概率很低、不阻塞」），只是这次落在 `pages`/`results` 上。判定标准我保持一致：需要一次并发窗口而不是「上下文里留个旧 cursor」，**不重开 CS-01**。
- 要彻底收口：给 `SearchPageStore`/`ResultStore` 的写入加 generation（`clear()` 递增，`create()`/`put()` 比对发起时的 generation）。属加固，不是本轮判据。

### 5.4 文案口径（一句话，非缺陷）

旧 cursor 现在回 `expired` + 「续页令牌已过期。」，实际原因是「节点换了」，`next`（「重新传 repo 和 query 检索」）是对的；`docs` 与模型侧都不需要改，仅提示将来若想区分可在 `code-tool.ts:283-291` 分支里换一句 `message`。

## 六、本轮的 NOT_RUN 与覆盖缺口

| 项 | 状态 | 说明 |
|---|---|---|
| 真实 Zoekt 节点 | **NOT_RUN** | 沙箱无节点；两套探针用的是本地 HTTP 桩 / 直连 `call` 桩。桩只证明插件侧状态机与装配接线，不证明真实节点契约。 |
| 宿主审批链路真机 | **NOT_RUN** | `ctx.approval` 仍是桩（`allowed-once`）；用户点确认/取消的分支未在真机验。静态可确认：两处 `resetNodeState()` 都在审批通过后（`index.ts:238-255`）。 |
| `syncs.clear()` 的单测 | **缺** | 删掉 `this.search.resetNodeState()` 后 241/241 全绿（消融变体 2）。建议补一条「换节点后同一目标的失败记忆不再生效」，或明确它是纯防御性清理、不写用例。 |
| 5.3 那条并发热路径的单测 | **缺** | 现有 `node-reset.test.mjs` 全部是「先换节点、再调用」，不含在途 `/search`；本轮没要求，登记。 |
| perf 定版 | 本轮一次采样全过 | `rankRepos 4.12 ms`、`rankBranches 5.49 ms`（预算 12 / 20 ms）。上一轮记的抖动结论不变，仍不宜宣布性能定版。 |

## 七、结论

**CS-01：已消解。**

四条依据：①增量边界干净，只多 2 个 `clear()`/`resetNodeState()` 与 1 条用例，上一轮点名不做的三项（`catalog-cache` pending、`branch-stage` 别名、`readRepoList` 三态）以及 `limits.ts`、状态词、版本号都没碰；②新用例在「只回退三份 src」的副本里稳定变红（`'ready' !== 'expired'`），且消融证明它钉在 `pages.clear()` 上，不是恒绿也不是靠别的清理顺手带绿；③我自己的两套探针（直连 + 真实 `apply` 装配）在真实 `code_server` 换地址路径上都拿到 `expired` + 新节点 `/open` 计数 0，负对照能复现旧破口；④我复跑 `npm test` **241 / 241 pass / 0 fail**、`npm run verify` 退出码 **0**，与自报一致。

新引入的风险核过：`pages.clear()` 无连带（单实例、无第二份状态、读路径无 await）；`syncs.clear()` 会在「reset 落回同一地址」这一窄口上丢掉「同分支只跑一条」（实测后台 `/sync` 1→2），并可能造成最长 60 秒的假失败文案——与上一轮 8.1 同类，**登记不阻塞**。另登记两条残留：在途 `/search` 迟到返回会把旧页令牌写回 `pages`（需要并发窗口），以及 `syncs.clear()` 没有单测覆盖。

**要不要再退回给架构 A：不需要。** 若要追加工作，只建议在下一轮非阻塞批次里做两件小事：给 `SearchPageStore`/`ResultStore` 加 generation 收口 5.3，以及给 `syncs.clear()` 补一条用例；不要为这两件重开 CS-01。

**CS-01 现在可以关闭。**
