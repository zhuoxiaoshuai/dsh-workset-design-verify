# 复验：workset「`invalidCount` 伴生必填」（B-2 登记项的收口）

- 复验人：架构治理师 B（**只读**：未改仓库代码、未 commit、未建分支、未用 `git stash` / `reset` / `checkout`；临时件只落 `/tmp`）
- 修改人：插件开发工程师 B
- 判据：`评审/复验-workset-客户端-增量-2026-12-16.md` 第三节「非阻塞建议（下一批）：把 `invalidCount` 定为 `invalidIndex` 的伴生必填」、第六节残留登记第 2 条
- 仓库：`/workspace/dsh-workset-64cidt0i`，`HEAD = 71f9c74`（上一批已提交，故 `git show HEAD:` 即本轮改动前的红基线）
- 环境：Linux，Node **v22.23.4**（`engines.node` 要求 `^24.22.3 || >=26.13.1`，与首轮同偏差；`npm run check` 全绿说明该偏差不影响 typecheck / 测试 / 构建 / 规格校验）
- 临时件：`/tmp/probe-invcount.mjs`（必核 1/2/5 变体）、`/tmp/probe-fmt.mjs`（磁盘格式）、`/tmp/redinv`（摘本轮修复的红基线副本）、`/tmp/tscheck`（类型必填验证）、`/tmp/check-out.txt`（`npm run check` 全量输出）

## 结论

**已消解。** 四条必核全部落地，**不退回**。

| 必核 | 结论 | 一句话依据 |
|---|---|---|
| 1 400 真不写盘 + 变体明确 | **通过** | 带 `invalidIndex` 缺 `invalidCount` → **400 `template-invalid`**，文件 `Buffer.compare === 0`，且文件本不存在时 400 后**仍不存在**；`null` / `"1"` / `-1` / `1.5` / `false` / `[]` / `{}` **全部 400**（不落盘），`0` → **404**。**没有**「缺字段当 0 反而删成功」的路径 |
| 2 伴生必填有没有被绕过 | **当前没有** | 生产环境 `removeInvalid` 调用点**唯一**（`routes.ts:312`）；`workset_status` 是唯一宿主工具且只读。store 层 `expected = {}` 仍可选，但只有单测在用，属 store 自身契约，不构成运行时旁路 |
| 3 客户端必带 | **通过** | `list` 已从 `list?` 改为必填，删掉第三参即 **TS2554**；请求体恒有 `invalidCount`（`?? 0`）；`templateList === null` 分支**先提示后 return，不发请求** |
| 4 自己复跑 | **通过** | `npm run check` → `1..156 / pass 156 / fail 0` + `DSH spec conformance OK`，退出码 0；增量恰好 3 源 + 2 测试；`guard.ts` / `template-store.ts` / `package.json` / 磁盘格式未动 |

---

## 一、增量边界（必核 4 之一）

```
$ git status --porcelain
 M docs/code-review.md          ← 另一执行人的未提交改动，不在本项范围，我未触碰
 M docs/conformance-frontend.md
 M docs/design-gap-plan.md
 M docs/ui-conformance.md
 M src/client/plan-page.ts
 M src/client/templates.ts
 M src/workset/routes.ts
 M test/template-routes.test.mjs
 M test/templates.test.mjs

$ git diff --numstat -- src test
5   1  src/client/plan-page.ts
6   5  src/client/templates.ts
12  9  src/workset/routes.ts
33  2  test/template-routes.test.mjs
5   3  test/templates.test.mjs

$ git diff --stat -- src/workset/guard.ts src/workset/template-store.ts package.json cordis.patch.yml src/workset/types.ts
（空）
```

- 增量**恰好**是派工说的 3 个源 + 2 个测试文件，`docs/` 那 4 个是另一人的，未被我改动。
- `template-store.ts` 确实**未改**（`HEAD` 里已有 `readExpectationCount` 与 `count` 比对，本轮只是把「可选」改成「HTTP 层必填」）。
- `guard.ts`、`package.json`（仍 `0.2.0`）、`cordis.patch.yml`、`types.ts` 未动；`lib/` 是 `.gitignore` 产物（`git ls-files lib` 为 0 条），`npm run check` 重写了 `lib/` 但不产生版本库改动。
- 三处自报行号与实测一致：`routes.ts:304-316`（注释 304-307、id 退路 308、伴生校验 309-311、`removeInvalid` 312-316）、`client/templates.ts:102-115`、`client/plan-page.ts:659-678`（守卫 662-665）。

## 二、必核 1：400 真的不写盘，且变体行为明确

`/tmp/probe-invcount.mjs` 走**真实路由层**（真实 `readBody` + 真实错误信封 + 真实 `TemplateStore` 落盘），磁盘种子为 `[好模板, 坏(name=null), "not-an-object"]`，坏条目 2 条。

### 2.1 缺伴生字段 → 400 且文件逐字节不变

```
【1】缺 invalidCount（只带 index+reason） → 400 template-invalid | 按位置删除不可用模板时必须同时传 invalidCount（读取到的不可用条目总数）。
   文件逐字节不变: true
【1】缺 invalidCount（只带 invalidIndex） → 400 template-invalid | （同上）
   文件逐字节不变: true
【3】起点文件存在: false
【3】缺 invalidCount → 400 template-invalid | 文件存在（400 后）: false
```

- `Buffer.compare(提交前, 提交后) === 0`；**且**「文件本来不存在」时 400 之后依然不存在 —— 说明 400 分支连 `#mutate` 都没进（更不存在 `writeAtomic`）。校验点 `routes.ts:309-311` 在调用 store 之前，天然不落盘。
- 错误码与文案符合派工：`400` / `template-invalid` / 消息含 `invalidCount`。
- 一点结构性观察（非问题）：`handle` 里抛的 `RouteError(400, 'template-invalid', …)` 会被同一 `try` 的 `catch` 接住、经 `templateRouteError` 再包一层；因为「非 notfound 一律映射 400 `template-invalid`」，最终码与消息**实测都保住了**。见第六节第 2 条。

### 2.2 变体：`null` / 字符串 / 负数 / 小数 / 其它类型 / `0`

```
【2】invalidCount: null      → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: "1"       → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: -1        → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: 1.5       → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: false     → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: []        → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: {}        → 400 template-invalid | 不可用模板的比对数量无效。 | 文件不变: true
【2】invalidCount: 0（坏条目实际 2 条）→ 404 template-not-found | 第 1 条不可用模板已被改动，为避免删错请重新读取列表。 | 文件不变: true
```

- 行为**明确且是 400**：`null` 不是 `undefined`，过得了路由的 `=== undefined` 守卫，落到 `readExpectationCount`（`template-store.ts:313-319`）的 `typeof !== 'number' || !Number.isInteger || < 0` 判据 → `TypeError` → `templateRouteError` → `400 template-invalid`。负数、字符串、小数、布尔、对象、数组同一条路径。
- **不存在「缺字段被当 0 反而删成功」**：`0` 是唯一被当作合法整数的「退化值」，但它与真实 `broken.length` 比对（`template-store.ts:440`）；只要文件里还有任何坏条目就会 404。文件里**没有**坏条目时 `0` 也走 404（`broken[position] === undefined` → `invalidNotFound`）。两条路都删不掉东西。
- 另外核了「`id` 与 `invalidIndex` 同时给」：

```
【4】id + invalidIndex 且缺 count → 400 template-invalid | 文件不变: true
【4】tpl_broken 仍在磁盘: true
```

`invalidIndex` 优先是老约定（`routes.ts:308`），缺伴生字段时**不会**跌回按 id 删 —— 合法请求不可能因为「顺手带了个 `invalidIndex`」而误删可用模板。

### 2.3 正向与过期仍按原语义

```
【4】只给 id → 200（id 退路未变）
【4】id 删后 invalid: [{"index":0,"reason":"模板条目缺少 id 或名称。"},{"index":1,"reason":"模板条目不是对象。"}]
【4】带齐三项 → 200 | invalid: [{"index":0,"reason":"模板条目不是对象。"}] | 磁盘: not-an-object
【5】A 删 → 200 | 磁盘: tpl_ok,not-an-object
【5】B 用旧 count=2 删同一位置 → 404 template-not-found | 文件不变: true
```

伴生字段带齐时正常删；过期总数仍 404 且不落盘 —— 与本轮之前的行为一致，没有回归。

## 三、必核 2：伴生必填有没有被绕过

**生产调用点唯一。** 全仓（排除 `node_modules`、`lib/`）搜 `removeInvalid`：

```
src/workset/routes.ts:312        ← 唯一生产调用点（本次加了前置守卫）
test/template-store.test.mjs:121,129,130,131,159,164,177,203,211,234,237,238,239,243
```

- 没有第二条 HTTP 路由、没有宿主工具、没有内部模块调它：`grep 'deps.templates'` 只命中 `routes.ts`；`defineTool` 只有 `workset_status`（只读）。所以**今天没有旁路**。
- store 层确实仍对 `count` 缺省兼容（`expected: TemplateInvalidExpectation = {}`，`template-store.ts:425`），我实测确认这条退路还在：

```
【6】store.removeInvalid(session, 0) 无 expectation → OK | 磁盘: tpl_ok,not-an-object
```

  且测试在用它（`template-store.test.mjs:121` 起 4 处、`:243` 的 `{ index: 1 }` 无 count）。判断：**这是单测在测 store 自己的契约，不是运行时旁路**——路由层在进入 store 之前已经把 `invalidCount` 变成必填，HTTP 请求没有「不带 count 还能删」的组合（2.2 全部变体已枚举）。
- 残留（不阻塞）：store 的「可选」是将来唯一可能被新内部调用方误用的口子。若要把安全从「路由层契约」升级到「store 层契约」，需要 store 也拒绝缺省 —— 那会改掉 `template-store.test.mjs` 的 5 条既有断言、且超出本轮「最小 bugfix」范围。建议只登记，不在本轮做。

## 四、必核 3：客户端是否必带

### 4.1 签名已无法省略 `list`

```
$ # 在 /tmp/tscheck（当前源码副本）把第三参删掉
$ npx tsc --noEmit --pretty false
src/client/plan-page.ts(670,29): error TS2554: Expected 3-4 arguments, but got 2.
```

`list: Pick<TemplateList, 'invalid'>`（`client/templates.ts:105`）不再是 `list?`，调用侧省略直接 TS2554。唯一调用点是 `plan-page.ts:670`。

请求体恒带伴生字段（`client/templates.ts:112`）：`invalidCount: list.invalid?.length ?? 0`。注意 `TemplateList.invalid` 本身是可选字段（`client/templates.ts:40`），所以 `?? 0` 有意义：万一调用方传了没有 `invalid` 的列表，请求会带 `invalidCount: 0`，Host 回 **404**（2.2 已测），**不会**变成「按 0 静默删」。

### 4.2 两条路径

| 路径 | 代码 | 行为 |
|---|---|---|
| 列表已读 | `plan-page.ts:666-678` | `window.confirm` → `deleteInvalidTemplate(sessionId, position, templateList)` → 用回包 `setTemplateList` 刷新 |
| 列表为 null | `plan-page.ts:662-665` | 先 `setTemplateError('模板列表尚未读取，请刷新后重试')` 再 `return`，**在 `window.confirm` 之前**，不发任何请求 |

- 错误确实能被看到：`templateError` → `TemplateDialog.error`（`plan-page.ts:901`）→ `template-dialog.ts:40-52` 渲染。
- 静态观察：这条 null 分支实际难以触达 —— 浮层的坏条目行来自同一个 `templateList`（`plan-page.ts:898` `list: templateList`），列表为 null 时没有可点的行。所以它属**纵深防御**，不是主路径；真正的「读到旧列表」情形仍由 Host 的 404 + `invalidChanged` 文案兜住（2.3 `【5】`）。这不影响结论。

## 五、必核 4：我自己复跑 + 反向基线

```
$ cd /workspace/dsh-workset-64cidt0i && npm run check      # exit=0
> tsc --noEmit --pretty false                              # 无输出
1..156
# tests 156  # suites 0  # pass 156  # fail 0  # cancelled 0  # skipped 0  # todo 0
# duration_ms 1678.846923
> node scripts/build.mjs && tsc -p tsconfig.build.json
ℹ target: node24.22.3
✔ Build complete in 62ms / 84ms
DSH spec conformance OK (baseline)
```

- 与自报 **156/156 一致**；相对上一轮复验的 155 为 **+1 条**（`template-routes` 新增「缺 `invalidCount` 回 400」一条，其余为改写既有用例，无删条）。相关文件用例数：`template-routes.test.mjs` 9、`templates.test.mjs` 9、`template-store.test.mjs` 10。
- **反向基线**（`git show HEAD:src/workset/routes.ts`、`git show HEAD:src/client/templates.ts` 覆盖到 `/tmp/redinv`，新测试保留）：

```
not ok  7 - 删除不可用模板：带 invalidIndex 却缺 invalidCount 回 400 template-invalid，不写盘
not ok 17 - 删除不可用模板按 invalid 位置提交，不再要求 id；即使列表里没有这条也要带 invalidCount
# tests 18  # pass 16  # fail 2
```

  两条新断言真的翻向：红基线上「缺伴生字段」是 200 且删成功（就是我上一轮登记的退路口子），修复后才 400。不是「为绿而写」。
- 磁盘格式核验（`/tmp/probe-fmt.mjs`，删一条坏条目）：

```
删坏条目 → 200
删后文件: { "version": 1, "projectKey": ..., "templates": [ … ] }   ← 2 空格缩进
结尾换行: true | 仍含 projectKey: true
```

  写回路径仍是 `writeAtomic`，`template-store.ts` 未改，文件结构（`version` / `projectKey` / `templates`）与缩进、结尾换行都没变，坏条目仍只写 `raw`，**磁盘格式未动**。

## 六、残留登记（不阻塞关闭）

1. **store 层 `expected` 仍可选**（`template-store.ts:425`）：今天只有单测在用，生产唯一入口已被路由层收口。将来若有插件内部代码直接调 `removeInvalid`，仍可绕过「伴生必填」。要不要把契约下沉到 store，建议下一批单独决定（会改 5 条既有 store 断言）。
2. **`templateRouteError` 会把 `handle` 内抛的 `RouteError` 再包一层**：非 `template-not-found` 一律重造为 `400 template-invalid`。今天的 400 分支因此码与消息都对（实测），但这也意味着以后若想在此 handler 抛 409/422 会被压成 400。纯结构性备注，无当前影响。
3. **旧 client bundle 现在会被 400 拒**：这是上一轮建议里已知并接受的代价——旧 bundle 只传 `invalidIndex` 时不再静默按位置删，用户表现为「删不动、需刷新面板重读列表」。可接受（安全性换可用性，且危害方向上收紧）。
4. **`Pick<TemplateList,'invalid'>` 允许 `{}`**（因为 `invalid` 本身可选），此时 count 落成 `0` → Host 404。类型上可再收紧成必填字段，但 `TemplateList.invalid` 在「无坏条目」时本就该缺省，收紧会误伤合法调用，不建议现在改。
5. `plan-page.ts:662` 的 null 守卫在实际交互里难以触达（4.2），属纵深防御；保留无害，仅记录。

## 七、NOT_RUN

| 项 | 说明 |
|---|---|
| 真实页面点击链路 | 沙箱无宿主/无浏览器：`window.confirm`、浮层错误文案的视觉呈现、刷新后重读的交互全部 **NOT_RUN**。路由层用真实 `readBody` + 真实错误信封 + 真实落盘验证；客户端只用类型检查与请求体断言。 |
| 真实 DSH 宿主端到端 | 同上，非真宿主进程。 |
| 「旧 bundle + 新 host」混版实测 | 无发布产物、无缓存样本，**NOT_RUN**；第六节第 3 条是读码 + 桩测试推出的。 |
| Windows `EPERM/EBUSY` 下的 `rename` | 本机 Linux；`writeAtomic` 无重试这一点本批未变，仍挂账。 |

## 八、能不能关

**能关闭（判「已消解」）。** 缺 `invalidCount` 的按位置删现在 400 且逐字节不落盘，`null` / 字符串 / 负数 / 小数 / `0` 等变体全部被明确拒绝，没有「当 0 反而删成功」的口子；生产侧 `removeInvalid` 调用点唯一、外部无旁路；客户端签名已无法省略 `list`、请求体恒带伴生字段、列表未读时只提示不发请求；我自己跑 `npm run check` 得 156/156 且摘本轮修复后两条新断言翻红。**不该退回。**
