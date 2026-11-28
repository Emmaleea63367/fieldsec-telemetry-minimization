import { createServer } from 'node:http'

// 本地 JSON 接口。案件级披露端点按 as= 主体做许可过滤；
// /review、/duty、/maintenance、/audit 是主办方值班侧端点，
// 实际部署时应放在本机认证之后，演练中从简。
export function createApp(service) {
  const routes = []
  const add = (method, pattern, handler) => {
    const keys = []
    const regex = new RegExp('^' + pattern.replace(/:[^/]+/g, m => {
      keys.push(m.slice(1))
      return '([^/]+)'
    }) + '$')
    routes.push({ method, regex, keys, handler })
  }

  const atOf = query => (query.get('at') === null ? undefined : Number(query.get('at')))

  add('GET', '/health', () => ({ ok: true, now: service.now }))
  add('POST', '/clock', ({ body }) => {
    service.setClock(Number(body.now))
    return { now: service.now }
  })
  add('POST', '/ingest', ({ body }) => service.ingestRows(body.rows ?? []))
  add('POST', '/events', ({ body }) => {
    for (const row of body.rows ?? []) service.applyEvent(row)
    return { now: service.now }
  })

  add('GET', '/cases/:caseId/records', ({ params, query }) =>
    service.viewCaseRecords(query.get('as'), params.caseId, atOf(query)))
  add('GET', '/cases/:caseId/refs/:ref', ({ params, query }) =>
    service.viewByRef(query.get('as'), params.caseId, params.ref, atOf(query)))
  add('GET', '/cases/:caseId/threads', ({ params, query }) =>
    service.viewThreads(query.get('as'), params.caseId, atOf(query)))
  add('POST', '/cases/:caseId/threads', ({ params, body }) =>
    service.createThread(body.by, params.caseId, body.members ?? [], body.rationale ?? ''))

  add('GET', '/review/queue', ({ query }) => service.reviewQueue(atOf(query)))
  add('POST', '/review/confirm', ({ body }) => service.confirmRecord(body.by, body.key))
  add('POST', '/review/complete', ({ body }) => service.completeRecord(body.by, body.key, body.fields ?? {}))
  add('POST', '/review/reject', ({ body }) => service.rejectRecord(body.by, body.key, body.reason ?? ''))

  add('POST', '/worksets', ({ body }) =>
    service.registerWorkset({ caseId: body.caseId, requester: body.requester, records: body.records ?? [] }))
  add('GET', '/worksets/:id', ({ params, query }) => service.worksetStatus(params.id, atOf(query)))
  add('POST', '/worksets/:id/claim', ({ params, body }) =>
    service.claimWorkset(body.user, body.caseId, params.id))

  add('GET', '/duty/disposition-support', ({ query }) =>
    service.dutyDispositionSupport(query.get('case'), atOf(query)))
  add('GET', '/duty/workset-scope', ({ query }) => service.dutyWorksetScope(atOf(query)))
  add('GET', '/duty/raw-retention', ({ query }) => service.dutyRawRetention(atOf(query)))
  add('POST', '/maintenance/expire-raw', ({ body }) =>
    service.expireRaw(body.at === undefined ? undefined : Number(body.at)))

  add('GET', '/audit', ({ query }) =>
    service.auditTrail({ caseId: query.get('case') ?? undefined, kind: query.get('kind') ?? undefined }))

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const body = req.method === 'POST' ? await readJson(req) : {}
      for (const route of routes) {
        if (route.method !== req.method) continue
        const match = route.regex.exec(url.pathname)
        if (!match) continue
        const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])]))
        const result = await route.handler({ params, query: url.searchParams, body })
        send(res, 200, result)
        return
      }
      send(res, 404, { error: '路径不存在' })
    } catch (error) {
      send(res, error.status ?? 500, { error: error.message })
    }
  })
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}
