# 复验：dsh-api-workbench AW-01 / AW-02 返工（2026-12-16）

- 复验人：架构治理师 A（只读，未改仓库文件、未 commit、未建分支）
- 修改人：插件开发工程师 A
- 依据：`评审/严重缺陷返工派工-2026-12-16.md` 验收判据；明细见 `评审/评审结论-dsh-api-workbench-2026-12-16.md` AW-01（第 26-46 行）、AW-02（第 49-67 行）
- 仓库：`/workspace/dsh-api-workbench-eeqwaq37`（改动未提交）
- 环境：Linux，Node **v22.23.4**（低于 `engines.node: >=24`，与首轮评审同一偏差；`npm ci` 有 EBADENGINE 警告，不影响结论）
- 临时产物：`/tmp/aw-verify/`（返工后代码副本）、`/tmp/aw-old/`（`git show HEAD:` 还原的修复前代码，用作对照）

## 结论速览

| 缺陷 | 结论 | 一句话依据 |
|---|---|---|
| AW-01 删集合时 AI 新增请求静默丢、不写备份 | **已消解** | 我自己的独立序列（AI 新增 → 人推空树）实测 `dropped` 含该 ref、`catalog.backup.*.json` 多一份且 `reason: 'pre-merge'`、备份里能读回该请求；同一序列在 HEAD 上 `dropped: []` 且零备份 |
| AW-02 同名请求导致原地保存误报 `DUPLICATE_REQUEST` | **已消解** | 三种「不改名」写法（不传 name / 显式传同名字 / 连 `collectionRefID` 指回自己集合）全部放行且 ref 不变；改名撞别的请求、换集合撞名仍被拒且不留半截改动 |

新增了一个**不在派工单判据内、也不阻塞验收**的副作用：`dropped` 会过度上报（AI 新建的子文件夹被人连父集合一起删时，内容其实被 `salvageCreatedCollections` 救活到根，但 ref 仍被记进 `dropped`），代价是每次多写一份整树备份。详见第 8.1 节，建议登记为一般级/观察项，不要求本轮返工。

---

## 一、diff 边界：合格

```
$ git status --porcelain
 M src/catalog/merge.ts
 M src/catalog/store.ts
 M test/catalog/catalogStore.test.mjs

$ git diff --stat
 src/catalog/merge.ts               |  8 +++-
 src/catalog/store.ts               | 12 +++--
 test/catalog/catalogStore.test.mjs | 92 ++++++++++++++++++++++++++++++++++++++

$ git diff --numstat
6	2	src/catalog/merge.ts
9	3	src/catalog/store.ts
92	0	test/catalog/catalogStore.test.mjs
```

- `src/sync/*`、`src/client/*`、`package.json`（版本号 0.7.25 未动）、`src/tools/*` 全部无 diff —— AW-03/AW-04 与 `/sync` 协议没被顺手改。
- 无新增/删除文件，无格式化噪声，无新依赖。
- 逐块核对：
  - `merge.ts` 只有一个函数体变更（`collectChangedRefs` 的判定行 + 注释重写），没有动 `mergeRequests`、`mergeCollections`、`salvageCreatedCollections`。
  - `store.ts` 全部 9 行新增都落在 `saveRequest` 的按 ref 原地更新分支（`530-539`），`replaceAll`（`703-714`）与 `backup()`（`733-747`）**一字未动**，符合派工单「备份逻辑别动」。
- **边界合格。**

## 二、断言有没有被放宽：没有

`git diff test/catalog/catalogStore.test.mjs` 的 numstat 是 `92 0` —— **零删除行**，即只追加四条用例、没有改既有断言、没有删用例、没有改测试脚手架（`boot/tree/request` 工厂原样）。

新增用例位置与修改人自报一致：

```
883: test('deleting a collection reports AI-created requests as dropped and backs them up', ...)
1013: test('saving by ref updates a request whose name is not unique in the collection', ...)
1040: test('renaming onto another request name is still rejected when duplicates exist', ...)
1062: test('moving a request into a collection that already has its name is still rejected', ...)
```

进一步验证「不是复述实现」：把这四条用例拷进 `/tmp/aw-old`（`merge.ts` / `store.ts` 已还原成 HEAD），结果：

```
not ok 58 - deleting a collection reports AI-created requests as dropped and backs them up
not ok 65 - saving by ref updates a request whose name is not unique in the collection
# tests 72 / # pass 70 / # fail 2
```

两条行为用例在修复前是**真红**的，两条防回归用例（改名撞名、换集合撞名）修复前后都绿 —— 方向正确，不是改断言换绿。

## 三、AW-01 核到链路末端：已消解

### ① 集合被删时 ours 独有的请求是否都进 `dropped`

`merge.ts:79` 由 `if (!before || same(before, request)) return` 改为 `if (before && same(before, request)) return`，两个调用点（`merge.ts:94` 的子树递归、`merge.ts:223` 的整集合被删）同时生效。语义上：只要 ours 里这条请求在 base 里找不到，就计入 —— 即「AI 新增」。

### ② 子文件夹递归是否同样成立

`/tmp/aw-verify/probe3.mjs` 场景①「只删子文件夹，集合还在」：

```
[HEAD][①只删子文件夹] dropped = []                | 备份数 = 0
[修复后][①只删子文件夹] dropped = ["req_mxozxzon_925df132-..."] | 备份数 = 1
```

递归路径（`merge.ts:224 → collectChangedTree → :94`）也吃到这次修改，成立。

### ③ 备份真的落盘（这才是判据）

`store.ts:709-714` 未改：`dropped.length` 非空 → `backup(state.collections, 'pre-merge')` → 失败抛 `CATALOG_BACKUP_FAILED`。实测见第五节，备份里能读回 AI 新增那一条。

### ④ 误报风险（派工单要求写清的「代价」）

- **正常场景不误报**：人只删子文件夹、里面的请求 AI 没动过 → `dropped` 为空、零备份（我的用例 2，修复前后都绿）。因为 base 与 ours 的请求按 `ref:` 对上且 `same()` 相等，`before && same` 提前返回。所以「每次删除都多写一份备份」**不成立**。
- **但有一类过度上报**：见第 8.1 节。

### ⑤ 回执

`dropped` 仍只出现在 `/sync/push` 的 200 响应（`src/sync/server.ts:182`，该文件未改，协议未变），内容是 ref 数组而非名称。要说「看得出丢了哪几条」需要拿 ref 去备份文件里对照。**AI 侧删除走 `collection_delete`（`pre-delete` 备份，回执给数量与 namePath），与本条路径无关，未受影响。**

## 四、我自己复跑的数字

```
$ npm test
1..479
# tests 479
# suites 0
# pass 479
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 3352.085501
```

与修改人自报的 `479/479/0` 完全一致；我这次**没有**遇到 `EAGAIN rmdir` flake（只有一次，单跑用例文件也稳）。

另外三项我也跑了（修改人自报「typecheck、build 通过」，属实）：

```
$ npm run typecheck          → 无输出（tsc host + client 均 0 错）
$ npm run build              → ✔ host Build complete；[check-build] OK: Host activation/release, React render, ModuleLoader client (2 baseline requests), source maps, isolated package closure
$ npm run check:pack         → [check-pack] OK: 7 个文件，白名单无泄漏
```

## 五、我自己写的独立用例（放 `/tmp`，未进仓）

文件：`/tmp/aw-verify/test/zz-independent-verify.test.mjs`（7 条）。只调 `CatalogStore` 的公开方法，按「页面真实调用序列」构造，不引用 `merge.ts` 内部函数。同一份文件也在 `/tmp/aw-old`（HEAD 代码）上跑过做对照。

修复后：

```
[AW-01] dropped = ["req_mxozwayq_446a1656-d8a4-4854-8cfd-0c0fe1dfd3ba"] | backup = catalog.backup.1797356909187.446duj.json | 备份内请求 = ["human-old","ai-new"]
[AW-01-误报检查] dropped = [] | 备份数 = 0
[AW-01-过度上报探测] dropped = ["req_mxozwaz3_000e042d-9b27-4576-bd9e-60f837800a0f"] | AI 子文件夹里的请求是否被救活到根 = true | 备份数 = 1
[AW-02] 三条原地保存均成功，ref 未变
[AW-02] 撞 orders 被拒；改 login-a 放行
[AW-02] 换集合撞名被拒、无半截改动；换到不撞名的集合成功
[AW-02] 同名互不改名：两次都放行

# tests 7 / # pass 7 / # fail 0
```

同一份用例在 HEAD 上：

```
not ok 1 - AW-01 独立：AI 新增 + 人删整个集合 → dropped 含该 ref、落 pre-merge 备份、备份能读回该请求
not ok 4 - AW-02 独立：同名历史数据下，不改名的原地保存成功（含显式传同名字）
not ok 7 - AW-02 独立：同集合两条同名，各自「改名成自己的名字」仍放行
# tests 7 / # pass 4 / # fail 3
```

即：三条断言正好是这次要修的行为，修复前红、修复后绿；其余四条（误报检查 + 反向拒绝）修复前后都绿，说明没有为了变绿把「该拒的」也放开。

序列构造（AW-01 主用例）：
1. `replaceAll([DemoAPI{human-old}], null)` → revision 1（页面随后应用了 1）；
2. `saveRequest({collectionRefID:'coll_DemoAPI', request:{name:'ai-new',...}})` → revision 2；
3. 人删整个集合，页面带旧基线推空树 `replaceAll([], 1)`；
4. 断言 `merged === true`、`dropped` 含 `saveRequest` 返回的 `requestRefID`、`api-workbench/` 下恰好多一份 `catalog.backup.*.json`、其 `reason === 'pre-merge'`、备份 JSON 里 `["human-old","ai-new"]` 两条都在、主树为 `[]`。

## 六、AW-02 边界：已消解（含一个修改人没提的边界）

实现（`store.ts:530-539`）：`currentName = found.request.name.trim()`，`nextName = name || currentName`，`moved = target.collection !== found.collection`，仅 `moved || nextName !== currentName` 时查重。我用 `locateCollection`/`locateRequest` 确认 `target.collection` 与 `found.collection` 是 `state.collections` 里的**同一对象引用**，所以「指回自己集合」不会被误判成 move。

| 情形 | 期望 | 实测 |
|---|---|---|
| 同名历史数据下按 ref 原地保存（不传 name） | 成功、ref 不变 | 成功，`endpoint` 已更新，`name` 仍 `login` |
| 同上但显式传同名字 `name:'login'` | 成功 | 成功（AI 整份回写时常见） |
| 同上且显式传 `collectionRefID` 指回自己集合 | 成功（不能被当成换集合） | 成功 |
| 改名撞到**别的**请求（`login → orders`） | `DUPLICATE_REQUEST` | 拒绝，`code` 正确 |
| 改名成没人用的新名（`login → login-a`） | 成功 | 成功 |
| 换集合撞名（A 的 `login` 移进已有 `login` 的 B） | `DUPLICATE_REQUEST` 且不留半截改动 | 拒绝；`snapshot()` 前后一致 `[['login'],['login']]` |
| 换到不撞名的集合 | 成功 | 成功，源集合少一条、目标集合多一条 |
| **同集合两条同名，各自「改名成自己的名字」（等于没改）** | 放行 | **两次都放行**，两条互不影响 |

修改人把「换集合撞名」也保留为拒绝，比派工单「只按改名」更保守 —— 我认同：换集合时请求会落进新集合的命名空间，与新集合的同名行并存会让页面 tab 的 `saveContext` 和 `catalog_search` 命中歧义，且派工单的判据是「改名撞到**别的**请求仍报」，换集合属同类。这条不构成回退。

## 七、NOT_RUN 复核

| 项 | 修改人自报 | 我的核对 | 结论 |
|---|---|---|---|
| 真实宿主（四源实连、`api_status` 实际字段） | 未声称通过 | 本轮沙箱无宿主实例，只能读代码 | **NOT_RUN**（属实，未被写成通过） |
| 页面侧 `/sync` 展示（`dropped` 是否弹提示、显示成什么） | 未声称通过 | 页面源码不在本仓（`vendor/` 只有 plugin-kit 包，Hoppscotch 源码在 `G:\project\...`），本仓 grep 不到 `dropped` 的消费方 | **NOT_RUN**（属实） |
| `check:pack` | 未提 | 我在 `/tmp` 副本实际跑了：`[check-pack] OK: 7 个文件，白名单无泄漏` | 我这边**通过**（比自报更完整） |
| `typecheck` / `build`（含 `check-build`） | 声称通过 | 实际跑过，通过 | 属实 |

未发现把 NOT_RUN 写成通过的情况。

## 八、发现的副作用（不阻塞，建议登记）

### 8.1 `dropped` 过度上报：AI 新建的子文件夹被「救活」后仍被报成丢弃

- **位置**：`src/catalog/merge.ts:79`（`before` 缺失一律计入）+ `src/catalog/merge.ts:225`（`salvageCreatedCollections` 会把 AI 新建的子集合挂到最近的存活层级）。
- **触发**：base 里有集合 DemoAPI；AI 在 DemoAPI 下新建子文件夹并放一条请求；人在页面上把整个 DemoAPI 删掉并按旧基线推送。
- **现象**（`/tmp/aw-verify/probe3.mjs` 场景②，同一脚本 HEAD 对照）：

```
[HEAD][②删父集合+AI新文件夹]   dropped = []        | 内容是否存活 = true | 备份数 = 0
[修复后][②删父集合+AI新文件夹] dropped = ["req_mxozx..."] | 内容是否存活 = true | 备份数 = 1
```

  内容 `true`（真的被挂到根上了，ref 也还有效），但 ref 仍进 `dropped` → 多写一份 `pre-merge` 整树备份；回执把「搬走了」说成「丢了」。修复前这一支是跳过的（`!before → return`），属本次新增的过度上报。
- **影响**：不影响数据正确性（内容在、ref 可用），只影响 ①回执措辞（把搬移报成丢失）②一次多余的整树备份 ③极端情形下多一条新的失败路径 —— 若此刻磁盘只读/已满，`store.ts:713` 会让这次**本来可以成功**的合并整次 503，而修复前它会直接成功。这条需要真实宿主 + 磁盘故障才能触发，证据等级：静态 + 本机复现（场景②）。

### 8.2 备份体积与频率的代价（量化）

- 备份是**整树 JSON**，没有体积上限；裁剪按**份数**（`MAX_BACKUPS = 20`，`pruneBackups` 按文件名排序删最旧），没有按总字节或按天。
- 实测（`/tmp/aw-verify/cost-probe2.mjs`，50 集合 × 20 请求，主文件 896 KB）：

```
[B] dropped = ["req_mxozx..."] | AI 请求是否救活到根 = true | 备份 = [["...9kddd7.json","898KB"]]
[C] 30 次后备份数 = 20 | 每条 KB = [ 898 ]
```

  即上界约 `20 × 主文件大小`（本例 ≈ 18 MB）。更大库实测（`cost-probe.mjs`，200 集合 × 25 请求，`catalog.json` 4 485 KB）：一次 `pre-merge` 备份写 4 485 KB、耗时 224 ms（同步写，在 `transaction` 串行队列里）。
- 需要说清的是：**「AI 改过的请求被连父集合删掉 → 写整树备份」这条代价在修复前就存在**（场景 A：`dropped = 1`、备份 4 485 KB、224 ms）。本次只是把触发面从「AI 改过」扩到「AI 新增」，写盘体积不变、触发次数略增，且 20 份/次的裁剪与 `pruneBackups` 行为没有变。**没有引入量级上的新问题。**

### 8.3 其它（不是本次引入，只登记）

- `dropped` 只收有 ref 的请求（`merge.ts:80-81` `if (ref)`）。页面推上来、既无 `_ref_id` 又无 `id` 的请求若被删，仍不会进 `dropped`。AI 侧 `saveRequest` 一律分配 ref，所以对「AI 新增」这条判据无影响；这条与首轮 AW-09（请求没补 `_ref_id`，轻微/待验）同源，不在本轮范围。

## 九、结论

- **AW-01：已消解。** 判据三条全中 —— 集合被删时 ours 独有的请求进 `dropped`（子树递归同样成立）；`dropped` 非空必落 `pre-merge` 备份且备份失败即中止（`store.ts` 未改，行为保持）；备份文件可读回丢失的请求（我自己的序列验证，不依赖修改人的用例）。回归面：正常「人删未被动过的子文件夹」不误报、不多写备份。
- **AW-02：已消解。** 不改名的三种写法都放行、ref 不变；改名撞别的请求与换集合撞名仍拒且无半截改动；修改人没提的那个边界（同集合两条同名各自改回自己的名字）确认放行。
- **口径与边界**：只碰了 `merge.ts` / `store.ts` / `catalogStore.test.mjs` 三个文件，测试零删除行，未夹带 AW-03/AW-04、`/sync` 协议、`src/client`、版本号。
- **能否关闭**：**可以关闭**。建议把 8.1（`dropped` 过度上报）作为**观察项/一般级**登记到下一批（修法很小：`collectChangedRefs` 的调用点只对「未被 `salvageCreatedCollections` 救活」的子树计入，或在 `merged` 回执里区分 `dropped` 与 `relocated`），**不需要**开发 A 本轮再返工；8.2 的备份体积建议单独作为容量议题（例如按总字节上限裁剪），同样不属于这两条缺陷的范围。
- **遗留 NOT_RUN**：真实宿主联调、页面侧 `/sync` 的 `dropped` 展示。这两项在本轮无法执行，验收结论只覆盖源码层与 `npm` 脚本层。
