# dsh-database 宿主侧功能 bug 评审结论（2026-12-16）

评审人：插件开发工程师 B。范围：`src/host/**`、`src/shared/**`（`src/client` 只在"宿主数据导致页面表现错"时作为影响面标注）。
口径：只看能不能用、结果对不对、数据会不会写错/丢、提示是否误导。安全/隐私/性能/风格/依赖/发版不在本轮，只在末尾登记。

## 0. 结论先说

- 四条主链路（连接、SQL 执行、执行记录、SIT/UAT/PVT 权限分级）整体是通的，权限闸门的写法比预期严谨：AI 写全部收口在 `sql-execution.ts` 的 `authorize`，人工写走 `lane='manual'` 直接下发，浏览器侧不能伪造 AI 身份。没找到"提示只读却真写"的口子。
- 实锤功能缺陷 4 条，全部是"一般/轻微"，没有阻塞项。最值得改的是 DB-01：导入连接的环境标签映射与 README/用户预期不一致，`prod` 和未知标签都落成"未设置"，连带把人工网格编辑与结构维护关掉。
- 线索"同名工具有两套实现"核实结论：定义确实有两份，但生产只注册一份（v1）；v2 六个专属入口是候选实现，`register.ts` 根本没接线。不构成覆盖/行为错乱，但测试里那个"同名工具不得注册两次"的守卫是失效的（DB-04）。
- 测试只跑了不依赖外部服务的纯逻辑用例（33 通过）。其余需要 `node_modules` 的用例全部 NOT_RUN，原因写在 §5。

## 1. 缺陷清单

### DB-01 导入的环境标签映射与文档不一致，`prod` / 未知标签都变成"未设置"

- 位置：`src/shared/connection-permission.mjs:11-17`（`normalizeEnvironment`），调用点 `src/shared/connection-input.ts:23`；文档 `README.md`「AI collaboration and permissions」段
- 现象：README 写"`dev`/`test` → SIT，`staging` → UAT，`prod` → PVT，未知标签 → UAT"。代码里 `prod` 落 `'unset'`，任何未知标签也落 `'unset'`。
- 复现步骤：工作台「导入连接」提交
  `{"connections":[{"dialect":"mysql","host":"10.0.0.1","port":3306,"database":"app","username":"u","environment":"prod"}]}`
  （HTTP 动作 `import-connections`，或 AI 工具 `database_import_connections` 同参数），导入后看该连接的环境标签与对象页。
- 实际结果：连接 `environment='unset'`，标签显示「未设置 · AI 只读；人工 SQL 按账号权限，网格与结构维护只读」。`canManualWrite('unset')` 为 false，对象页网格编辑与结构维护入口不可用。
- 期望结果：按文档映射为 `pvt`；未知标签映射为 `uat`（文档口径）。两者对 AI 都是只读，但 `uat` 应该保留人工网格编辑/结构维护（`connection-permission.mjs:35-39`）。
- 影响：所有靠"导入"进来、标签不是 sit/uat/pvt 字面值的连接；用户会以为环境没设好，且失去网格编辑与结构维护能力，只能手写 SQL。
- 严重程度：一般。证据等级：静态确认（代码与文档直接对撞，逻辑单值可判定）。

### DB-02 `database` 目录 HTTP 动作命中落盘快照时丢掉 stale 标记

- 位置：`src/host/connection-catalog-gateway.ts:175`（`if (catalog?.hit) return catalog.hit`）、`src/host/catalog-cache.ts:79`（`hit: this.cachedCatalog(...)?.value`，`.stale` 被丢）；对照同一文件 `:97-99` 的 `executeCatalogTool` 会补 `stale: true`
- 现象：落盘快照命中时按设计应带 `stale` 标记（`catalog-cache.ts:60-66` 明确算出 `stale:true`），但 `request()` 这条路径直接把 value 返回，标记在 `prepare()` 里被扔掉。
- 复现步骤：连上库 → 打开对象页展开表清单（落盘）→ 关掉重开工作台 → 5 分钟后在同页刷新表清单（不带 `refresh:true`）。等价调用：
  `POST /plugins/database/connections {"action":"catalog","id":"<id>","generation":"<gen>","input":{"kind":"tables","schema":"app"}}`
- 实际结果：返回上次落盘的表清单，回包无 `stale` 字段，界面按实时结果展示（最长 10 分钟窗口，`catalog-persist.ts:25`）。
- 期望结果：带 `stale: true`（AI 侧 `sql-catalog-operation.ts:124-126` 已经这么做，两条路径应当一致）。
- 影响：人工页看到的是旧表清单却没有任何"缓存"提示，新建表/改表后容易按旧清单操作。
- 严重程度：轻微。证据等级：静态确认（同一模块两条路径行为不一致）。

### DB-03 失败回执里 `attempt.target` 用 schema 顶替连接

- 位置：`src/host/ai-tool-contract.ts:394-396`
- 现象：`const target = args.schema || args.connectionId || '(sql)'`。只要请求带了 `schema`，回执的 `attempt.target` 就是库名，`connectionId` 被丢弃；`errno`/`sqlState` 一起返回时，模型与人都看不出错误发生在哪条连接。
- 复现步骤：两条 MySQL 连接都连同一个库名 `app`，对连接 A 调 `database_execute_sql {connectionId:A, schema:"app", sql:"INSERT INTO t VALUES (1)"}` 制造一个驱动错误（例如主键冲突）。
- 实际结果：`attempt: { method:"SQL", target:"app", sent:true, layer:"upstream" }`，没有连接信息。
- 期望结果：`target` 保留连接，schema 单独放一个字段（如 `schema`）。
- 影响：多连接同时开、库名又相同时，失败排查方向会被带偏（改错库/找错实例）。
- 严重程度：轻微。证据等级：静态确认。

### DB-04 测试装配里"同名工具不得注册两次"的守卫恒为 0，看不到真实重复

- 位置：`test/helpers/ai-tool-harness.mjs:157-165`（工具存进按名字做键的 `Map`，v2 覆盖 v1）、`:234-238`（`duplicateNames` 由数组算，Map 已丢重复）
- 现象：`createSurface` 用 `tools.set(tool.name, tool)`，同名后注册者直接覆盖前者；`describeSurface` 再从 Map 取值，重复项已不存在，`duplicateNames` 恒为 0。`test/ai-v2-candidate-assembly.test.mjs:36`、`test/ai-v2-aux-tools.test.mjs:210`、`test/ai-tool-baseline.test.mjs:47` 三条断言因此形同虚设。
- 复现步骤：在 `createSurface` 里同时装 v1 与 v2（现状 `extras:[registerV2CandidateTools]` 就是这样），断言 `describeSurface(surface).duplicateNames === 0` —— 无论是否真的同注册两次都通过；把 `kafka_scan` 等六个名字在 v1/v2 里都保留，`duplicateNames` 仍是 0。
- 实际结果：守卫通过。真实重复（`data-sources/kafka/ai-tools.ts:148,171,187,192,198` 与 `ai-tools-v2-dedicated.ts:114,143,175,189,210`；`data-sources/nacos/ai-tools.ts:71` 与 `ai-tools-v2-dedicated.ts:237`）在测试里静默合并成 v2 实现。
- 期望结果：注册层记录每次 `register` 的名字（数组/计数），`duplicateNames` 能反映真实重复次数。
- 影响：只有测试与候选实现，不影响线上用户；但这是团队用来守"工具名唯一"的唯一自动闸门，失效后 v2 一旦接线（改成生产注册）会直接覆盖 v1 语义。
- 严重程度：轻微。证据等级：静态确认。

### DB-05（待验）人工执行记录对 AI 可见，与 README "人工查询结果不送给模型"的表述有张力

- 位置：`src/host/execution-store.ts:189-194`（`row.conversationId === undefined` 的记录对所有会话 `list` 可见）、`src/host/ai-tools.ts:738-747`（`entry.conversationId && ...`，无归属即放行）、`src/host/ai-tools.ts:742`（历史按存档原样返回，不二次脱敏）
- 现象：人工执行（workbench 手工 SQL、AI Query 接管后执行）不带 `conversationId`，AI 的 `database_history` 拿到 `executionId` 就能取到完整结果预览（UAT/PVT 也一样，含未脱敏原始单元格）。README 写的是「ordinary human queries do not automatically send their results to it」。
- 复现步骤：PVT 连接上人工执行 `SELECT * FROM users`，把返回的 `executionId` 交给模型，模型调 `database_history {executionId, includeResult:true}`。
- 实际结果：返回 `resultPreview`（原始行，最多 `RESULT_PREVIEW_MAX_ROWS`/字节）。
- 期望结果：要么历史入口按连接环境再脱敏一次，要么在回执里明确这是人工结果、并要求人工确认。
- 影响：仅当执行编号被交到模型手里才触发；AI 侧没有枚举人工记录的入口（`database_history` 需 `taskId`/`executionId`，人工记录不带 `taskId`），所以实际很难命中，按待验处理，不当阻塞。
- 严重程度：一般（若可达）。证据等级：待验（代码路径读通，触发条件依赖人工传号）。

## 2. 四条主链路的核对结论

### 2.1 连接（新增/编辑/删除/导入/恢复）

- 落盘-回读一致：`saved-connections.ts:174-204` 保存前统一走 `sanitizeStoredConnection`，`folderId` 指向不存在的文件夹会回落根级（`:183`），`lastActiveId` 失效会被清（`:188`），主文件损坏先从 `.bak` 自愈并保留 `.corrupt-*`（`:93-128`）。读路径单条坏行跳过、其余照常（`:326-343`）。
- 编辑不丢凭据：`connection-service.ts:772-790` 只改名/环境/只读锁时走免握手分支，`settings` 用 `{...latest.settings, ...}` 合并；脱敏规则/表锁/表释义只有在显式给出（含空数组）时才覆盖（`:781-785`）。客户端编辑态把 `rememberPassword` 设成 `!!editing.hasPassword`（`src/client/workspace/connection/connection-form-host-port-input.ts:36`），所以免握手分支不会把已存密码洗掉。全量重连分支的 `reusePassword` 同款处理（`:892-904`）。
- Kafka 单独定义 `sameLogin`（`data-sources/kafka/module.ts:20-21`），其余方言退回完整 `sourceFingerprint` 比较（`connection-service-support.ts:46-50`），改 tls/brokers/redisMode 都会判成"身份变了"，不会静默吞掉改动。
- Navicat 对账：插件内手改过的不覆盖（`connection-import.ts:316-319`）、改名保留（`:328`）、登录要素变了才删密码并置离线（`:334-340`），环境字段不从 Navicat 覆盖（`:326` 显式剔除 `_environment`）。
- 断线恢复：`scheduleRevive` 只在 `desiredState==='online'` 且有可复用凭据时排重试（`connection-recovery.ts:120-135`）；恢复失败只把连接标成 `degraded/offline`（`:214-218`），不改持久化设置；`recover` 分支不重写 `desiredState`（`connection-service.ts:706,935`）。
- 删除：`remove` 删行后作废该连接的在飞执行（`connection-service.ts:1010-1011`），SQL 经验条目与历史记录保留（不影响使用，只是不再可见）。

### 2.2 SQL 执行与写入审批

- AI 三道闸门顺序正确：`sql-execution.ts:95`（只读锁）→ `:111-113`（环境分级，`canAiWrite` 只认 SIT）→ `:116-126`（表级数据锁，按最终目标 schema 判定）→ `:128-141`（人工审批，开关关闭时工厂返回 undefined）。任一环拒绝都是 `writeDenied`（`effect:'none'`、`phase:'check'`），回执不会报"已发送"。
- 人工写不受环境分级限制，符合 README「UAT/PVT do not prevent human SQL」：`sql-execution.ts:96-107` 产出 `lane:'manual'`，worker 侧 `query.mjs:250` 直接走 `executeManualSql`，只做只读锁判断（`query.mjs:321-322`）。
- 浏览器不能借 `initiator` 绕过：`sql-browser-request.ts:13-16` 只接受 `'user'`，传 `'ai'` 直接报错。
- 事务/自动提交：MySQL 人工脚本走 autocommit（`query.mjs:365` 显式跳过收尾提交，`mysql/driver.mjs:191-193` 不改 autocommit）；OceanBase Oracle 先 `autoCommit(false)` 再统一提交；纯只读批次收尾失败不改写结果（`query.mjs:364-372`）。
- 写入审批失败关闭：没有审批方 → `writeDenied`（`write-approval.ts:261-264`）；等待期取消 → `effect:'none'`（`:276-279`）；子代理写入上溯到父会话，超过 8 跳回退当前代理（`:111-136`）。

### 2.3 执行记录与结果文件

- 持久化有预算：`execution-store.ts:637-680` 逐条序列化，按 2MB 预算三级降级（丢预览 → 丢整条终态 → 只留最小字段），不会因历史膨胀卡死；异步写单飞 + 退避重试（`:687-709`），失败只置 `storageDegraded`，不影响工具返回。
- 未知终态不会被迟到回执改写：`complete` 对已终态记录只做 `late-result` 事件（`:299-316`）；进程重启时 `running` 一律降级 `unknown` 并提示"未自动重放"（`:544-548`）。
- 结果文件：`result-file.ts:242-263` 路径固定 `<cwd>/.dsh/database-results/<executionId>.csv`，`executionId` 白名单 + `contains` 双重防越界；CSV 有 BOM、公式注入前缀、脱敏列写 `[REDACTED]`、omit 列不落盘（`:120-151`、`ai-tools.ts:244-254`）。落盘失败降级为内联并附 `warning`（`ai-tools.ts:256-275`）。
- 阈值判定用完整行而不是预览行（`ai-tools.ts:611-645`），达到 500 行上限也会交付，不会因为默认阈值等于上限而永不触发。

### 2.4 SIT/UAT/PVT 权限分级

- 判定入口唯一：`shared/connection-permission.mjs` 的 `canAiWrite`/`canManualWrite`，各通道（SQL/Redis/Kafka/Nacos/维护/工作集）都引这一份，没找到第二套环境判定。
- 与执行一致性逐通道核对：SQL（`sql-execution.ts:111`）、Redis（`redis/execution.ts:35-36`：只读锁优先，AI 在非 SIT 连 `redis_execute` 都关）、Kafka（`kafka/execution.ts:19-20` + `kafka/ai-actions.ts:30-31`）、Nacos（`nacos-service.ts:57` 只读锁）。四处口径一致，没有"提示只读但能写"的通道。
- 表级数据锁 `readonly` 只拦写、`deny` 读写都拦，schema 级规则优先于表名级（`sql-locks.ts:87-99,113-131`），多语句整批并集判定（`sql-execution.ts:114-126`），与 README 描述一致。
- 脱敏与判据不互相污染：`shared/expect.ts:150-158` 把 masked/omit 单元格判成"无法判定"而不是 fail，不会因为脱敏把判据误判为不通过。

## 3. 看过且确认无问题的关键路径

1. AI 写闸门顺序与失败形状：`src/host/data-sources/sql-execution.ts:91-141` + `src/host/write-approval.ts:248-291`（只读锁 → 环境 → 表锁 → 审批，全部失败关闭，回执 `sent:false`）。
2. 浏览器通道身份固定：`src/host/sql-browser-request.ts:13-16`（只能 `initiator:'user'`），配合 `connection-service.ts:373-393` 的文档归属校验，网页端无法伪装成 AI 走 SIT 写。
3. 人工写与 AI 写分流：`src/host/query.mjs:249-250,317-322`（manual 直接下发，只判只读锁）+ `src/host/data-sources/sql-execution.ts:96-107`。
4. 执行记录预算与迟到回执：`src/host/execution-store.ts:299-333,586-680`。
5. 结果文件落盘与降级：`src/host/result-file.ts:158-263` + `src/host/ai-tools.ts:632-688`。
6. 连接编辑的凭据复用与设置合并：`src/host/connection-service.ts:772-790,879-904`。

## 4. 同名工具两套实现的核实结论（线索回复）

- 定义位置：v1 在 `src/host/data-sources/kafka/ai-tools.ts:148/171/187/192/198`（`kafka_scan`/`kafka_produce`/`kafka_tombstone`/`kafka_create_topic`/`kafka_set_group_offsets`）与 `src/host/data-sources/nacos/ai-tools.ts:71`（`nacos_config_write`）；v2 在 `src/host/ai-tools-v2-dedicated.ts:114/143/175/189/210/237`。
- 生产注册了几次：一次。`register.ts:497-505` 只遍历 `sourceAiModules`（`data-sources/ai-modules.ts:19-24`）注册 v1，并按 `key` 去重（`registered` 表，`:500-503`），SQL 多方言共用 `key:'sql'` 只注册一遍。`registerV2CandidateTools` 全仓只有测试调用（`test/*.mjs`），`register.ts`/`src/index.ts` 均未接线。
- 后注册是否覆盖先注册：生产上不存在第二次注册，也就没有覆盖。测试装配里会覆盖（`test/helpers/ai-tool-harness.mjs:161`），且守卫失效（见 DB-04），所以"v1 工具用例实际跑到 v2 实现"的风险存在于测试，不在线上。
- 两个实现行为是否不同：不同，共三处语义差异——① v2 写操作要求显式目标（`ai-tools-v2-dedicated.ts:60-69` 的 `TARGET_REQUIRED`），v1 允许"唯一已登录连接"自动选（`kafka/ai-tools.ts:46-51`）；② v2 的 `kafka_produce` 兼收 `messages` 批量（`:159-162`），v1 批量是独立工具 `kafka_produce_batch`（`kafka/ai-tools.ts:181-186`）；③ v2 全部 local 路由（先解析目标再登录），v1 走 `connection` 路由（先登录再派发，`ai-tool-registration.ts:62-78`）。因为 v2 未接线，这些差异当前不产生用户可见后果；**接线前必须先删掉一套或改名**，否则同名覆盖会静默改变写目标的判定语义。

## 5. 测试执行情况

跑了（不依赖外部服务、只依赖仓内源码）：

```
node --experimental-strip-types --test --test-concurrency=1 \
  test/ai-tool-contract.test.mjs test/attempt.test.mjs test/expect.test.mjs
```

结果：34 项 33 通过。唯一失败是 `test/attempt.test.mjs` 在加载阶段读 `/workspace/contracts/attempt.contract.json`（绝对路径，仓挪位后文件不存在），属环境问题，不是产品缺陷。`ai-tool-contract` 与 `expect` 的用例全通过（含失败信封分类、判据 pass/fail/unknown）。

NOT_RUN：

- `test/connection-*.test.mjs`、`test/catalog-*.test.mjs`、`test/execution-*.test.mjs`、`test/redaction-*.test.mjs` 等 246 项：报 `ERR_MODULE_NOT_FOUND`（缺 `@deepseek-ai/dsh-tools`、`sql-formatter`）。仓内未装 `node_modules`，硬约束要求依赖只能装到 `/tmp` 副本，本轮未做（装依赖会拉入宿主 SDK 与原生依赖，超出本轮时间预算）。
- `npm run test:mysql` / `test:oracle` / `test:redis` / `test:kafka` / `test:nacos-live` 等 acceptance 脚本：会连真实服务，按约束不跑。
- 真实宿主端到端（tgz 安装 + Desktop）：未跑，需 Windows + DSH CLI。

## 6. 未覆盖的模块（顺延第二批）

| 模块 | 规模 | 顺延原因 |
|---|---|---|
| `src/host/sql-template-store.ts` | 1569 行 | 经验库版本链/合并/整理提案的状态机，只看了 `publish` 的同名冲突（`uniqueTemplateTitle` 去重）与归档校验，其余批次/血缘/接管未逐条推演 |
| `src/host/data-sources/nacos/**`（含 `nacos-service.ts`、`nacos-worker.mjs`） | 约 1.5k 行 | 只核了写闸门（`nacos-service.ts:57`）与工具注册，预览令牌/差异审批链路未审 |
| Kafka 命令层与巡检：`shared/kafka-command.mjs`、`kafka/inspection.mjs`、`kafka/group.mjs`、`kafka/driver.mjs` | 约 1.2k 行 | 只核了 `produce`/`produce-batch` 的 Value 缺失校验（`kafka-command.mjs:47-49`）与写类别表（`:5`），分区扫描/位点调整的边界未验 |
| 方言适配：`data-sources/{mysql,oracle,postgresql,sqlserver,sqlite,oceanbase-*}/**` | 约 6k 行 | 只核了人工脚本的事务收尾差异（`query.mjs:364-372` 与各 driver 的 `prepareManual/commit`），类型映射、分页、类型化单元格未审 |
| 知识/经验执行链路：`knowledge-*.ts`（11 个文件） | 约 2k 行 | 与 §6 的模板存储耦合，留到第二批一起看 |
| `src/host/workset-capabilities.ts`、`workset-prepare.ts` | 617 行 | 生产未接线（只有 `workset-prepare.ts` 内部引用），读到 `describeWorksetTarget` 派生的工具名来自 v2 清单（与线上 v1 工具名不一致），若日后接线会给出对不上的工具建议——留待接线时一并审 |
| 客户端 `.tsx`、UI acceptance 脚本 | — | 本轮不出结论 |

## 7. 范围外登记

隐私：`database_history` 历史按存档原样返回、不二次脱敏（`ai-tools.ts:742` 的注释与 `docs/connection-runtime.md:70` 都写明是刻意设计）；非 SIT 上 `redactQueryResult` 对 JOIN/`SELECT *` 整列 omit（`ai-redaction.ts:87-95`，`test/ai-redaction.test.mjs:17-35` 有断言）——这两条都影响"模型能看到什么"，是否可接受属安全/隐私口径，本轮不展开。
性能：`catalog-cache.ts` 的内存缓存淘汰、`worker-lane` 埋点、`execution-store` 序列化成本只做了正确性阅读，未做性能评审。
依赖与构建：仓内无 `node_modules`、无 `lib/`，`pretest` 会触发 `build:ob-jdbc`，未执行。
文档：`README.md` 的环境映射说法与代码不一致（已记 DB-01），`docs/connection-runtime.md:70` 的"不二次脱敏"与 README「人工查询结果不送模型」的表述需要统一（已记 DB-05）。
