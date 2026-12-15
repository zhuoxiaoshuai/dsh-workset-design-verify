/**
 * T2 / T1a 的用例源文件（2026-12-16 出，未进 dsh-workset 仓）。
 *
 * 用法：整段粘贴到 dsh-workset-q8uoqhay/test/host.test.mjs 末尾。该文件已 import
 * test / assert / WorksetEntries / createWorksetGuard / deriveRound，并定义了
 * `execution(name, args, environment)` 与 `localPlan(over)` 两个夹具，直接复用，不要重复声明。
 *
 * 现状（沙箱 node v22.23.4 实测，见 M1a 测试设计同目录文档）：
 * - 用例 1 红：现在返回 INSTANCE_UNKNOWN，修补后应为 undefined。
 * - 用例 2 红：传 id 那条现在绿，传环境名那条返回 INSTANCE_MISMATCH，修补后两条都应放行。
 * - 用例 3 绿：单目标但传了没选中的值，仍须 INSTANCE_MISMATCH（防止修成"单目标全放行"）。
 * - 用例 4 绿：旧日志缺 name 的 ENV_MISMATCH 仍判 blocked（T1 删环境层后必须还绿）。
 *
 * 预期红绿一览（落仓 → 改代码 → 复核）：
 *   用例 1 红→绿   用例 2 红→绿   用例 3 绿→绿   用例 4 绿→绿
 * 用例 1、2 变绿只能靠 T2 改 guard.ts；用例 3、4 是回归锁，改完仍红就说明修过头或删错码。
 *
 * 不要单独运行本文件：它依赖 host.test.mjs 的局部夹具。
 */

test('instance guard lets a single selected target omit the instance argument', () => {
  const entries = new WorksetEntries()
  entries.register({
    plugin: 'dsh-api-workbench', group: '接口', tools: ['api_run'], instanceArg: 'environment',
    instances: [{ id: 'env-sit', label: 'SIT' }],
  })
  const plan = localPlan({ injectedTools: ['api_run'], entries: [{ plugin: 'dsh-api-workbench', instances: [{ id: 'env-sit' }] }] })
  const guard = createWorksetGuard({ planOf: () => plan, entries })
  assert.equal(guard(execution('api_run', {})), undefined)
})

test('instance guard accepts the target display label as well as its id', () => {
  const entries = new WorksetEntries()
  entries.register({
    plugin: 'dsh-api-workbench', group: '接口', tools: ['api_run'], instanceArg: 'environment',
    instances: [{ id: 'client:1044603:1', label: '测试环境' }],
  })
  const plan = localPlan({ injectedTools: ['api_run'], entries: [{ plugin: 'dsh-api-workbench', instances: [{ id: 'client:1044603:1' }] }] })
  const guard = createWorksetGuard({ planOf: () => plan, entries })
  assert.equal(guard(execution('api_run', { environment: 'client:1044603:1' })), undefined)
  assert.equal(guard(execution('api_run', { environment: '测试环境' })), undefined)
})

test('single target still rejects a value that is not selected', () => {
  const entries = new WorksetEntries()
  entries.register({
    plugin: 'dsh-api-workbench', group: '接口', tools: ['api_run'], instanceArg: 'environment',
    instances: [{ id: 'env-sit', label: 'SIT' }],
  })
  const plan = localPlan({ injectedTools: ['api_run'], entries: [{ plugin: 'dsh-api-workbench', instances: [{ id: 'env-sit' }] }] })
  const guard = createWorksetGuard({ planOf: () => plan, entries })
  assert.equal(guard(execution('api_run', { environment: 'env-pvt' })).info.code, 'INSTANCE_MISMATCH')
  assert.equal(guard(execution('api_run', { environment: 'PVT' })).info.code, 'INSTANCE_MISMATCH')
})

test('legacy logs without error.name still derive ENV_MISMATCH as blocked', () => {
  const events = [
    ev('turn/start', { turn: 1 }, 1, 1000),
    ev('step/start', { turn: 1, step: 1 }, 2, 1000),
    ev('tool/call', { turn: 1, step: 1, callId: 'a', name: 'api_run', arguments: '{}' }, 3, 1050),
    ev('tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'a', isError: true }, error: { code: 'ENV_MISMATCH', reason: '旧日志' } }, 4, 1200),
    ev('step/end', { turn: 1, step: 1 }, 5, 1300),
    ev('turn/end', { turn: 1 }, 6, 1400),
  ]
  const round = deriveRound(events)
  assert.equal(round.steps[0].calls[0].status, 'blocked')
  assert.equal(round.steps[0].calls[0].blockCode, 'ENV_MISMATCH')
  assert.equal(round.steps[0].calls[0].blockKind, 'guard')
})
