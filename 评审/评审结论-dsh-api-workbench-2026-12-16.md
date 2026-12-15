# dsh-api-workbench 后端功能评审结论（2026-12-16）

审的是宿主侧 9.1k 行：`src/sync`、`src/catalog`、`src/env`、`src/exec`、`src/tools`、`src/history` 与根层。
`src/client/*` 不出结论（页面侧同步服务不在本仓，在 Hoppscotch fork 里）。

**结论**：主链路能跑通，没有"打不开、完全不可用"的阻塞项；但有一处静默丢数据（人删集合时连带丢 AI 新建的请求，且不留备份），有一处把正常改请求堵死（同名请求误报 `DUPLICATE_REQUEST`）。合并、删除、审计（history/results）的主干是干净的。

## 汇总

| 编号 | 位置 | 现象 | 严重程度 | 证据 |
|---|---|---|---|---|
| AW-01 | `src/catalog/merge.ts:125-140`、`209-221`、`src/catalog/store.ts:703-708` | 人删集合，集合里 AI 新增的请求静默消失，`dropped` 为空 → 不写备份 | 严重 | 已复现 |
| AW-02 | `src/catalog/store.ts:532-539` | 同名请求并存时，按 `requestRefID` 改任意一条都报 `DUPLICATE_REQUEST`，两条都改不了 | 严重 | 已复现 |
| AW-03 | `src/tools/catalog.ts:122-134` | `catalog_search` 第二页起 `truncated` 恒为 true，一直提示"还有下一页" | 一般 | 已复现（数值） |
| AW-04 | `src/tools/catalog.ts:71-77`、`src/catalog/store.ts:424-448` | 空 `query` 的目录模式忽略 `limit`/`offset`，集合超过 60 个就翻不下去 | 一般 | 静态确认 |
| AW-05 | `src/env/store.ts:812` | 三方合并把页面"取消选中环境"改回 Host 的旧选中，随后 `APPLY_ENV` 又选回旧环境 | 一般 | 已复现 |
| AW-06 | `src/env/store.ts:438-471`、`477-505` | globals 只能由页面推送维护，AI 侧 `env_set`/`env_delete` 写不到也删不掉 | 一般 | 静态确认 |
| AW-07 | `src/index.ts:134-150`、`265-271`、`src/tools/status.ts:68-76` | 回环监听器起不来时 `api_status` 仍说"打开一次 API 页签"，不暴露 `syncBase` 为空 | 一般 | 静态确认 |
| AW-08 | `src/exec/resolve.ts:94-100`、`src/core/toolEnvelope.ts:26` | `<<$guid>>` 等动态预定义变量被当成"未定义变量"，提示让人去 `env_set` 补值 | 一般 | 静态确认 |
| AW-09 | `src/catalog/schema.ts:240-273`、`src/catalog/store.ts:396-397` | 请求没补 `_ref_id`：页面推来的请求缺 ref 时在 Host 里不可寻址 | 轻微 | 待验 |

分布：阻塞 0 / 严重 2 / 一般 5 / 轻微 2（含 1 条待验）。

---

## AW-01 人删集合时，AI 新增在其中的请求静默消失且不留备份

**位置**：`src/catalog/merge.ts:125-140`（`ours` 循环只在"base 里有、且被人改过"时记 `dropped`）、`src/catalog/merge.ts:209-221`（整棵集合被人删的分支）、`src/catalog/store.ts:703-708`（`dropped.length` 为 0 就不备份）。

**现象**：人在页面上删掉一个集合（哪怕只是想换个位置重建），AI 在该集合里新建、Host 尚未合并回页面的请求会被丢掉。因为 `dropped` 为空，`replaceAll` 连 `pre-merge` 备份都不写，事后没有任何本地副本可捞。

**复现**（`/tmp/aw-probe1.mjs`，脚本调用真实 store）：
1. `catalog.replaceAll([Demo{req: keep}], null)` → revision 1。
2. `catalog.saveRequest({collectionRefID:'coll_demo', name:'aiCreated', request:{...}})` → revision 2，AI 新增一条。
3. 页面基于 revision 1 推空树：`catalog.replaceAll([], 1, '2026.8.0')`。

**实际**：返回 `{"ok":true,"revision":3,"merged":true,"dropped":[]}`；树里 `[]`；`catalog.search('aiCreated').total === 0`；`<home>/api-workbench/` 下只有 `catalog.json`，没有 `catalog.backup.*.json`。

**期望**：与 `merge.ts` 自述的"只在 ours 里存在的请求（AI 新增）保留"一致——要么把 AI 新增请求挂到最近的存活层级（`salvageCreatedCollections` 对子集合就是这么做的，但只处理 folders，不处理 requests），要么至少把它记进 `dropped` 让 `store.ts:706` 写一份 `pre-merge` 备份。

**影响**：AI 刚建的接口被人的一次集合删除带走，且不可恢复；`request_delete` 有备份、这条路径没有，取证的完整性与 AGENTS §3.11 不一致。

**证据等级**：已复现。

**严重程度**：严重。若按"数据丢失即阻塞"的严格口径，这条应升为阻塞；这里按"触发前提是人主动删父集合"降一档。修复最小改动：`merge.ts` 的"人删掉的集合"分支里，把 `collectChangedRefs` 换成"凡 ours 里有、not in base 的请求 ref 也计入 dropped"，`store.ts` 那 3 行不用动。

---

## AW-02 同名请求并存时，按 ref 改任意一条都报 DUPLICATE_REQUEST

**位置**：`src/catalog/store.ts:532-539`。冲突判定是"目标集合里存在同名且不是自己"的行，但没有区分"这次调用是否在改名"。

**现象**：同一集合里两条请求同名（Hoppscotch 允许，导入和手建都会出现），`request_save({requestRefID})` 想把其中一条的 endpoint 改掉，也直接抛 `DUPLICATE_REQUEST`。AI 只能改名或删一条才能继续，用户没要求改名。

**复现**（`/tmp/aw-probe2.mjs`）：集合里放两条 `name: 'login'`（`req_a`、`req_b`），然后
- `saveRequest({requestRefID:'req_a', merge:true, request:{endpoint:'http://127.0.0.1:1/a2'}})`
- `saveRequest({requestRefID:'req_b', merge:true, request:{endpoint:'http://127.0.0.1:1/b2'}})`

**实际**：两次都 `DUPLICATE_REQUEST | 目标集合里已有同名请求「login」：换一个名字，或先删掉旧请求。`

**期望**：`nextName === found.request.name`（本次没改名）时不该做重名判定，只有真的改名/换集合才拦。改名撞同名仍应拦（这条正向行为探针里也确认是对的）。

**影响**：`request_save` 的"按 ref 原地更新"在存在同名数据的集合里整体不可用；提示还把原因归到"你起的名重复"，方向错。

**证据等级**：已复现。

**严重程度**：严重（改请求的主流程卡住，绕路是改名或删除）。

---

## AW-03 catalog_search 第二页起 truncated 恒为 true

**位置**：`src/tools/catalog.ts:122-124`（`const truncated = found.truncated || total > hits.length`）、`130-134`（提示按 `truncated` 出"还有下一页"）。

**现象**：`total` 是全量命中数，`hits.length` 是单页条数，第 2 页开始必然 `total > hits.length`，于是每页都标 `truncated:true` 并给"用 offset=X 继续"，而 store 本身已经说没有下一页了。

**复现**（`/tmp/aw-probe1.mjs` 第三段）：30 条命中、`limit=20`。
- 第 1 页：`{hits:20,total:30,truncated:true}`（对）。
- 第 2 页 `offset=20`：store 返回 `{hits:10,total:30,truncated:false}`，工具公式算出 `truncated=true`，hint 变成"还有下一页：用 offset=30 继续"。

**期望**：`truncated` 用 `found.truncated`，或写成 `start + hits.length < total`。

**影响**：模型多翻一页空页、把"已经翻完"误报成"还有"，`total` 与 `truncated` 自相矛盾。

**证据等级**：已复现（store 数值 + 公式）；工具层因缺 `@deepseek-ai/dsh-tools` 未直接跑，公式为静态读取。

**严重程度**：一般。

---

## AW-04 目录模式忽略 limit/offset，超过 60 个集合翻不下去

**位置**：`src/tools/catalog.ts:71-77`（`if (!query) { return { ...catalog.listCollections(), hint } }` 在读 `args.limit`/`args.offset` 之前返回）、`src/catalog/store.ts:424-448`（`listCollections` 写死 `SEARCH_MAX_LIMIT`，没有 offset 参数）。

**现象**：`catalog_search({limit:5})`、`catalog_search({offset:60})` 在空 `query` 下一律返回前 60 个集合，参数被静默忽略；`truncated:true` 时 hint 只说"拿到 collectionRefID/namePath 后再用关键词搜请求"，没说这 60 个之后怎么拿。工具描述写的是"query 省略或为空时列出所有个人集合"。

**复现**：构造 61 个顶层集合后调用 `catalog_search({})` 与 `catalog_search({offset:60})`，两次都返回同样 60 条（`listCollections` 固定窗口）。静态确认：`listCollections()` 签名里没有 offset，工具分支也没有把它传进去。

**期望**：目录模式接受 `limit`/`offset` 并翻页，或把描述改成"最多列 60 个集合，其余用关键词搜"。

**影响**：集合多的人（团队共享机器、导入了很多集合）无法让 AI 枚举完整目录；`limit` 参数在这种模式下失效。

**证据等级**：静态确认。

**严重程度**：一般。

---

## AW-05 合并把"取消选中环境"复活

**位置**：`src/env/store.ts:812`：`const requestedEnvironment = theirs.selectedEnvironmentId ?? ours.selectedEnvironmentId`。

**现象**：页面这次推送 `selectedEnvironmentId: null`（人在页面上取消选中），只要这次走的是三方合并（base 落后于 Host），Host 就用自己的旧选中顶上；合并结果又被 `APPLY_ENV` 广播回页面，页面重新选中旧环境。

**复现**（`/tmp/aw-probe1.mjs` 第二段）：两个环境、页面选中 `env_a` → 交上来；AI 写 `env_b` 的一个变量（envRevision +1）；页面基于旧 envRevision 推 `selectedEnvironmentId: null`。

**实际**：`{"ok":true,"revision":3,"merged":true}`，`env.snapshot().selectedEnvironmentId === 'env_a'`。

**期望**：显式的 `null` 应当被当作"没有选中"，只有字段缺省才回退 Host 的值。整树覆盖分支（`env/store.ts:556-561`）是尊重 `null` 的，两条路径语义不一致。

**影响**：人的一次取消选中被撤销，后续 `<<baseUrl>>` 会按旧环境的变量解析——结果可能指向错环境，而界面上看起来是"我明明取消了"。

**证据等级**：已复现。

**严重程度**：一般。

---

## AW-06 globals 只能看不能用 AI 改

**位置**：`src/env/store.ts:438-471`（`writeVariable` 只往 `environment.variables` / `secrets[environment.id]` 写）、`477-505`（`deleteVariable` 只 `resolveEnvironment`，从不碰 `globals` 与 `secrets['global']`）；工具面 `src/tools/env.ts:68-124`。

**现象**：`env_list` 明确回 `globals`，`valuesFor` 也把 globals 当打底值参与解析；但 `env_set` / `env_set_many` / `env_delete` 只有"环境 + key"两个维度。想让 AI 改或删一个 global 里的变量，没有工具能做到；`env_delete({key})` 打到一个只存在于 globals 的 key 上会回 `NOT_FOUND: 环境「X」里没有变量 key`，方向指向环境。

**期望**：`env_set`/`env_delete` 接受 `environment: "global"` 落 `globals` + `secrets['global']`（`valuesFor` 里已经有 `GLOBAL_KEY` 概念），或在工具描述与错误文案里明确"globals 只能去页面改"。

**影响**：AI 侧环境生命周期不闭环（ADR-0002 的动机之一）；用户把公共变量放 globals 时，只能自己回页面。

**证据等级**：静态确认。

**严重程度**：一般。

---

## AW-07 监听器没起来时，状态提示把人引向页面

**位置**：`src/tools/status.ts:68-76`（`needsBootstrap` → "打开一次 API 页签，页面会把本地集合交上来"）、`src/index.ts:134-150`（`bootstrap` 依赖 `link.isOnline()`）、`src/index.ts:265-271`（启动失败只写 stderr 与 `state.error`）。

**现象**：回环监听器没起来（端口被占、`listen` 失败）时，`connected:false` 且 `needsBootstrap` 一直为 true，`api_status` 默认回包只说"打开 API 页签"。真实原因（`syncBase` 为空、`syncError` 有值）只在 `detail:true` 的 `syncBase` 里露一半，`syncError` 完全不出现在工具回包中。人照着提示反复开页签，永远 bootstrap 不上。

**期望**：`connected:false` 且 `syncBase === ''` 时给一条明确的"Host 同步监听器没启动（端口占用？）"提示，或把 `syncError` 放进默认回包。

**影响**：首装/换端口后的排查方向被带偏（面板能看到 `syncError`，AI 与人对话时看不到）。

**证据等级**：静态确认。

**严重程度**：一般。

---

## AW-08 动态预定义变量被当成"未定义变量"

**位置**：`src/exec/resolve.ts:94-100`（`DYNAMIC_VARIABLES` 命中时也 `unresolved.add(key)`，与真缺值混在一起）、`src/core/toolEnvelope.ts:26`（`UNRESOLVED_VARIABLES` 的说明："用 env_set 写进 Host，或在 overrides 里直接给值"）。

**现象**：`<<$guid>>`、`<<$timestamp>>` 这类 Hoppscotch 动态变量，Host 解析不了是设计（应当回退页面）。但两种情况会变成误导：
1. 页面离线时 `run.ts:378-387` 把它们列进 `missing`，回包是"Host 解析不了这条请求：未定义：$guid"，配的 instruction 让人用 `env_set` 补——`$guid` 补不出来。
2. 内联 `request` 走 `normalizeInlineRequest`（`src/core/normalize.ts:100-105`），直接抛 `UNRESOLVED_VARIABLES`，同样把动态变量算作缺值。

**期望**：动态变量单独成一条码/提示（"这条依赖页面能力：动态变量 $guid，打开页签或换成固定值"），或至少从 `missing` 里剔除并有单独说明。

**影响**：一次失败之后 AI 会去 `env_set` 写 `$guid`，白折腾一轮；错误码把"能力边界"说成了"数据缺失"。

**证据等级**：静态确认。

**严重程度**：一般（提示误导，主流程不卡死）。

---

## AW-09 请求缺 `_ref_id` 时在 Host 里不可寻址（待验）

**位置**：`src/catalog/schema.ts:240-273`：`sanitizeCollection` 只给**集合**补 `_ref_id`（`collection._ref_id = newRefId('coll')`），`normalizeRequest` 不给请求补；`src/catalog/store.ts:396-397`：`requestRefOf(request)` 为空就直接 `continue`。

**现象**：页面推上来的树里，如果某条请求既没有 `_ref_id` 也没有 `id`，它在 Host 里既不进 `catalog_search` 命中，也无法被 `request_get` / `api_run({from})` 取到——数据在文件里，但对外"不存在"。

**待验原因**：这取决于页面是否无条件给每条请求写 `_ref_id`。页面侧实现不在本仓，无法确认；若页面确实总会写，这条不成立。

**期望**：与集合一致，写入口给缺失 ref 的请求补一个稳定 `_ref_id`（重建即可，反正是新数据），或在 push 时明确拒绝并回报。

**严重程度**：轻微（待验不得当阻塞项）。

---

## 看过且确认无问题的关键路径

1. **命令 id 一对一、迟到回包丢弃、超时清邮箱**：`src/sync/pageLink.ts:195-213`（按 id 匹配、不匹配即丢）、`219-263`（`pending` 先登记再投递，超时/取消走 `fail → drop`）、`387-394`（`drop` 同时清 pending 与各实例邮箱）。`test/sync/pageLink.test.mjs`、`syncRoutes.test.mjs` 全绿。
2. **离线先于等待 / 长轮询可中止 / dispose 清 waiter**：`pageLink.ts:225-227`（`isOnline()` 先判 `PAGE_OFFLINE`）、`396-422`（abort → resolve(null)，标记 `disconnected`）、`298-316`（dispose 清 pending 与 waiter）；`server.ts:278-286` 的 `res.once('close') → abort` + `finally` 摘监听。
3. **单一写入口与广播接线**：`src/catalog/store.ts:768-828`（`mutate` 串行 + 回滚 + `advance` 里 `persist → recordSnapshot → emit`）、`src/sync/server.ts:401-407`（订阅放在 `listen` 成功之后，失败不留订阅）；`src/env/store.ts:670-696` 同构。`pageLink.test.mjs` 与 `syncRoutes.test.mjs:478-521` 的"监听失败不留订阅"用例覆盖了这条。
4. **原子写与坏文件隔离**：`src/store/atomicFile.ts:12-21`（tmp + rename，失败清 tmp）、`39-47`（quarantine）；`src/catalog/store.ts:249-303`、`src/env/store.ts:593-620`（坏 JSON / 结构不符 → 隔离并回空库，不静默覆盖）。
5. **删除先备份、失败即中止、只收 refID**：`src/catalog/store.ts:624-639`（`request_delete`）、`658-675`（`collection_delete`，名称路径在摘除前算好）、`src/env/store.ts:495-501`（`env_delete` 同步清 `secrets[env][key]`）；`server.ts:159-163` / `204-209` 把 `*_BACKUP_FAILED` / `*_WRITE_FAILED` 映射成 503 + 原错误码，页面能读到。
6. **内联 `request` 与 `from` 共用 fail-closed 出口**：`src/core/normalize.ts:94-189`（内联同样做变量替换、auth 应用、`readBody`）、`214-231`（`finalizeResolved`：有 body 必有类型，否则拒发）；`src/tools/run.ts:248-266`、`295-320`（Host 能解析就用 Host，只有页面能力才回退，带 `overrides.auth` 时不回退）。
7. **history 100 条 + `results/<runId>.json` 同寿命**：`src/history/history.ts:240-246`（启动收敛并删孤儿文件）、`251-262`（落盘前按 64KB 截断）、`287-292`（挤出上限的条目连结果文件一起删）、`180-188`（`pruneResults`）。
8. **session cookie jar 不进回执**：`src/exec/runner.ts:192-202`（隐式 cookie 只加在 `sendHeaders`，`attemptHeaders` 不含）、`226-229`（每跳 `onResponse` 抓 Set-Cookie）；`test/exec/cookieJar.test.mjs` 绿。

## 未覆盖模块

- `src/client/*`（`index.tsx` / `HistoryPanel.tsx` / `history.ts`）：按计划不出结论。页面侧同步服务（poll/push、`APPLY_STATE` 落地、`saveContext` 按 ref 重定位）不在本仓，AGENTS §3.4 / §3.8 只能验 Host 侧发出的数据是否够用。
- `src/exec/hostRelayExecutor.ts` 的重定向跨域、TLS、以及 `isPrivateAddress` 的实际网络行为：只读了 body 截断与 redirect 分支，没有真实网络验收。
- `src/auth/authProfiles.ts`：只确认 `rememberAuth → applyAuthRefs` 的调用链与 origin 校验，未覆盖 TTL 边界与多 profile 并发。
- `/relay` 与"人点 Send"的端到端：无页面、无宿主，NOT_RUN。
- 真宿主 + 真 Hoppscotch 页面的多实例同步（standby 收广播、dirty 重推、merged 后等 APPLY）：NOT_RUN。

## 范围外登记

token/CORS/origin 白名单本身、`history_get` 的 `runId` 直接拼路径、`catalog.json` / `env.json` 明文 secret 与目录权限、目标只允许本机/RFC1918（公网接口一律 `HOST_BLOCKED`）——属安全、隐私、部署范畴，只登记，不展开。

## 测试执行

- `npm test`（`node --experimental-strip-types --test`，416 项）：**411 通过，5 失败**。5 条失败全部是 `ERR_MODULE_NOT_FOUND: @deepseek-ai/dsh-tools`（本沙箱没有 `node_modules`），涉及 `authOverrideRun` / `statusCapabilities` / `tool-names` / `tools-parity` / `tools` 五个用例，属环境缺失，不是行为断言失败。sync / catalog / env / exec / history / auth 其余用例全绿。
- 自写探针（`/tmp`，只读调用 `src/` 模块）：`aw-probe1.mjs`（AW-01、AW-03、AW-05）、`aw-probe2.mjs`（AW-02），输出已引用在上文对应条目。
- 未跑：`npm run typecheck`、`npm run build`、真宿主联调——按计划不在本轮范围。
