# 复验：api-workbench 第二批（AW 新-01、AW-05、AW-03、AW-04）

- 复验人：架构治理师 A（只读复验，未改任何仓库文件、未 commit、未建分支）
- 对象仓库：`/workspace/dsh-api-workbench-eeqwaq37`，基线提交 `25df546`，改动未提交
- 判据：`评审/第二批派工-待门禁-2026-12-16.md` 第二节第 1、2、8、9 条（第 9 条按"只改描述、不做真翻页"口径）
- 方式：`/tmp` 副本 `npm ci && npm test` + 自造探针（`/tmp/probes/*.mjs`，只读引用副本 src）
- 真实宿主与四源实连：**NOT_RUN**（单测变绿不改写这一条）

## 0. 四条结论

| 编号 | 结论 |
|---|---|
| AW 新-01 `dropped` 过度上报 | **已消解** |
| AW-05 取消选中环境被复活 | **已消解**（另登记 2 项边界，均不阻塞） |
| AW-03 第二页起 `truncated` 恒 true | **已消解**（另登记 1 项既有缺陷） |
| AW-04 目录模式忽略 limit/offset | **已消解**（按"只改描述"口径验收） |

## 1. 我自己复跑的数字

| 对象 | tests | pass | fail |
|---|---|---|---|
| `/tmp/awverify`（工作区副本，含本轮 11 条新用例） | 490 | **490** | **0** |
| `/tmp/awverify-head`（HEAD 版 5 个 src 文件 + 本轮测试，红基线） | 490 | 482 | 8 |

```
（HEAD 红基线，逐条点名）
not ok 110 - a salvaged AI-created subfolder is not reported as dropped and needs no backup
not ok 111 - a truly dropped AI request next to a salvaged subfolder is still reported and backed up
not ok 112 - an unwritable disk does not reject a lossless salvage merge
not ok 211 - an explicit null selectedEnvironmentId clears the selection instead of reviving the host value
not ok 213 - an in-sync push that omits selectedEnvironmentId keeps the host selection
not ok 428 - an env push with an explicit null selectedEnvironmentId clears the host selection
not ok 449 - catalog_search catalog mode states the 60-collection cap instead of implying paging
not ok 461 - catalog_search reports truncated only while a next page exists
```

- 本轮新增用例共 **11 条**，其中 8 条在 HEAD 上红（上表），另 3 条在 HEAD 上本来就绿：
  `a push that omits selectedEnvironmentId keeps the host selection`（合并路径靠 `theirs.selectedEnvironmentId ?? ours` 的 `??` 巧合）、`an in-sync push with an explicit null …`（HEAD 非合并路径本来就认 null）、`an env push without selectedEnvironmentId keeps the host selection`（同 `??` 巧合）。这三条锁的是既有正确行为，不是改缺陷断言。
- `npm run typecheck` → EXIT 0（host + client 两份 tsconfig）。
- `npm run build` → EXIT 0，`[check-build] OK: Host activation/release, React render, ModuleLoader client (2 baseline requests), source maps, isolated package closure`。
- 与修改人自报（490/490、typecheck、build）一致。

## 2. diff 边界

```
$ git status --porcelain
 M src/catalog/merge.ts
 M src/core/toolGuide.ts
 M src/env/store.ts
 M src/sync/server.ts
 M src/tools/catalog.ts
 M test/catalog/catalogStore.test.mjs
 M test/env/envStore.test.mjs
 M test/sync/syncRoutes.test.mjs
 M test/tools/tools.test.mjs
```

- 9 个 M 文件与派工/声称完全吻合：`src/client/**`、`src/sync/protocol.ts`（协议字段名）、`src/catalog/schema.ts`、`src/env/*schema*`、`package.json`（版本号）**均未出现在改动里** → 无越界。
- `src/catalog/store.ts`（备份触发点 `:709-713`）确实**一字未动**（不在 M 列表），符合"只让它别被误触发"的要求。
- 存储格式未变：`merge.ts` 未改 `CatalogCollection` 结构，`env/store.ts` 未改 `EnvFile` 字段（`schemaVersion: 1` 原样），`replaceAll` 的入参/回包结构未变。

## 3. 必盯事项 1：AW 新-01 的跳过条件是否过头

跳过判据 `!before && !context.base.has(collectionKey(collection))` 与 `salvageCreatedCollections:175` 的救活判据**逐字相同**（同一层、同一 `baseIndex`/`context.base`、同一 key）。因此"跳过集 = 救活集"，逻辑上不会把真丢一起跳过。实测（`/tmp/probes/merge.probe.mjs`，纯 `mergeTree` + store 两级）：

```
[S1 纯救活（期望 dropped=[]）]
  dropped      = []
  survivedRefs = ["req_keep"]
  tree         = ["AIChild"]
  静默丢失(AI 资产真丢未报) = []
  误报(报了但其实还在) = []

[S2 根级混排（被救活的新文件夹 + 根上真丢的 AI 新增请求）]
  dropped      = ["req_lost"]
  survivedRefs = ["req_keep"]
  tree         = ["AIChild"]

[S3 深层混排（新文件夹在更深一层，同级还有 AI 改过的 base 请求）]
  dropped      = ["req_deep_base"]
  survivedRefs = ["req_deep_ai"]
  tree         = ["DeepNew"]

[S4 人只删更下层（AI 新建的深层文件夹本身）]
  dropped      = []
  survivedRefs = ["req_deep_ai"]
  tree         = ["P"]

[S5 真丢（父集合根部的 AI 新增，无子树可救）]
  dropped      = ["req_ai_only"]
  survivedRefs = []
  tree         = []

[S6 删中间层（A 在 base 里，A 下挂 AI 新建 New，A 自身请求被 AI 改过）]
  dropped=["req_a"] 结果树=["P(New)"] 存活ref=["req_n"]

[S7 救活子树含 AI 请求 + A 上新增 AI 请求]
  dropped=["req_a_new"] 结果树=["P(New)"] 存活ref=["req_n"]
```

- ① 混合场景（"新建子树里既有被救活的、也有真被人删掉的"）：S2/S3/S6/S7 均只报**在删除层级上真正没救活**的 AI 资产，被救活子树里的请求一个不漏地存活且不报。另加了两条不变量（S1–S7 全过）：**AI 资产（base 里没有或内容被 AI 改过）不许静默丢失**、**报出来的 ref 必须真的不在结果树里**（不许误报）。
- ② 磁盘只读：
```
[P1 只读盘 + 无真实丢失]
  ok=true dropped=[] backupCalls=0 backupsOnDisk=0 tree=["AIChild"]
[P2 只读盘 + 有真实丢失]
  errorCode=CATALOG_BACKUP_FAILED backupCalls=1 dropped=undefined backupsOnDisk=0
[P3 混合场景 备份落地]
  ok=true merged=true dropped=["req_mxp0qk0n_…"] backups=["catalog.backup.1797358320599.lki9rh.json"] tree=["AIChild"]
```
  无真丢时 0 次写盘、合并成功；有真丢时仍按原约束 `CATALOG_BACKUP_FAILED` 整次失败（安全底线没被削弱）。
- 已知边界（不改判、登记）：若某集合 key 在 `context.base` 里存在但**不在本层**（同级搬移后的残留），它既不救活也不跳过，其下 AI 请求会计入 `dropped` → 方向是**多报**（多一份备份），且与本轮改动前一致。

**结论：已消解。**

## 4. 必盯事项 2：AW-05 三态是否全线一致

三处 × 三态（另加"带字符串但环境不存在"）实测。store 层：

```
=== 9(+1) 组三态矩阵（store 层） ===
  merge         | absent | merged=true  | snapshot="env_a"              | selected=["env_a"] | 广播="env_a"
  merge         | null   | merged=true  | snapshot=null                 | selected=[]        | 广播=null
  merge         | valid  | merged=true  | snapshot="env_b"              | selected=["env_b"] | 广播="env_b"
  merge         | ghost  | merged=true  | snapshot="env_a"              | selected=["env_a"] | 广播="env_a"
  same-revision | absent | merged=false | snapshot="env_a"              | selected=["env_a"] | 广播="env_a"
  same-revision | null   | merged=false | snapshot=null                 | selected=[]        | 广播=null
  same-revision | valid  | merged=false | snapshot="env_b"              | selected=["env_b"] | 广播="env_b"
  same-revision | ghost  | merged=false | snapshot="env_does_not_exist" | selected=[]        | 广播="env_does_not_exist"
```

`/sync/env/push` 层（每组独立起监听器，真 HTTP）：

```
  merge         | absent | http=200 | 回包merged=true  | snapshot="env_a" | 广播="env_a"
  merge         | null   | http=200 | 回包merged=true  | snapshot=null    | 广播=null
  merge         | valid  | http=200 | 回包merged=true  | snapshot="env_b" | 广播="env_b"
  merge         | ghost  | http=200 | 回包merged=true  | snapshot="env_a" | 广播="env_a"
  same-revision | absent | http=200 | 回包merged=false | snapshot="env_a" | 广播="env_a"
  same-revision | null   | http=200 | 回包merged=false | snapshot=null    | 广播=null
  same-revision | valid  | http=200 | 回包merged=false | snapshot="env_b" | 广播="env_b"
  same-revision | ghost  | http=200 | 回包merged=false | snapshot="env_does_not_exist" | 广播="env_does_not_exist"
```

HEAD 同套探针（对照，证明修的就是这两处）：

```
  merge         | null   | snapshot="env_a"   ← 取消选中被 Host 旧值复活（缺陷）
  same-revision | absent | snapshot=null      ← 常态 push 把人的选择清空（缺陷）
```

- 九组（absent / null / 带合法字符串）× 三处：**全部一致**——absent 保留 Host 当前选中、null 保持未选中、合法字符串生效；且 `snapshot()` 与 `APPLY_ENV` 广播值始终同源（`emit` 复用 `recordSnapshot()` 副本），三处都不出现"快照 null、广播 env_a"这种撕裂。
- 「带字符串但该环境不存在」：合并路径归一成 `environments[0]`（`env_a`），非合并路径原样保留 `env_does_not_exist`。两路**不一致**，但 HEAD 同输入同表现（`merge→env_a`、`same-revision→env_does_not_exist`），属**既有**分叉，不是本轮引入（登记 G1）。
- `lateBootstrap`（`baseRevision=null` 且 Host 已 bootstrapped，页面带 null）：`snapshot="env_a"`，即该路径按"Host 已是真相源"丢弃页面选择；与 HEAD 行为一致（成为 `mergeEnv` 第 4 参传 `this.state.selectedEnvironmentId` 的显式表达），可接受。

**结论：已消解。**

## 5. 必盯事项 3：AW-05 有无回归

- `mergeEnv` 是 `src/env/store.ts` 内的**私有函数**（未 `export`），全仓调用点只有 2 处，均已带第 4 参：
  - `:543` lateBootstrap → `mergeEnv(emptyFile(), incoming, this.state, this.state.selectedEnvironmentId)`
  - `:544` 合并路径 → `mergeEnv(base, this.state, incoming, incomingSelection)`
- `EnvPushRequest.selectedEnvironmentId?: string | null`（`src/sync/protocol.ts:67`）未改，**仍允许 `undefined`**；`EnvPushInput.selectedEnvironmentId?: string | null`（`store.ts:107`）同样未改；校验函数 `isEnvPushRequest:110` 未改（`undefined`/`null`/`string` 都放行）。
- 另一处 `replaceAll` 调用方 `src/env/bootstrap.ts:39` 仍显式归一成 `string | null`，首次 bootstrap 走非合并分支，"页面没有选中就把 Host 也置未选中"的既有语义保持。
- 非合并路径的三态与合并路径同口径（`:566-571` vs `mergeEnv:828-837`），`snapshot()/payload()/emit()` 未改。
- 结论：无回归；`mergeEnv` 第 4 参不构成对外契约变更。

## 6. 必盯事项 4：AW-04 是否真的只改文案

`git diff src/tools/catalog.ts` 逐行核：只有 `description` 字符串与目录模式两段 `hint` 字符串，外加把 `catalog.listCollections()` 提成局部变量 `listing`（同一调用、同一个 spread，调用次数不变）。`limit`/`offset` 的解析与 `Math.min(SEARCH_MAX_LIMIT, …)` 未变，目录分支仍然**不读** `limit`/`offset`，返回值仍是 `{...listing, hint}`；`src/catalog/store.ts:424-448` 的 `listCollections` 完全没动（文件不在 M 列表）。

真实 `CatalogStore` 61 个顶层集合：

```
description 含「最多列 60 个集合」=true 含「列出所有」=false
默认调用: collections=60 total=61 truncated=true
  hint="这是集合目录：只列了前 60 个（共 61 个），目录模式最多列 60 个且不能翻页，其余请改用关键词搜。"
offset=60: collections=60 total=61 truncated=true 首个="coll_0"
  hint="这是集合目录：只列了前 60 个（共 61 个），目录模式最多列 60 个且不能翻页，其余请改用关键词搜。"
limit=1:   collections=60（limit 仍被忽略）
```

即"要么拿到第 61 条、要么给出明确的超出上限提示，不许静默返回同一批"——选了后者，且 hint 显式说明共 61 个、上限 60、不能翻页，**不静默**。

一致性表述核查：`src/core/prompt.ts` 没有目录模式表述（无需改），`src/core/toolGuide.ts:9` 已同步为"最多列 60 个集合、不能翻页"；`README.md` 无"列出所有集合/可翻页"字样，`:98` 的"`offset` 翻页"指关键词检索（仍成立），可选补一句目录口径（登记 G5）。

**结论：已消解（按"只改描述"口径）。**

## 7. 必盯事项 5：AW-03 的 Team 分支

`/tmp/probes/tools.probe.mjs`：

```
[T1 个人无下一页 + Team 全展示]  hits=3 total=3 truncated=false team={searched:true,total:2,dropped:0} hint=undefined
[T2 个人有下一页 + Team 被切]    hits=20 total=45 truncated=true  team={search:true,total:5,dropped:5,reason:TRUNCATED_BY_LIMIT}
  hint="个人集合还有下一页：用 offset=20 继续；Team 另有 5 条未展示（offset 不覆盖 Team），请用更精确关键词。"
[T3 Team 被切、个人没有下一页]  hits=3 total=5 truncated=true team={searched:true,total:3,dropped:2,reason:TRUNCATED_BY_LIMIT}
  hint="Team 另有 2 条未展示（offset 不覆盖 Team），请用更精确关键词。"
[T4 个人最后一页]              hits=10 total=30 truncated=false team={searched:false,reason:PAGED} hint=undefined
[T6 离线（Team 未检索）个人还有下一页] hits=20 truncated=true hint="还有下一页：用 offset=20 继续。" teamState={searched:true,total:0,dropped:0}
```

- "Team 本页被切掉"用 `teamDropped > 0` 单独判定，T3 证明它**不会**冒出"个人集合还有下一页"；T2 证明个人翻页与 Team 提示并存时 `offset` 只指个人；T4 是 AW-03 的正题：最后一页 `truncated:false` 且无 hint——HEAD 同场景是 `truncated=true` + `用 offset=40 继续`（已实测对照）。
- 既有遗留（HEAD 同值，非本轮引入，登记 G2）：T5（个人 20 条 + Team 3 条同页展示、个人还有下一页）hint 给 `offset=23`，`hits.length` 把 Team 条数也算了进去，正确答案是 20；HEAD 输出完全相同。

**结论：已消解。**

## 8. 断言是否被放宽

```
$ git diff -U0 test/ | grep '^-' | grep -v '^---'
（空）
```

测试 diff **纯新增 11 条**，没有删除或改写过任何既有断言，因此不存在"改缺陷断言让测试变绿"。AW-05 也没有动既有 `repeated env pushes …` / `an env push from an unknown base conflicts` 等回归用例。

## 9. 新引入风险

1. `mergeEnv` 第 4 参：私有函数，无对外契约影响（见第 5 节）。
2. **非合并路径的悬空 id（本轮新出现的边缘态，登记 G3）**：人删掉被选中的环境、且这次 push 不带 `selectedEnvironmentId` → 现在会保留 Host 旧 id（HEAD 是置 null）。探针：
```
=== 悬空 id（非合并路径：人删掉被选中的 A 且不带字段） ===
  ok=true merged=false snapshot.selectedEnvironmentId="env_a" 有selected标记的环境=[] 解析实际值=http://b
=== 悬空 id（合并路径：同一场景） ===
  ok=true merged=true  snapshot.selectedEnvironmentId="env_b" 有selected标记的环境=["env_b"] 解析实际值=http://ai
```
   影响面：`snapshot()` 会回一个已不存在的 id（`env_list` 的环境清单里没有任何 `selected:true`，`valuesFor()` 按既有逻辑回落第一个环境），`APPLY_ENV` 也把这个 ghost id 广播给页面；**不丢数据、不产生错误写入**，且下一带字段的 push 会覆盖。触发需要"页面省略字段"（`docs/architecture/architecture-v0.5-2026-11-27.md:27` 把该字段列为推送内容，说明是兼容性分支）。建议后续一行补：非合并路径保留旧值后，若该 id 不在本次推送的环境里则置 `null`（与 `mergeEnv:833-837` 对齐）。**不阻塞本批。**
3. `''` 归一语义微变（登记 G4）：页面送空串从"合并路径回落第一个环境"变成"未选中"。空串不是合法 id，影响可忽略。

## 10. 登记清单（不阻塞、不属本批返工）

| 编号 | 内容 | 性质 |
|---|---|---|
| G1 | `selectedEnvironmentId` 指向不存在环境时，合并路径回落第一个、非合并路径保留 ghost id | 既有分叉（HEAD 同） |
| G2 | T5：个人 + Team 同页展示时翻页 hint 的 offset 混入 Team 条数 | 既有缺陷（HEAD 同） |
| G3 | 非合并路径在"删掉被选中环境且不带字段"时保留悬空 id | 本轮新边缘态，建议一行对齐 |
| G4 | `''` 由"回落第一个环境"变为"未选中" | 语义微变，影响可忽略 |
| G5 | README 工具表可补一句"目录模式最多 60、不翻页"（可选） | 文档可选 |
| G6 | `context.base` 在别层命中时 `collectChangedTree` 会多报（多一份备份） | 方向安全，与改前一致 |

## 11. 关闭意见

- **四条能否关闭**：能。AW 新-01、AW-05、AW-03、AW-04 均判**已消解**，依据是 diff 边界（9 文件、无越界）+ HEAD 红基线 8 条 + 当前 490/490 + 我自造探针的逐项输出。
- **要不要退回**：**不需要退回**，无阻塞项；四条按"单测 + 静态复验"可进合并，真实宿主与四源实连仍记 **NOT_RUN**。
- **哪些只登记**：G1、G2、G4、G5、G6 只登记（G1/G2 是按既有缺陷排期，不进本批返工）；**G3 建议单独排一条轻量修复**（一行归一化，与 `mergeEnv` 对齐），排在第三批的顺手位，不并入本次四条。
