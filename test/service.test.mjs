import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HandoffService } from '../src/service.mjs'
import { createApp } from '../src/server.mjs'
import { readFeed } from '../tools/read-feed.mjs'

function baseFeed(overrides = {}) {
  return {
    sources: { 'agent-a': ['eventId', 'sid'], 'agent-b': ['uid', 'device'] },
    dataRows: [],
    assignments: [],
    fieldRules: { operator: 'local-restricted', code: 'case-share', host: 'site-only' },
    caseRoles: [],
    events: [],
    signalSources: {},
    rawExpiresAt: 10,
    deliveryPurposes: { local: 'repair', external: 'triage' },
    worksets: [],
    ...overrides,
  }
}

test('合并只看来源与事件身份：同号跨代理、同账号、同机器都不并', async () => {
  const svc = new HandoffService(await readFeed())
  const merged = svc.records.get('agent-a:m1')
  assert.deepEqual(merged.reportedAt, [4, 6])
  assert.ok(svc.records.get('agent-b:m1'))
  assert.notEqual(svc.records.get('agent-a:m1'), svc.records.get('agent-b:m1'))

  const svc2 = new HandoffService(baseFeed({
    dataRows: [
      ['agent-a', { eventId: 'e1', sid: 'guest-1', host: 'p9', code: 'rule-1' }, 2],
      ['agent-a', { eventId: 'e2', sid: 'guest-1', host: 'p9', code: 'rule-1' }, 3],
    ],
  }))
  assert.equal(svc2.records.size, 2, '共享账号与相同机器名不能当同一主体')
})

test('更正借用关系不改动记录主体，只标注次要字段', async () => {
  const svc = new HandoffService(await readFeed())
  const record = svc.records.get('agent-a:m1')
  assert.equal(record.subject, 'guest-1')
  assert.equal(record.attributionNotes.length, 1)
  assert.deepEqual(record.attributionNotes[0].window, [3, 8])
  assert.equal(record.attributionNotes[0].account, 'guest-2')
})

test('暂缺字段进入有时限的复审范围，补齐后可确认', async () => {
  const svc = new HandoffService(baseFeed({
    dataRows: [['agent-a', { eventId: 'e9', code: 'rule-2' }, 1]],
  }))
  const record = svc.records.get('agent-a:e9')
  assert.equal(record.state, 'provisional')
  const queue = svc.reviewQueue(1)
  assert.equal(queue.length, 1)
  assert.equal(queue[0].deadline, 10)
  assert.equal(queue[0].remaining, 9)
  assert.throws(() => svc.confirmRecord('sec', 'agent-a:e9'), /暂缺/)
  svc.completeRecord('sec', 'agent-a:e9', { sid: 'guest-9', host: 'p5' })
  assert.equal(record.state, 'staged')
  svc.confirmRecord('sec', 'agent-a:e9')
  assert.equal(record.state, 'confirmed')
})

test('跨馆只看许可范围：重分类前后证据字段随之变化', async () => {
  const svc = new HandoffService(await readFeed())
  const before = svc.viewCaseRecords('u-i', 'c7', 13)
  assert.equal(before.records.length, 1)
  assert.equal(before.records[0].fields.code, 'rule-4')
  assert.equal(before.records[0].fields.operator, undefined)
  assert.equal(before.records[0].fields.host, undefined)
  assert.equal(before.records[0].fields.eventId, undefined, '身份字段不随外部分享')

  // 14 时 code 升为 local-restricted，16 时 u-i 在 c7 被撤销；取两者之间评估
  const after = svc.viewCaseRecords('u-i', 'c7', 15)
  assert.deepEqual(after.records[0].fields, {}, 'code 在 14 时升为 local-restricted')
  const otherCase = svc.viewCaseRecords('u-i', 'c8', 18)
  assert.deepEqual(otherCase.records[0].fields, {}, 'c8 许可仍在，但证据字段已升级')
})

test('本地处置人员只在当前职责范围内查看批准原字段', async () => {
  const svc = new HandoffService(await readFeed())
  svc.createThread('u-a', 'c7', [['agent-a', 'm1'], ['agent-b', 'm1']], '同一合成主体跨设备连续观察')
  const view = svc.viewCaseRecords('u-a', 'c7', 18)
  const own = view.records.find(r => r.source === 'agent-a')
  const other = view.records.find(r => r.source === 'agent-b')
  assert.equal(own.fields.operator, 'fake-a', 'hall-a 职责范围内可见原字段')
  assert.equal(own.fields.host, 'p1')
  assert.deepEqual(other.fields, {}, 'hall-b 不在 u-a 职责范围')
  assert.throws(() => svc.viewCaseRecords('u-a', 'c8', 18), /有效角色/)
})

test('关联结论与可披露证据分开：外部只见引用相关，不见依据', async () => {
  const svc = new HandoffService(await readFeed())
  svc.createThread('u-a', 'c7', [['agent-a', 'm1'], ['agent-b', 'm1']], '同一合成主体跨设备连续观察')
  const external = svc.viewThreads('u-i', 'c7', 13)
  assert.equal(external.length, 1)
  assert.equal(external[0].correlated.length, 2)
  assert.equal(external[0].rationale, undefined)
  assert.equal(external[0].members, undefined)
  const local = svc.viewThreads('u-a', 'c7', 13)
  assert.deepEqual(local[0].members, ['agent-a:m1', 'agent-b:m1'])
  assert.equal(local[0].rationale, '同一合成主体跨设备连续观察')
})

test('匿名引用按案件限用：同机别案不复用', async () => {
  const svc = new HandoffService(await readFeed())
  const refC7 = svc.refFor('c7', 'agent-a:m1')
  const refC8 = svc.refFor('c8', 'agent-a:m1')
  assert.notEqual(refC7, refC8)
  // c8 也登记引用同一台机器来源记录的工作集
  svc.registerWorkset({ caseId: 'c8', requester: 'u-i', records: [['agent-a', 'm1']] }, { at: 13 })
  const view = svc.viewCaseRecords('u-i', 'c8', 13)
  const refInC8 = view.records.find(r => r.source === 'agent-a').ref
  assert.notEqual(refInC8, refC7)
  assert.throws(() => svc.viewByRef('u-i', 'c8', refC7, 13), /不存在/)
  assert.equal(svc.viewByRef('u-i', 'c7', refC7, 13).ref, refC7)
})

test('更正不一概撤回：落入区间的指向失效，区间外的保持，旧指向留痕', async () => {
  const svc = new HandoffService(baseFeed({
    dataRows: [
      ['agent-a', { eventId: 'e1', sid: 'guest-1', host: 'p9', code: 'rule-1' }, 2],
      ['agent-a', { eventId: 'e2', sid: 'guest-1', host: 'p9', code: 'rule-1' }, 3],
    ],
    assignments: [['p9', 'hall-a', 'guest-1', 0, 30]],
    signalSources: { 'sig-1': ['agent-a', 'e1'], 'sig-2': ['agent-a', 'e2'] },
    events: [
      [5, 'device-action', 'c1', 'p9', 'sig-1', 'active'],
      [7, 'device-action', 'c1', 'p9', 'sig-2', 'active'],
      [8, 'device-observe', 'c1', 'p9', 'sig-2', 'active'],
      [9, 'assignment-correction', 'p9', 'hall-a', 'guest-2', 4, 7],
    ],
  }))
  const [d1, d2] = svc.directives
  assert.equal(d1.status, 'invalidated', '下发时刻 5 落入 [4,7)')
  assert.equal(d2.status, 'active', '下发时刻 7 在区间外，处置保持')
  const support = svc.dutyDispositionSupport('c1')
  assert.equal(support.find(s => s.signal === 'sig-1').supports, false)
  assert.ok(support.find(s => s.signal === 'sig-1').reasons.includes('targeting-invalidated-by-correction'))
  assert.equal(support.find(s => s.signal === 'sig-2').supports, true)
  // 旧指令曾指向 p9 的事实仍在审计里
  assert.ok(svc.auditLog.some(e => e.kind === 'device-action' && e.machine === 'p9' && e.signal === 'sig-1'))
  assert.ok(svc.auditLog.some(e => e.kind === 'directive-targeting-invalidated'))
  assert.equal(svc.directives.length, 2, '更正不删除指令记录')
})

test('演练样本：更正只涉次要字段，sig-a 仍支持当前处置', async () => {
  const svc = new HandoffService(await readFeed())
  const support = svc.dutyDispositionSupport('c7', 18)
  assert.equal(support.length, 1)
  assert.equal(support[0].signal, 'sig-a')
  assert.equal(support[0].supports, true)
  assert.equal(support[0].status, 'active')
  assert.deepEqual(support[0].reasons, [])
})

test('工作集随权限与分类变化失效，已取走内容纳入跟进', async () => {
  const svc = new HandoffService(await readFeed())
  const scope = svc.dutyWorksetScope(18)
  const setA = scope.find(w => w.id === 'set-a')
  const setB = scope.find(w => w.id === 'set-b')
  assert.equal(setA.legitimate, false)
  assert.ok(setA.reasons.includes('requester-access-inactive'))
  assert.ok(setA.reasons.includes('evidence-field-reclassified:code'))
  assert.equal(setB.legitimate, false)
  assert.ok(setB.reasons.includes('evidence-field-reclassified:code'))
  assert.equal(setA.followUps.length, 1)
  assert.equal(setA.followUps[0].takenAt, 11)
  assert.equal(setB.followUps[0].takenAt, 13)
  // 失效后不能再确认取用
  assert.throws(() => svc.claimWorkset('u-i', 'c7', 'set-a', 17), /已失效/)
  // 失效前（13 时）set-b 仍正当
  assert.equal(svc.worksetStatus('set-b', 13).legitimate, true)
})

test('暂存原字段到期处理：未确认的一律处置，已确认的受控保留', async () => {
  const svc = new HandoffService(await readFeed())
  svc.confirmRecord('sec', 'agent-a:m1')
  const early = svc.dutyRawRetention(18)
  assert.equal(early.due, false)
  assert.equal(early.deadline, 27)
  assert.deepEqual(svc.expireRaw(18).expired, [], '未到期不处理')
  svc.setClock(27)
  const due = svc.dutyRawRetention()
  assert.equal(due.due, true)
  const result = svc.expireRaw()
  assert.deepEqual(result.expired, ['agent-b:m1'])
  assert.equal(svc.records.get('agent-b:m1').state, 'raw-disposed')
  assert.equal(svc.records.get('agent-b:m1').fields, null)
  assert.ok(svc.records.get('agent-a:m1').fields, '已确认记录保留受控字段')
  // 来源记录已处置的信号不再支持处置；已确认的仍支持
  const svc2 = new HandoffService(await readFeed())
  svc2.setClock(27)
  svc2.expireRaw()
  const support = svc2.dutyDispositionSupport('c7')
  assert.equal(support[0].supports, false)
  assert.ok(support[0].reasons.includes('source-record-raw-disposed'))
  assert.ok(svc2.auditLog.some(e => e.kind === 'raw-fields-disposed'))
})

test('HTTP 接口冒烟', async () => {
  const service = new HandoffService(await readFeed())
  const app = createApp(service)
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.address().port}`
  try {
    const health = await fetch(`${base}/health`).then(r => r.json())
    assert.equal(health.ok, true)
    assert.equal(health.now, 18)

    const forbidden = await fetch(`${base}/cases/c7/records?as=nobody`)
    assert.equal(forbidden.status, 403)

    const records = await fetch(`${base}/cases/c7/records?as=u-i&at=13`).then(r => r.json())
    assert.equal(records.records[0].fields.code, 'rule-4')
    assert.equal(records.records[0].fields.operator, undefined)

    const scope = await fetch(`${base}/duty/workset-scope`).then(r => r.json())
    assert.equal(scope.filter(w => w.legitimate).length, 0)

    const support = await fetch(`${base}/duty/disposition-support?case=c7`).then(r => r.json())
    assert.equal(support[0].supports, true)

    const retention = await fetch(`${base}/duty/raw-retention`).then(r => r.json())
    assert.equal(retention.deadline, 27)
    assert.equal(retention.due, false)
  } finally {
    app.close()
  }
})
