// 演练走查：在合成样本上演示诊断交接服务的关键环节。
// 运行：npm run drill
import { HandoffService } from '../src/service.mjs'
import { createApp } from '../src/server.mjs'
import { readFeed } from './read-feed.mjs'

const service = new HandoffService(await readFeed())
const app = createApp(service)
await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${app.address().port}`

async function show(title, promise) {
  const res = await promise
  const body = await res.json()
  console.log(`\n## ${title}（HTTP ${res.status}）`)
  console.log(JSON.stringify(body, null, 2))
  return body
}

const get = path => fetch(base + path)
const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body ?? {}),
})

try {
  console.log(`演练时钟 now=${service.now}，暂存原字段保留到 ${service.rawExpiresAt}`)

  await show('1. 复审队列（暂缺与待审记录，含期限）', get(`/review/queue`))

  await show('2. 安全组登记关联结论：同一合成主体跨设备', post(`/cases/c7/threads`, {
    by: 'u-a',
    members: [['agent-a', 'm1'], ['agent-b', 'm1']],
    rationale: '同一合成主体在不同设备的连续记录（演练结论）',
  }))

  await show('3. 跨馆调查员在重分类前（at=13）看到的案件记录', get(`/cases/c7/records?as=u-i&at=13`))
  await show('4. 同一调查员在重分类后、撤销前（at=15）看到的案件记录', get(`/cases/c7/records?as=u-i&at=15`))
  await show('5. 本地处置人员在职责范围内看到的批准原字段', get(`/cases/c7/records?as=u-a`))
  await show('6. 跨馆只看关联结论（引用相关，不见依据）', get(`/cases/c7/threads?as=u-i&at=15`))

  await show('7. 值班查询：哪个信号还支持当前处置', get(`/duty/disposition-support?case=c7`))
  await show('8. 值班查询：哪个外部工作集仍有正当范围', get(`/duty/workset-scope`))
  await show('9. 值班查询：暂存原字段何时到期', get(`/duty/raw-retention`))

  await show('10. 安全组确认 agent-a:m1 入卷', post(`/review/confirm`, { by: 'u-a', key: 'agent-a:m1' }))
  await show('11. 演练时钟推进到 27', post(`/clock`, { now: 27 }))
  await show('12. 到期处理暂存原字段', post(`/maintenance/expire-raw`))
  await show('13. 到期后再查信号支持', get(`/duty/disposition-support?case=c7`))
  await show('14. 审计留痕（更正不抹旧指向）', get(`/audit?case=c7`))
} finally {
  app.close()
}
