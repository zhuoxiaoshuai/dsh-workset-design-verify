# 第一批用例：dsh-database 页签隔离（2026-12-16）

依据：`方案文档/dsh-database-页签隔离与重新设计-2026-12-15.md` §8（S-I3、S-I7、S-C2、S-C3、S-C5、S-C6、S-R4）与 §1 现状表（D1/D2/D5/D6/D10/D11/D12）。
本文件只列用例，不含实现改动。第一批只挑「当前代码上必然红、且单测能跑」的，真机与受控 UI 各留 1 条回归锁。

## 状态先说

**全部 NOT_RUN。** 本沙箱只有 design-verify 仓，dsh-database 未挂载，下面的红灯判据是按方案 §1 引用的源码位置推断的，不是实测输出。落仓后第一条动作是把 N1~N6 跑一遍，贴出真实红灯，再动实现。

目录与文件名按 `验证证据/M1a-可逆地基-测试设计-2026-12-16.md` 实测到的仓内约定推的（`<repo>/test/*.test.mjs`、`node --experimental-strip-types --test`、`test/helpers.mjs` 的 `temporaryDirectory(t, prefix)`），落仓前先确认 `test/` 下无同名文件、`helpers.mjs` 里那个夹具还在。

## 用例清单

| 编号 | 文件名 | 位置 | 层级 | 造法 | 断言 | 红灯判据（当前代码为什么应该红） |
|---|---|---|---|---|---|---|
| N1 | `pane-stale-result.test.mjs` | dsh-database / `test/` | 单测 | 同一 `paneId`，用 `generation: g1` 发起只读查询，未回包时改连接参数（新 `g2`），再让 g1 的回包到达 | g1 回包不写入结果集合，结果网格为空或标失效；该请求 `identity.connectionGeneration === 'g1'` 且被判 `stale`，不重试 | 现在没有 `generation` 校验入口：`connection-service.ts:268-275` 只 bump 全局 revision，`index.tsx:59-61` 拿到的 `tab.signal` 取到即丢（D1），请求只能按 `conversationId` 分桶（D7），g1 的回包无处判代次，会直接盖到结果网格上 → 断言拿不到 `identity`，红 |
| N2 | `pane-switch-stale.test.mjs` | dsh-database / `test/` | 单测 | 同一会话下两个 `paneId`（A、B），A 发起查询在途，把 A 置为不可见、切到 B | A 的回包不进入 B 的结果集合；B 的 `queryTabs`/`schema`/结果集与切页签前一致 | 同会话两页签共用一份可写布局：`conversation-workbench-store.ts:48-51` 按 `hash(conversationId)` 存单文件，`workspace-bindings.tsx:92-119` 后写赢（D2）；`database-workspace.tsx:131-144` 在 `conversationId` 变化时整体换 workbench（D12）→ B 读到 A 的结果，红 |
| N3 | `pane-visibility-abort.test.mjs` | dsh-database / `test/` | 单测 | 让页签 `visible` 从 `true` 翻到 `false`（模拟宿主切走），记录在途只读请求的 `signal` 与定时器 | 在途只读请求 `signal.aborted === true`；4s 轮询被清掉，之后 1 个 tick 内无新的读请求；`visible` 回到 `true` 时先发一次 revision 对比，再恢复 4s | `index.tsx:61` 把 `visible` 硬编码成 `true`（D10），宿主可见性根本没接进来；`tab.signal` 丢弃（D1），`AbortController` 不在请求链上 → 切走后轮询照跑、无 abort 事件，红 |
| N4 | `pane-close-purge.test.mjs` | dsh-database / `test/` | 单测 | 页签有未落盘的 debounce 改动时关闭；关闭后再对该 `paneId` 发一次晚到的写 | `panes/<sha256(paneId)[0..32]>.json` 不存在；挂起的 debounce 已取消；晚到写被拒（`PANE_GONE`）且不重建文件 | `workspace-bindings.tsx:120-130` 卸载回调无条件写回（D5 的来源），`conversation-workbench-store.ts:112-121` 没有「记录不存在就拒绝」的路径 → 关闭后文件仍在甚至被重建，红 |
| N5 | `pane-reopen-empty.test.mjs` | dsh-database / `test/` | 单测 | 关闭页签再重开（先按 `tab.id` 复用，再模拟宿主换新 id），两种都跑 | 重开是空页签：`queryTabs` 为空、`draft` 为空、`visibleSchemas` 不继承；不出现相邻页签的 `queryTabs`；不认领已关闭页签的数据 | 布局落在会话文件上，重开按同一 `conversationId` 又读回那份（D2/D5），`closedDrafts` 栈还会让「新建查询」弹回旧草稿（`workspace-bindings.tsx:66-71`，D11）→ 旧内容出现，红 |
| N6 | `query-tab-close-adjacent.test.mjs` | dsh-database / `test/` | 单测 | 内层查询页签 3 个，关中间那个；再关末尾那个；全关完再点「新建查询」 | 关中间激活右邻，关末尾取左邻，都没有回 `fallback`；`closedDrafts` 不参与新建，新建出来的是空查询 | `workspace-navigation.ts:22-31` 取「最后一个」而不是相邻（D6）；`closedDrafts` 隐式复活（D11）→ 关错页签的错觉与弹回旧草稿，红 |
| N7 | `pane-isolation.ui.mjs` | dsh-database / 现有受控 UI 夹具目录（`npm run test:sql-workspace` 的入口侧） | 受控 UI | 两个页签各自选不同连接、改 schema、改可见库过滤，来回切；再删会话 A 后看页签 | 页签 2 的 `queryTabs`/`schema`/可见库列表一字不变；切会话不重挂载、布局无读写；删会话后 `panes/*` 哈希不变、页签仍可用 | `lastActiveId` 是全局单值（`connection-service.ts:268-275`，D3），`visibleSchemas` 写在全局连接行（`:276-293`，D4），切会话整体换 workbench（D12）→ 页签互相改写，红。夹具目录名本沙箱核不到，标 `NOT_VERIFIABLE`，落仓先确认 |

前 6 条覆盖方案里的 S-I3（N2）、S-C2/S-C3（N4、N5）、S-C5（N6）、S-R4（N5 的换 id 分支）、S-I7（N7）、S-C6（N7）。N1、N3 是方案 §3「修改连接参数」与 §4 可见性表落成的断言，对应 D1/D10。

## 跑法

```
cd dsh-database-<workdir>
node --experimental-strip-types --test test/pane-stale-result.test.mjs
node --experimental-strip-types --test test/pane-switch-stale.test.mjs
node --experimental-strip-types --test test/pane-visibility-abort.test.mjs
node --experimental-strip-types --test test/pane-close-purge.test.mjs
node --experimental-strip-types --test test/pane-reopen-empty.test.mjs
node --experimental-strip-types --test test/query-tab-close-adjacent.test.mjs
```

不跑 `npm test`：它有 `pretest = npm run build:ob-jdbc`，会写盘产 jar。N7 走 `npm run test:sql-workspace`，报告进 `artifacts/`，没 Desktop 时照旧标 `NOT_RUN`。

## 红灯之后要补的两条

1. **反向验证**：每条用例转绿后，把实现故意退回（关掉 abort、恢复无条件写回），对应用例必须重新变红，否则算没咬住。门禁通知第 2 条要求验这一次。
2. **字段白名单**：N4/N5 顺带断言 `panes/*.json` 里没有 `conversationId`/`sessionId` 键（方案 §6）。这条现在也是红——`panes/` 目录还不存在。

## 顺序建议

先 N3、N4（P0 止血：可见性 + 关闭不回写），再 N5、N6（关闭语义），最后 N1、N2、N7（要等 `paneId` 贯通到请求与持久化，依赖方案 §2 的 V1–V6 实验结论）。V1–V6 没结论前 N5 的「宿主换 id」分支只能按 S2 认领写，写完可能返工。
