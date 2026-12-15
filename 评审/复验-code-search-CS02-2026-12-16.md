# 复验：dsh-code-search CS-02 `/open` 未回显 commit 时跳过校验（2026-12-16）

- 复验人：架构治理师 B（只读）
- 修改人：架构治理师 A
- 判据：`评审/第二批派工-待门禁-2026-12-16.md` 第二节第 5 条（CS-02）
- 仓库：`/workspace/dsh-code-search-veoadoq0`（基线 `b2d6bfb`，改动未提交，当前分支 `trae/agent-465656f9420cf913`）
- 环境：Linux，Node v22.23.4，npm 10.9.9；沙箱内无 `rsync`，副本一律 `tar` 管道生成
- 本轮未改仓库任何文件、未 commit、未建分支；临时产物只写 `/tmp`（`cs02-cur` / `cs02-base` / `cs02-red` / `cs02-vac` / `probe-cs02*.mjs` / `probe-parity2.mjs`）

## 结论速览

| 项 | 结论 |
|---|---|
| **CS-02** | **已消解** —— 未回显（缺字段 / 空串 / 纯空白 / 非字符串）一律 `unknown` 且**不带 content**；回显一致 `ok`；回显不一致仍 `unknown` |
| 夹具改动是否掩盖问题 | **不掩盖，可接受** —— 6 行删除全是桩的 `return`，断言行只增不减；反向两组对照证明补 `commit` 是让桩回归真实节点契约 |
| 是否退回 | **不需要**，可直接关闭；仅登记两条非阻塞文案/文档口径残留 |

---

## 一、改动边界（`git status --porcelain` + `git diff --numstat`）

```
 M src/open-flow.ts          16  3
 M test/code-tool.test.mjs   38  5
 M test/open-multi.test.mjs   1  1
 M test/result-budget.test.mjs 1  0
```

无未跟踪文件，`src/limits.ts`、`src/status.ts`、`src/protocol.ts`、`package.json`、`CHANGELOG.md`、`docs/` 全部空 diff（`version` 仍 `0.7.14`，未借机发版），无新增依赖、无格式化噪声；CS 新-01~06 的登记项一个字没动。**边界合格，与声称的「只碰 1 个源文件 + 3 个测试文件」完全一致。**

实现改动逐行核对（`src/open-flow.ts`）：

- `:154-157` 注释：把「完全不回显的按请求窗口接受」改成「只有行号窗口完全不回显时按请求窗口接受」，并把 commit 列为「回显且一致」的必校验项 —— 与实现的判定顺序一致。
- `:178` 抽出 `echoedCommit = typeof data.commit === 'string' ? data.commit.trim() : ''`。
- `:179-190` 新增未回显分支：`unknown` + `why: '节点未回显 commit，无法确认固定版本'` + `next` 指向重新检索/告知升级，**回执对象里没有 `content` / `contentChars` / `startLine` / `endLine`**。
- `:191-201` 原有不一致分支不变（`toLowerCase()` 比较）。
- 顺序：内容非空 → commit 已回显 → commit 一致 → 行号窗口。**commit 校验排在窗口校验之前**，这点后面有实测。

## 二、夹具改动是否掩盖问题（重点）

### 2.1 删了什么

`git diff -U0 test/ | grep '^-'` 只有 6 行，**全是桩的 `return`**：

```
-    if (path === '/open') return {content: 'const count = 1', startLine: input.startLine, endLine: input.endLine}
-    const {tool} = harness({open: () => ({content: 'const count = 1', ...window})})            ×2
-  const {tool} = harness({open: () => ({content: 'const count = 1'})})
-  const {tool} = harness({open: () => ({content: 'const count = 1', startLine: 1, endLine: 60})})
-    if (path === '/open') return {content: `lines ${input.startLine}-${input.endLine}`, ...}
```

一条断言、一个用例都没删。用例数与断言行数：

| 文件 | 用例 基线→当前 | `assert.` 数 基线→当前 |
|---|---|---|
| `test/code-tool.test.mjs` | 37 → 40（+3 条 CS-02 用例） | 151 → 163 |
| `test/open-multi.test.mjs` | 7 → 7 | 48 → 48（只改桩行） |
| `test/result-budget.test.mjs` | 4 → 4 | 14 → 14（只改夹具行） |

### 2.2 两组反向对照（这是判断「擦屁股」还是「对齐契约」的关键）

**对照 A：当前实现 + 旧桩（不补 `commit`）→ 48 条里 11 条红**

```
$ cd /tmp/cs02-vac   # 当前 src + 基线 test
not ok 3  - should open the stored commit without asking for commit or path
not ok 15 - should keep the requested window when the node reports invalid line numbers
not ok 16 - should accept a node that echoes no window at all, at the requested window
not ok 17 - should accept an echoed window inside the requested range
not ok 18 - should reject an echoed window outside the requested range
not ok 40 - refs opens several hits in one call and keeps one bad ref local to its entry
not ok 41 - a ref that expired only marks its own entry in a batch
not ok 43 - before and after shape the requested window and stay inside the node limit
not ok 44 - the default window keeps the historical 20 above and 79 below
not ok 47 - a single open clips long lines and keeps the matched line
not ok 48 - refs batch never exceeds the total character budget
# tests 48 / # pass 37 / # fail 11
```

结论：补 `commit` 不是「把本来该红的变绿」，而是这些用例若**不**补就**必然红**——因为桩代表的是「一个不回显 commit 的节点」，而新策略下这种节点什么都打不开。反过来说，`result-budget` 与 `open-multi` 的两条预算用例**必须**由会回显 commit 的桩驱动，否则它们测的就不是「批量/体积裁剪」，而是「没有正文的空回包」——**补桩恰恰是防止预算测试退化成空跑**，方向与「擦屁股」相反。

**对照 B：基线实现 + 新测试 → 只有 CS-02 那一条红**

```
$ cd /tmp/cs02-red    # 基线 src + 当前 3 个测试文件
not ok 22 - CS-02: content without an echoed commit is not fixed-version evidence
ok 23    - CS-02: an echoed commit matching the request keeps the content
ok 24    - CS-02: an echoed commit differing from the request stays unknown
# tests 51 / # pass 50 / # fail 1
```

结论：补桩后的 `code-tool` / `open-multi` / `result-budget` 在**旧实现上全绿**，说明夹具改动没有夹带任何「只有新实现才满足」的行为，也没有顺手掩盖别的回归；同时新用例在旧实现上确实咬住（红线只有一条，就是本条缺陷本身）。

**对照 C：正常路径零副作用（等价性探针 `/tmp/probe-parity2.mjs`）**

同一份「回显 commit + 回显窗口 / 只回显 commit / 两 ref 批量 / before=2 after=3」桩，分别打到基线 src 与当前 src，回包归一化 ref 后**逐字节相同**，差异只有每次运行随机的 `ref` 与 `taskId`：

```
single:   DIFF at 5799   base ... contentChars:5491,"taskId":"task-20261216-b4cbbafb"  cur ... 同上但 task-20261216-3d2ec034
noWindow: DIFF at 5829   仅 taskId 不同
batch:    DIFF at 11654  仅 taskId 不同
tight:    DIFF at 534    仅 taskId 不同
```

即：新分支只作用于「未回显」场景，`startLine`/`endLine`/`content`/`contentChars`/`truncated` 的正常路径输出一位没变。

### 2.3 既有断言有没有变弱

`test/code-tool.test.mjs` 的 4 条窗口/兼容用例，除桩多一个 `commit: 'b'.repeat(40)` 外，断言逐字未变：

- `:267-277`「节点回显非法行号 → 按请求窗口接受」：仍 `status==='ok'`、`startLine===1`、`endLine===100`。
- `:279-287`「完全不回显行号窗口 → 按请求窗口接受」：仍 `status==='ok'`（带 `'不回显行号是兼容取舍，不是失败'` 的 message）、`1/100`。**AGENTS §3 的兼容路径没被改成漏校验。**
- `:289-297`：回显窗口在请求范围内 → 仍 `ok` + `1/60`。
- `:299-308`：回显窗口越界 → 仍 `unknown` + `/行号窗口/`。注意这条比基线**更严**了：桩现在回显 commit，所以它能通过 commit 关卡、精确打在窗口判定上（旧桩下 `why` 可能来自 commit 分支，正则就失焦了）。

## 三、我自己复跑的数字

`/tmp/cs02-cur` = 工作区 `tar` 副本（排除 `node_modules`/`lib`/`.git`），`npm ci` 全新装（26 包；一条 `EBADENGINE` 告警：`dsh-plugin-kit@0.4.0` 要求 node `^24.22.3`，本机 22.23.4 —— 与本次改动无关，仅记录）：

```
$ npm test
1..244
# tests 244
# pass 244
# fail 0
# cancelled 0 / # skipped 0 / # todo 0
# duration_ms 3382.354355

$ npm run typecheck      → 退出码 0
$ npm run build          → 退出码 0
$ npm run verify         → VERIFY_PIPE_EXIT=0（内含 244/244 + perf:guard 2/2 + pack:check）
```

`/tmp/cs02-base` = `git archive b2d6bfb`（同一份 `node_modules` 软链）：

```
# tests 241 / # pass 241 / # fail 0
```

**241 → 244，正好 +3 条新用例，无删除、无跳过。** 与自报的 244/244、verify 通过一致（数字对得上，不是照抄）。

## 四、五组探针（自写 `/tmp/probe-cs02.mjs`，直连 `CodeTool`，不进仓）

| # | `/open` 桩回什么 | status | 带 content | why |
|---|---|---|---|---|
| 1 | 无 `commit` 字段 | `unknown` | **否** | 节点未回显 commit，无法确认固定版本 |
| 2 | `commit: ''` | `unknown` | **否** | 同上 |
| 3 | `commit: '   '`（纯空白） | `unknown` | **否** | 同上（`trim()` 后为空，**没有绕过新分支**） |
| 4a | `commit` 大小写不同（`'B'×40`） | `ok` | 是 | ——（`toLowerCase()` 比较，hex 大小写不算不一致；既有行为，未变） |
| 4b | `commit` 前后带空白（`'  b×40\n'`） | `ok` | 是 | ——（`trim()` 后一致） |
| 5a | `commit: 'c'×40`（不一致） | `unknown` | **否** | 节点返回的 commit 与请求不一致，不能当作固定版本证据 |
| 5b | `commit: input.commit`（一致） | `ok` | 是 | —— |
| 6a/6b/6c | `commit` 为 `null` / 数字 / 对象（附加） | `unknown` | **否** | 节点未回显 commit，无法确认固定版本 |

原始关键行：

```
{"label":"1 无 commit 字段","status":"unknown","hasContent":false,"why":"节点未回显 commit，无法确认固定版本",...}
{"label":"3 commit 纯空白","status":"unknown","hasContent":false,...}
{"label":"4a commit 大小写不同（其余一致）","status":"ok","hasContent":true,...}
{"label":"5a commit 不一致","status":"unknown","hasContent":false,"why":"节点返回的 commit 与请求不一致，不能当作固定版本证据",...}
{"label":"5b commit 一致","status":"ok","hasContent":true,...}
{"label":"6a commit 为 null","status":"unknown","hasContent":false,...}
```

批量路径（`/tmp/probe-cs02-batch.mjs`，3 条 ref：a 一致 / b 无 commit / c 不一致）：

```
top: ok count: 3 opened: 1
{"path":"src/a.ts","status":"ok","hasContent":true}
{"path":"src/b.ts","status":"unknown","hasContent":false,"why":"节点未回显 commit，无法确认固定版本"}
{"path":"src/c.ts","status":"unknown","hasContent":false,"why":"节点返回的 commit 与请求不一致，不能当作固定版本证据"}
```

逐条隔离正确：坏条目只标自己、不吐正文，好条目照常 `ok`。

## 五、残留（非阻塞，登记不返工）

1. **`README.md:21` 的证据表口径没跟上**：现在只写「内容为空 / commit 不一致 / 回显窗口越界 → `unknown`」，漏了「未回显 commit 也 `unknown`」。判据没要求改 README（最小改动），但口径确实少一条，建议下一批次补半句。
2. **批量路径的顶层文案不一致**：`src/open-flow.ts:145-151` 在 `opened === 0` 时仍回「这批引用都没有可用的内容 / 重新检索后再打开，或告知用户节点异常」，而单条已改成「告知用户升级节点」。三条都因未回显而失败时，模型看到的是「节点异常」而不是「节点该升级」。纯文案，量级极小。
3. **兼容代价（判据已要求写明）**：老节点若一律不回显 commit，修完后单条与批量都从 `ok` 变 `unknown`。这是「证据优先」的取舍；须按派工单原文告知用户升级节点。我未在真实节点上验证（沙箱无 Zoekt）。

## 六、NOT_RUN

| 项 | 状态 | 说明 |
|---|---|---|
| 真实 Zoekt 节点 `/open` 回显行为 | **NOT_RUN** | 沙箱无节点；桩只证明插件侧判定，不证明某版本节点一定回显 commit |
| 真实宿主 / 四源实连 | **NOT_RUN** | 单测与 `verify` 变绿不改写这一条 |

## 七、结论

**CS-02：已消解。** 四条依据：

① 判据三条全覆盖——无 commit → `unknown` 且不返回正文（探针 1/2/3/6，含纯空白与非字符串）、回显一致 → `ok`（5b）、回显不一致 → 仍 `unknown`（5a，未回退）；`next` 指向重新检索并提示升级节点。
② 边界干净：只有 `src/open-flow.ts` +16/−3 与 3 个测试文件，`limits.ts`/状态词/版本号/CS 新-01~06 都没碰。
③ 断言未放宽：6 行删除全是桩 `return`，用例 37→40、断言行 151→163；「不回显行号窗口按请求窗口接受」仍断言 `ok` + `1/100`；「回显窗口越界」那条反而更严。
④ 复跑一致：`npm test` **244/244 pass / 0 fail**、`npm run verify` 退出码 0；基线 241/241 → +3 条，与自报数字吻合。

**能否关闭：可以关闭。夹具改动可接受** —— 6 处都是把桩补成「节点回显 `commit: input.commit`」的真实契约，且我两组对照证明：不补则 11 条必然红（补桩不是替实现擦屁股），补了在旧实现上仍全绿（没有夹带别的行为），正常路径回包与基线逐字节等价（无副作用）。**不需要退回给架构 A**，只在下一批次顺手补 `README.md:21` 那半句口径与批量顶层 `next` 文案即可。
