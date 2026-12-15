# dsh-workset 后端功能 bug 评审（2026-12-16）

评审人：架构治理师 B｜仓：`/workspace/dsh-workset-64cidt0i`（0.2.0，宿主侧约 3.9k 行）｜方式：只读，未改任何文件（`git status` 干净）
计划：`/workspace/dsh-workset-design-verify-n24yvf5v/评审/后端功能评审-计划-2026-12-16.md`
基线：`package.json` 对 `dsh: >=0.3.0-rc.2 <0.4.0`，`node_modules` 里的 `@deepseek-ai/*` 为 0.3.0-rc.2。

## 0. 结论

11 条：严重 2、一般 6、轻微 3，无阻塞项。

主链路「确认方案 → 写 `plugin:workset/plan` 记录 → 系统提示词段 → guard → 记录页派生 → 详情懒加载」读得通：写入口只有一个、同方案短路不重复写、日志按 revision 最大取值、调用与结果按 `callId` 配对、状态优先级与文档一致。没发现丢字段或字段互相覆盖。

两处该优先修：

1. **环境层 guard 读的字段在宿主上不存在**（WS-01）。`execution.environment` 在 0.3.0-rc.2 已改为 `execution.host`，环境层判据恒为 `undefined`：本地方案对远程 host 的调用一律放行，非本地方案一律被拒且理由写错。等于这一层没生效。
2. **模板存储「读」和「写」各自选目录**（WS-04）。写失败回退到用户目录后，刷新仍读项目目录，保存返回成功、模板在页面上消失。

测试执行：先 `npm ci --ignore-scripts`（仓内原本没有 `node_modules`），再 `npm test` → **126 例全部通过**；`npx tsc --noEmit` 无输出。另有 3 个临时脚本（`/tmp/ws-probe/*.mjs`，未入库）复现了 WS-01～WS-05、WS-09、WS-07。注意本机 Node 22.23.4 低于 `engines` 声明，属环境偏差，不影响结论。

| 编号 | 一句话 | 严重度 | 类别 | 证据 |
|---|---|---|---|---|
| WS-01 | 环境层 guard 读 `execution.environment`，宿主只有 `execution.host` | 严重 | 2 结果 / 4 提示 | 已复现 |
| WS-02 | 目标未选子库时，传任意子库都放行 | 一般 | 2 结果 | 已复现 |
| WS-03 | 方案条目没选目标时，实例层完全不核对 | 一般 | 2 结果 | 已复现 |
| WS-04 | 模板 list 与 #mutate 选目录不一致，写失败后模板「保存成功但看不见」 | 严重 | 3 数据 | 已复现 |
| WS-05 | `templates/update`、`templates/delete` 对不存在的 id 回 200 成功 | 一般 | 4 提示 | 已复现 |
| WS-06 | `/step` 缺参变 `0`，回 404「该轮次没有这个步骤」 | 轻微 | 4 提示 | 静态确认 |
| WS-07 | `/round` 指定不存在的 turn 回「进行中、零步骤」的空轮 | 轻微 | 2 结果 | 已复现 |
| WS-08 | `blockCode` 白名单文档与实现不一致 | 一般 | 4 提示 | 静态确认 |
| WS-09 | 子代理会话的调用不受方案约束（也拿不到提示词） | 一般 | 2 结果 | 待验 |
| WS-10 | 同时缺 sessionId 与 body 时回 `invalid-plan` 而非 `session-id-required` | 轻微 | 4 提示 | 静态确认 |
| WS-11 | 单条模板解析失败被静默丢弃，下一次写操作把它永久删掉 | 一般 | 3 数据 | 静态确认 |

## 1. 缺陷

### WS-01 环境层 guard 读 `execution.environment`，宿主 0.3.0-rc.2 的执行对象只有 `execution.host`

- 位置：`src/workset/guard.ts:13-21`（`EnvironmentCarrier` + `environmentOf`，只读 `execution.environment`）；`src/workset/guard.ts:34-44`（`environmentDenial` 的两条分支都依赖它）。
- 依据：宿主 `node_modules/@deepseek-ai/dsh-tools/lib/types/contracts.d.ts:292-310`，`ToolExecution` 只有 `readonly host?: ToolHostTarget`（同文件 `:201-205`，`{ id, cwd? }`），注释写明「undefined for the local host」；运行时装配在 `node_modules/@deepseek-ai/dsh-tools/lib/index.js:339`（`{ host: options.host }`）。整个包搜不到 `environment`。
- 现象：`environmentOf` 恒返回 `undefined`，于是环境层退化成「永远等于本机」。
- 复现（`/tmp/ws-probe/guard.mjs`，`node --experimental-strip-types` 直接 import `src/workset/guard.ts`）：
  1. 方案 `environment.id='local'`，执行对象带 `{ host: { id: 'remote-1' } }` → `ALLOW`。
  2. 同一方案，执行对象带 `{ environment: { id: 'local' } }` → `ENV_MISMATCH`，理由「要求在本机执行，但这次调用被绑定到环境「local」」。
  3. 方案 `environment.id='client:1044603:1'`，执行对象带 `{ host: { id: 'client:1044603:1' } }`（实际就在该 host）→ `ENV_MISMATCH`。
- 实际：本地方案下任何远程 host 的调用都放行；任何非本地方案下，即使调用确实落在该环境，也一律拦下，并告诉用户「实际落在本机」。
- 期望：读 `execution.host?.id`（`undefined` 就等于本机），比较方案 `environment.id`；不一致时才 `ENV_MISMATCH`，理由里要写真实的目标 id。
- 影响：方案绑定的执行环境这一层等于没有。用户确认了「只在本机跑」，AI 仍可把调用派到远程 host 且不会被告知；反过来，用接口或旧记录确认了非本地环境的会话，该会话所有工具调用都会被拒，只能重开本地方案绕。
- 严重程度：严重。证据等级：已复现（含宿主类型与运行时两处证据）。

### WS-02 目标未选子库时，调用传任意子库都放行

- 位置：`src/workset/guard.ts:67-73`（`childArg` 核对只在 `matched.children` 非空时执行；`matched.children === undefined` 直接 `return undefined`）。
- 现象：方案里某目标没选子库（按文档「不传就用该目标的默认库/schema」），代码并不校验「传了就必须是已选项」——注释 `guard.ts:70` 与 `docs/host-contract.md` 的口径都写了这一条。
- 复现（`/tmp/ws-probe/guard.mjs`，插件声明 `instanceArg:'conn'`、`childArg:'schema'`，方案目标 `orders(children=orders)`、`users(无 children)`）：
  1. `{conn:'orders', schema:'prod'}` → `PARAM_MISMATCH`（正确）。
  2. `{conn:'users', schema:'prod'}` → `ALLOW`。
- 实际：在 `users` 连接上可以指定任意 schema，包括方案里没出现过的 `prod`。
- 期望：`matched.children === undefined` 且调用显式传了 `childArg` 时，回 `PARAM_MISMATCH`，提示「目标 users 下没选库，请回工作集确认或按默认库调用」。
- 影响：用户以为方案把实例与库都锁住了，实际只锁了实例；记录页那个调用会被标成「成功」，看不出越界。
- 严重程度：一般。证据等级：已复现。

### WS-03 方案条目没有目标时，实例层完全不核对

- 位置：`src/workset/guard.ts:50-54`（`targets.length === 0` 直接放行）；放行入口在 `src/workset/routes.ts:76-77`（`/confirm` 允许 `targets.length === 0` 的条目原样入库）。
- 现象：`{plugin:'dsh-database'}` 这种「选了插件、没选连接」的条目会被接受，之后该插件的调用不带任何实例约束。
- 复现（`/tmp/ws-probe/guard.mjs` 第 10 条）：方案 `entries:[{plugin:'p'}]`，调用 `{conn:'prod'}` → `ALLOW`。
- 实际：任意连接都能跑；页面上这个插件显示「已在方案中」。
- 期望：要么 `/confirm` 拒绝没有目标的条目（提示「该插件需要选择目标」），要么在 guard 里把「方案未绑定目标」当成未声明处理并明确拒绝。二者选一，不要静默放行。
- 影响：用户按界面理解「这个插件已纳入方案」，实际约束为零；尤其是模板里删除目标后回填的情况（`src/client/templates.ts` 只报 `target-invalid` 提示，仍允许应用）。
- 严重程度：一般。证据等级：已复现。

### WS-04 模板 list 与 #mutate 各自选目录，写失败回退后「保存成功但刷新消失」

- 位置：`src/workset/template-store.ts:236-244`（`list` 自己算 `storage`/`selected`）与 `src/workset/template-store.ts:310-325`（`#mutate` 自己再算一遍，`writeAtomic` 失败就落到用户目录）。
- 现象：两处判定互不通信。`list` 只要「项目文件存在且目录可写」就读项目路径，`#mutate` 在写入项目路径抛错时改写到用户目录并返回 `storage:'user'`。下一次 `list` 又按「项目目录可写」读项目文件，刚保存的模板不在里面。
- 复现（`/tmp/ws-probe/tpl.mjs`，Linux 上用目录占位模拟写入失败；Windows 上对应「文件被占用 / 只读」的 rename 失败）：
  1. 正常 `list` → `save('模板一')` → `list` 能看到。
  2. 把 `<项目>/.dsh/workset/templates.json` 换成一个同名目录（等价于写入失败）。
  3. `save('模板二')` → 返回 `storage: user, templates: ['模板二']`。
  4. 再 `list()` → `storage: project, templates: []`，用户目录里确实躺着一个 `<sha256>.json`。
- 实际：页面提示保存成功，切走再切回模板列表就空了；用户会重复保存，最终项目目录与用户目录各有一份互不可见的模板。
- 期望：目录选择只在一处算（`list` 与 `#mutate` 共用同一个选路结果），`storage` 随结果返回并落进下一次 `list` 的判据；回退到用户目录时要么把项目目录里的模板迁过去，要么在响应里明确「本次保存到用户目录，不随项目迁移」，不能下次又切回项目目录。
- 影响：模板的保存/刷新/再次应用；项目从可写变不可写、或可写但文件被锁时会稳定复现。
- 严重程度：严重（写成功的对象读不到，用户会当成数据丢失）。证据等级：已复现。

### WS-05 `templates/update`、`templates/delete` 对不存在的 id 回 200 成功

- 位置：`src/workset/template-store.ts:273-284`（`map` 里找不到 id 时原样返回）、`src/workset/template-store.ts:291-294`（`filter` 同理）；`src/workset/routes.ts:267-297` 把返回值直接当成功响应。
- 现象：id 不存在时既不报错也不提示，返回的是没变化的列表；`update` 传 `name:''` 时 `optionalText` 变 `undefined`，于是「保留旧名」而不是报「名称不能为空」。
- 复现（`/tmp/ws-probe/tpl.mjs` 的 D/E/F 段）：`update({id:'tpl_not_exist', name:'改名'})` → 原列表；`update({id: 真实id, name:'   '})` → 原名不变、无错误；`remove('tpl_not_exist')` → 原列表。
- 实际：三个操作都回 200，页面按成功提示。
- 期望：id 不存在回 404 或 `template-not-found`；`update` 显式传空 `name` 时回 `template-invalid`「模板名称不能为空」，与 `save` 的口径（`template-store.ts:248-249`）一致。
- 影响：两个页签/两个会话同时改模板时，删除已被删掉的那条会显示成功；用户按提示以为改动了名字，实际没变。
- 严重程度：一般。证据等级：已复现。

### WS-06 `/step` 缺参被当成 0，回 404「该轮次没有这个步骤」

- 位置：`src/workset/routes.ts:203-206`（`Number(url.searchParams.get('turn'))`，缺参时 `get` 返回 `null`，`Number(null) === 0`，通过整数校验）；同文件 `:307-308`（`/header` 的 `seq` 空串被当成 `null`）、`:162-163`（`/round` 的 `turn` 空串被当成 `null`）。
- 现象：`GET /plugins/workset/step?sessionId=x` 不会 400，而是按 turn=0、step=0 去查；查不到就回 `step-not-found`「该轮次没有这个步骤」。
- 复现：`curl '/plugins/workset/step?sessionId=<id>'`；对照 `node -e "console.log(Number(null))"` → `0`。
- 实际：404 `step-not-found`，把「少传参数」说成「这一轮没有这个步骤」。`/header?seq=-5` 与 `/round?turn=-1` 同样不校验下界，分别返回空摘要和空轮次。
- 期望：缺参或负数一律 400（`invalid-turn` / `invalid-step` / `invalid-seq`），与 `docs/host-contract.md:69-75` 一致。
- 影响：页面参数拼错时，排查方向被引向「轮次/步骤不存在」。
- 严重程度：轻微。证据等级：静态确认（`Number(null)=0` 已跑）。

### WS-07 `/round` 指定不存在的 turn 回「进行中、零步骤」的空轮

- 位置：`src/workset/round.ts:151-155`（`target` 取传入值，事件过滤后为空就直接拼一个空视图，`open` 由 `turnEnd === undefined` 决定）。
- 复现（`/tmp/ws-probe/round.mjs`）：日志只有 turn 1，`deriveRound(events, 999)` → `{"turn":999,"open":true,"originEpoch":null,"startedAt":null,"durationMs":null,"steps":[],"totals":{"calls":0,"failed":0,"blocked":0}}`；`turn=-1` 同样。
- 实际：页面拿到 `turn=999 / open=true / 零步骤`，看起来像「这一轮正在进行，还没有调用」。
- 期望：该轮次在日志里没有任何事件时回 404 `turn-not-found`（或 `turn` 置 `null` 并要求重取），不要伪造一个 open 的空轮。
- 影响：下拉里选到被截断/被清理的轮次时，页面停在「进行中」的空视图，看不出是数据缺失。
- 严重程度：轻微。证据等级：已复现。

### WS-08 `blockCode` 白名单文档与实现不一致

- 位置：`docs/host-contract.md:57`（「`blockCode` 只认 `ENV_MISMATCH | INSTANCE_MISMATCH | INSTANCE_UNKNOWN | APPROVAL_DENIED`」）与 `src/workset/round.ts:22-32`（`BLOCK_CODES` 含 `PARAM_MISMATCH`、`PARAM_MISSING`、`APPROVAL_REJECTED/CANCELLED/UNAVAILABLE`）；产出方 `src/workset/guard.ts:73,96` 会发 `PARAM_MISMATCH`。
- 现象：契约文档是旧的四值白名单，实现按 9 个码识别拦截。
- 实际：按文档实现的前端/对端会把 `PARAM_MISMATCH` 的调用算成普通失败，记录页会少一条「被拦下」。
- 期望：把文档改成与 `BLOCK_CODES` 一致，并写清 `name === 'workset'` 时按 `code`、`ApprovalError` 走审批类。
- 影响：只影响按契约接的第二方；仓内客户端不读白名单，所以现在没炸。
- 严重程度：一般。证据等级：静态确认。

### WS-09 子代理会话的调用不受方案约束

- 位置：`src/workset/guard.ts:105-108`（方案按 `execution.agent.session.id` 取）；`src/workset/prompt.ts:92-97`（提示词段也只按当前 `context.session` 渲染）；`src/index.ts:49-54` 的接线同源。
- 现象：方案只写在主会话的日志里，子代理是另一个 session，`planOf` 返回 `undefined` → guard 直接放行，提示词段也是空串。
- 复现（`/tmp/ws-probe/round.mjs` 末两行，`planOf` 只对 `main` 返回方案）：主会话 `{conn:'prod'}` → `INSTANCE_MISMATCH`；子会话同样参数 → `ALLOW`。
- 实际：子代理可以越过环境与实例约束执行，且看不到「不要越过」的提示词。
- 期望：至少明确这是已知边界并写进契约；要堵住的话，按根会话（或 fork 源）解析方案，而非只看当前 agent 的 session id。
- 影响：用了子代理/协作任务的会话，工作集约束在那部分执行上失效。
- 严重程度：一般（触发依赖子代理实际使用，且不改数据）。证据等级：待验（`execution.agent.session` 是子代理自己的会话这一条要在真实宿主上确认；本仓只能证明「按 session id 取方案，取不到就放行」）。

### WS-10 同时缺 sessionId 与 body 时回 `invalid-plan`

- 位置：`src/workset/routes.ts:321-326`（`authorize` 里先 `parseConfirmInput`，再 `sessionById`）。
- 现象：`POST /plugins/workset/confirm` 空 body → 400 `invalid-plan`；文档 `docs/host-contract.md:47` 把 `session-id-required` 列在前面。
- 期望：先校验 `sessionId`，缺了就回 `session-id-required`，便于前端区分「会话丢了」和「方案结构坏」。
- 影响：确认失败时的错误码指向错误方向（用户会去重选方案，实际是会话 id 没带）。
- 严重程度：轻微。证据等级：静态确认。

### WS-11 单条模板解析失败被静默丢弃，下一次写操作把它永久删掉

- 位置：`src/workset/template-store.ts:198-205`（`parseBook` 用 `normalizeTemplate` 过滤，失败条目直接丢，不备份单条）；`src/workset/template-store.ts:310-325`（任意写操作都用过滤后的 book 覆写整份文件）。
- 现象：`normalizeSnapshot` 对字段值只接受 string/number/boolean/字符串数组（`template-store.ts:142-147`），旧版本或手工编辑写进去的对象/`null` 会让整条模板 `normalizeTemplate` 返回 `undefined` 后被 `filter` 掉；用户看到模板少了一条，下一次保存/删除就把「少一条」的列表写回磁盘，只留 `templates.json.bak`（且只在整个文件 JSON 解析失败时才生成，见 `:299-307`）。
- 期望：单条不合法时保留原值并在 `list` 里标出该条不可用（像 `src/client/templates.ts:104-108` 的 `environment-invalid` 那样给提示），写回时原样保留未识别的条目，或在过滤时先整份备份。
- 影响：模板数据在「读—写」一次往返后消失，且没有单条备份可恢复。
- 严重程度：一般（需要外部原因造出不合法条目，本仓自己写出的数据不会触发）。证据等级：静态确认。

## 2. 看过且确认无问题

1. 方案记录的唯一写入口与读取口径：`src/workset/plugin-record.ts:40-42` 只经 `appendPluginRecord` 写入（信封固定 `ignorable:true`）；`src/workset/plan-store.ts:15-40` 按 `revision` 最大、同号取日志靠后者；`src/workset/routes.ts:105-112` 同方案短路不重复落记录。`test/host.test.mjs:296-324`、`:508-517` 覆盖。
2. 轮次配对与状态优先级：`src/workset/round.ts:259-297`（未收口 `running`、步骤或轮次收口后 `interrupted`；`running > has-failed > has-blocked > interrupted > done`）；空步骤被剔除（`:251`）。`test/host.test.mjs:341-419` 覆盖，我另外跑了未收口/收口两种日志。
3. 审批结果映射：`src/workset/call-detail.ts:598-639` 的 `allowed-once/rejected/cancelled/unavailable/pending` 与宿主 `dsh-user-approval` 的 `ApprovalOutcome` 四值一致（`@deepseek-ai/dsh-user-approval/lib/types/types.d.ts:26`），未决时 `waitMs` 用 `now - asked.time`。
4. 工具声明按 seq 重放：`src/workset/declaration-history.ts:96-124` 每个 `request/header` 重置快照、`tool-addition` 取 `headerSeq` 指向的旧头、`tool-removal` 保留 schema 标 `removed`；`test/host.test.mjs:452-474` 覆盖 header 与 addition 两种来源，`removed` 分支读代码无歧义。
5. 确认时的目标与字段校验：`src/workset/routes.ts:51-94`（字段按注册 schema 校验、未知键丢弃、目标与子库必须在当前清单里、失败整单不落）。`test/host.test.mjs:121-152`、`:237-260` 覆盖。
6. 模板写入的原子性：`src/workset/template-store.ts:208-213`（同目录 tmp + rename），读失败不删原文件、`.bak` 留证。

## 3. 未覆盖的模块

- `src/client/**`：本轮不出结论，只用来判断影响面（`record-page.ts:334-357` 按 `recordVisible` 过滤、`templates.ts` 的应用提示）。
- 真实宿主链路：路由 `auth:'required'` 的实际鉴权、`sessions.get` 在重启/分叉后的行为、`attachments.imageHostPath` 的注入、审批与 PTC/交付物事件在真实运行时的载荷（`tool/ptc-dispatch*`、`deliverables/presented`、`workspace/changes` 只在 `dsh-session` 的类型清单里出现，没有 devDependency 包定义形状）。
- guard 在真实 `tools/pre-execute` 管道里的顺序与 `info` 落库形态：只按 `ToolGuardDenial`/`ToolErrorInfo` 类型核对（`contracts.d.ts:489-496`）。
- `template-store` 的 Windows 专属路径：只读文件/被占用时的 `rename` 失败未在 Windows 上跑，WS-04 用 Linux 的目录占位等价复现。
- 旧数据迁移：V3→V4 改名进来的方案记录、旧模板样本没有真实文件可测。
- 多进程/多实例对同一项目目录模板文件的并发写。
- `discover.ts` 的命名空间碰撞（两个插件工具前缀相同）只剩「先到先得」一个结论，未造例。

## 4. 范围外登记（不在本轮修改范围）

- 安全：`call-detail.ts:284-297`、`:425-440` 的脱敏按正则与键名近似匹配，覆盖不全；`:519` 把本地路径拼进 `/api/file` 查询串。
- 性能：`deriveRound` 每次请求全量扫日志，`step-detail`/`call-detail` 内部还有多次 `events.find`；`PlanStore.read` 对无方案会话会全量扫一次再缓存空。
- 工程：`package.json` 的 `engines.node` 与当前 Node 22 不匹配（仅提示）；`round.ts:289` 的 `stepCalls.length === 0` 分支不可达；`round.ts:386-396` 在没有 events 的旧路径上对同一份声明裁了两次（`capDeclaration` 幂等，无副作用）。
