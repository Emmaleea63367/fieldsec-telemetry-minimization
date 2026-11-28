import { createHash, randomBytes } from 'node:crypto'
import { DEFAULT_LEVEL, levelRank, normalizeRow, recordKey } from './domain.mjs'

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

// 本地诊断交接服务。全部状态在进程内存中，不向真实设备或外部存储提交处置。
// 演练时钟与机器墙钟无关：事件自带时刻，查询可用 at 指定评估时刻。
export class HandoffService {
  constructor(feed = {}, options = {}) {
    this.salt = options.salt ?? randomBytes(16).toString('hex')
    this.now = 0
    this.seq = 0
    this.sources = feed.sources ?? {}
    this.initialFieldRules = { ...(feed.fieldRules ?? {}) }
    this.classifyEvents = []
    this.records = new Map()
    this.assignments = (feed.assignments ?? []).map(([machine, hall, account, from, to]) => ({ machine, hall, account, from, to }))
    this.corrections = []
    this.roles = (feed.caseRoles ?? []).map(([user, caseId, hall, role]) => ({ user, caseId, hall, role }))
    this.revocations = []
    this.directives = []
    this.observations = []
    this.threads = []
    this.worksets = new Map()
    this.followUps = []
    this.signalSources = new Map()
    for (const [signal, pair] of Object.entries(feed.signalSources ?? {})) {
      this.signalSources.set(signal, recordKey(pair[0], pair[1]))
    }
    this.rawExpiresAt = feed.rawExpiresAt ?? null
    this.purposes = { ...(feed.deliveryPurposes ?? {}) }
    this.auditLog = []
    this.counters = { workset: 0, thread: 0, directive: 0 }

    this.ingestRows(feed.dataRows ?? [])
    for (const row of feed.worksets ?? []) {
      this.registerWorkset({ id: row[0], caseId: row[1], requester: row[2], records: row[3] }, { at: 0, initial: true })
    }
    for (const row of feed.events ?? []) this.applyEvent(row)
  }

  // 审计只追加，不提供任何修改入口：更正不得抹掉旧指令曾指向的端点。
  audit(kind, detail = {}, t = this.now) {
    this.auditLog.push({ seq: ++this.seq, t, kind, ...detail })
  }

  auditTrail({ caseId, kind } = {}) {
    return this.auditLog.filter(entry =>
      (caseId === undefined || entry.caseId === caseId) &&
      (kind === undefined || entry.kind === kind))
  }

  // 匿名引用按案件派生：同一台机器在另一个案件里是另一个引用，不能复用。
  refFor(caseId, key) {
    return 'ref-' + createHash('sha256').update(`${this.salt}|${caseId}|${key}`).digest('hex').slice(0, 16)
  }

  setClock(now) {
    this.now = now
    this.audit('clock-set', { now }, now)
  }

  // ---- 接收与去重 ----

  ingestRows(rows = []) {
    const result = { ingested: [], merged: [], rejected: [] }
    for (const row of rows) {
      try {
        const record = this.ingestRow(row)
        result[record.reportedAt.length > 1 ? 'merged' : 'ingested'].push(record.key)
      } catch (error) {
        result.rejected.push({ row, reason: error.message })
      }
    }
    return result
  }

  ingestRow(row) {
    let norm
    try {
      norm = normalizeRow(this.sources, row)
    } catch (error) {
      this.audit('ingest-rejected', { reason: error.message }, Array.isArray(row) ? row[2] ?? this.now : this.now)
      throw error
    }
    const existing = this.records.get(norm.key)
    if (existing) {
      // 同一来源同一事件身份：去重合并，后报的记录可补齐暂缺字段
      existing.reportedAt.push(norm.reportedAt)
      for (const [field, value] of Object.entries(norm.fields)) {
        if (existing.fields[field] === undefined || existing.fields[field] === null) {
          existing.fields[field] = value
        }
      }
      this.refreshRecord(existing)
      this.audit('ingest-merged', { key: norm.key, reportedAt: norm.reportedAt }, norm.reportedAt)
      return existing
    }
    const record = {
      key: norm.key,
      source: norm.source,
      eventId: norm.eventId,
      subjectField: norm.subjectField,
      subject: norm.subjectValue,
      machine: norm.machine,
      fields: norm.fields,
      reportedAt: [norm.reportedAt],
      missing: norm.missing,
      state: norm.missing.length ? 'provisional' : 'staged',
      attributionNotes: [],
      review: null,
    }
    this.records.set(record.key, record)
    this.audit(record.state === 'provisional' ? 'ingest-provisional' : 'ingest-staged',
      { key: record.key, missing: record.missing, deadline: this.rawExpiresAt }, norm.reportedAt)
    return record
  }

  refreshRecord(record) {
    const subjectField = this.sources[record.source][1]
    record.subject = record.fields?.[subjectField] ?? null
    record.machine = record.fields?.host ?? record.fields?.device ?? null
    const missing = []
    if (record.subject === null) missing.push(subjectField)
    if (record.machine === null) missing.push('machine')
    record.missing = missing
    if (record.state === 'provisional' && missing.length === 0) record.state = 'staged'
  }

  // ---- 分级与许可 ----

  levelAt(field, at) {
    let level = this.initialFieldRules[field] ?? DEFAULT_LEVEL
    for (const event of this.classifyEvents) {
      if (event.field === field && event.since <= at) level = event.level
    }
    return level
  }

  recordHall(record, at) {
    if (!record.machine) return null
    for (const c of this.corrections) {
      if (c.machine === record.machine && c.from <= at && at < c.to) return c.hall
    }
    for (const a of this.assignments) {
      if (a.machine === record.machine && a.from <= at && at < a.to) return a.hall
    }
    return this.assignments.find(a => a.machine === record.machine)?.hall ?? null
  }

  activeRoles(user, caseId, at) {
    const revoked = this.revocations.some(r => r.user === user && r.caseId === caseId && r.t <= at)
    if (revoked) return []
    return this.roles.filter(r => r.user === user && r.caseId === caseId)
  }

  // 本地处置人员只有在案件与场馆都对上职责时才看得到批准原字段；
  // 其余有效角色（含跨馆调查员）只到 case-share。
  clearanceFor(user, caseId, record, at) {
    const roles = this.activeRoles(user, caseId, at)
    if (roles.length === 0) return null
    const hall = this.recordHall(record, at)
    if (hall !== null && roles.some(r => r.role === 'local' && r.hall === hall)) return 2
    return 0
  }

  caseRecordKeys(caseId) {
    const keys = new Set()
    for (const ws of this.worksets.values()) {
      if (ws.caseId === caseId) for (const key of ws.recordKeys) keys.add(key)
    }
    for (const thread of this.threads) {
      if (thread.caseId === caseId) for (const key of thread.members) keys.add(key)
    }
    for (const d of this.directives) {
      if (d.caseId !== caseId) continue
      const key = this.signalSources.get(d.signal)
      if (key) keys.add(key)
    }
    return [...keys].sort()
  }

  recordView(user, caseId, record, at) {
    const clearance = this.clearanceFor(user, caseId, record, at)
    if (clearance === null) return null
    const fields = {}
    for (const [field, value] of Object.entries(record.fields ?? {})) {
      if (levelRank(this.levelAt(field, at)) <= clearance) fields[field] = value
    }
    return {
      ref: this.refFor(caseId, record.key),
      source: record.source,
      state: record.state,
      firstSeen: record.reportedAt[0],
      lastSeen: record.reportedAt[record.reportedAt.length - 1],
      threads: this.threads.filter(t => t.caseId === caseId && t.members.includes(record.key)).map(t => t.id),
      fields,
    }
  }

  requireRole(user, caseId, at) {
    const roles = this.activeRoles(user, caseId, at)
    if (roles.length === 0) throw httpError(403, '没有该案件的有效角色')
    return roles
  }

  viewCaseRecords(user, caseId, at = this.now) {
    const roles = this.requireRole(user, caseId, at)
    const records = []
    for (const key of this.caseRecordKeys(caseId)) {
      const record = this.records.get(key)
      if (record) records.push(this.recordView(user, caseId, record, at))
    }
    this.audit('disclosure', { user, caseId, refs: records.map(v => v.ref) }, at)
    return {
      caseId, as: user, at,
      roles: roles.map(r => r.role),
      purpose: this.purposes[roles[0].role] ?? null,
      records,
    }
  }

  // 同案查询按匿名引用解析；别案发过的引用在本案解析不到。
  viewByRef(user, caseId, ref, at = this.now) {
    this.requireRole(user, caseId, at)
    for (const key of this.caseRecordKeys(caseId)) {
      if (this.refFor(caseId, key) !== ref) continue
      const record = this.records.get(key)
      if (record) {
        this.audit('disclosure', { user, caseId, refs: [ref] }, at)
        return this.recordView(user, caseId, record, at)
      }
    }
    throw httpError(404, '该引用在本案件不存在')
  }

  // ---- 关联结论（与可披露证据分开保存） ----

  createThread(user, caseId, members, rationale, at = this.now) {
    const roles = this.requireRole(user, caseId, at)
    if (!roles.some(r => r.role === 'local')) {
      throw httpError(403, '关联结论只能由本案本地安全组登记')
    }
    const keys = [...new Set(members.map(m => Array.isArray(m) ? recordKey(m[0], m[1]) : m))]
    for (const key of keys) {
      if (!this.records.has(key)) throw httpError(404, `记录不存在：${key}`)
    }
    const thread = { id: `th-${++this.counters.thread}`, caseId, members: keys, rationale, by: user, t: at }
    this.threads.push(thread)
    this.audit('thread-created', { id: thread.id, caseId, members: keys, by: user }, at)
    return thread
  }

  viewThreads(user, caseId, at = this.now) {
    const roles = this.requireRole(user, caseId, at)
    const isLocal = roles.some(r => r.role === 'local')
    return this.threads.filter(t => t.caseId === caseId).map(t => isLocal
      ? { id: t.id, members: t.members, rationale: t.rationale, by: t.by, t: t.t }
      // 跨馆只看到“这些引用相关”的结论，看不到成员键与依据
      : { id: t.id, correlated: t.members.map(key => this.refFor(caseId, key)) })
  }

  // ---- 复审 ----

  reviewQueue(at = this.now) {
    const items = []
    for (const record of this.records.values()) {
      if (record.state !== 'provisional' && record.state !== 'staged') continue
      items.push({
        key: record.key,
        state: record.state,
        missing: record.missing,
        deadline: this.rawExpiresAt,
        remaining: this.rawExpiresAt === null ? null : this.rawExpiresAt - at,
      })
    }
    return items
  }

  mustRecord(key) {
    const record = this.records.get(key)
    if (!record) throw httpError(404, `记录不存在：${key}`)
    return record
  }

  confirmRecord(user, key, at = this.now) {
    const record = this.mustRecord(key)
    if (record.missing.length > 0) throw httpError(409, `仍有暂缺字段 ${record.missing.join(', ')}，先补齐再确认`)
    if (record.state !== 'staged') throw httpError(409, `当前状态 ${record.state} 不能确认`)
    record.state = 'confirmed'
    record.review = { by: user, t: at, decision: 'confirmed' }
    this.audit('review-confirmed', { key, by: user }, at)
    return record
  }

  completeRecord(user, key, fields, at = this.now) {
    const record = this.mustRecord(key)
    if (record.state !== 'provisional') throw httpError(409, `当前状态 ${record.state} 不在暂缺复审中`)
    record.fields = { ...record.fields, ...fields }
    this.refreshRecord(record)
    this.audit('review-completed', { key, by: user, filled: Object.keys(fields) }, at)
    return record
  }

  rejectRecord(user, key, reason, at = this.now) {
    const record = this.mustRecord(key)
    record.state = 'rejected'
    record.review = { by: user, t: at, decision: 'rejected', reason }
    this.audit('review-rejected', { key, by: user, reason }, at)
    return record
  }

  // ---- 工作集与取用回执 ----

  registerWorkset({ id, caseId, requester, records }, { at = this.now, initial = false } = {}) {
    if (!initial) {
      const roles = this.activeRoles(requester, caseId, at)
      if (!roles.some(r => r.role === 'external')) {
        throw httpError(403, '申请人没有该案件的外部许可')
      }
    }
    const recordKeys = records.map(pair => recordKey(pair[0], pair[1]))
    for (const key of recordKeys) {
      if (!this.records.has(key)) throw httpError(404, `记录不存在：${key}`)
    }
    const worksetId = id ?? `set-${++this.counters.workset}`
    const disclosureFields = [...new Set(recordKeys.flatMap(key => Object.keys(this.records.get(key).fields ?? {})))]
      .filter(field => levelRank(this.levelAt(field, at)) === 0)
    const refs = Object.fromEntries(recordKeys.map(key => [key, this.refFor(caseId, key)]))
    const workset = { id: worksetId, caseId, requester, createdAt: at, recordKeys, disclosureFields, refs, claims: [] }
    this.worksets.set(worksetId, workset)
    this.audit('workset-registered', { id: worksetId, caseId, requester, records: recordKeys, disclosureFields }, at)
    return workset
  }

  claimWorkset(user, caseId, worksetId, at = this.now) {
    const workset = this.worksets.get(worksetId)
    if (!workset) throw httpError(404, `工作集不存在：${worksetId}`)
    if (workset.caseId !== caseId || workset.requester !== user) {
      throw httpError(403, '回执与工作集不匹配')
    }
    const status = this.worksetStatus(worksetId, at)
    if (!status.legitimate) {
      this.audit('workset-claim-denied', { worksetId, caseId, user, reasons: status.reasons }, at)
      throw httpError(409, `工作集已失效：${status.reasons.join(', ')}`)
    }
    workset.claims.push({ user, t: at })
    // 受管查看端确认取走的内容纳入跟进，之后工作集失效也不丢这条线
    const followUp = { worksetId, caseId, user, takenAt: at, refs: Object.values(workset.refs) }
    this.followUps.push(followUp)
    this.audit('workset-claimed', { worksetId, caseId, user }, at)
    return followUp
  }

  worksetStatus(worksetId, at = this.now) {
    const workset = this.worksets.get(worksetId)
    if (!workset) throw httpError(404, `工作集不存在：${worksetId}`)
    const reasons = []
    if (!this.activeRoles(workset.requester, workset.caseId, at).some(r => r.role === 'external')) {
      reasons.push('requester-access-inactive')
    }
    for (const field of workset.disclosureFields) {
      if (levelRank(this.levelAt(field, at)) > 0) reasons.push(`evidence-field-reclassified:${field}`)
    }
    for (const key of workset.recordKeys) {
      const record = this.records.get(key)
      if (!record || record.state === 'rejected' || record.state === 'expired' || record.state === 'raw-disposed') {
        reasons.push(`record-unavailable:${key}`)
      }
    }
    return {
      id: workset.id, caseId: workset.caseId, requester: workset.requester,
      createdAt: workset.createdAt, legitimate: reasons.length === 0, reasons,
      claims: workset.claims, disclosureFields: workset.disclosureFields,
      refs: Object.values(workset.refs),
    }
  }

  // ---- 时间线事件 ----

  applyEvent(row) {
    if (!Array.isArray(row) || row.length < 2) throw new TypeError('事件必须是 [时刻, 类型, ...]')
    const [t, kind, ...rest] = row
    switch (kind) {
      case 'device-action': {
        const [caseId, machine, signal, state] = rest
        const directive = { id: `dir-${++this.counters.directive}`, t, caseId, machine, signal, state, status: 'active', notes: [] }
        this.directives.push(directive)
        // 这条审计永久保留“旧指令曾指向该端点”，之后的更正不得抹除
        this.audit('device-action', { directive: directive.id, caseId, machine, signal, state }, t)
        break
      }
      case 'claim': {
        const [user, caseId, worksetId] = rest
        this.claimWorkset(user, caseId, worksetId, t)
        break
      }
      case 'assignment-correction': {
        const [machine, hall, account, from, to] = rest
        this.applyCorrection({ t, machine, hall, account, from, to })
        break
      }
      case 'classify': {
        const [field, level] = rest
        levelRank(level)
        this.classifyEvents.push({ field, level, since: t })
        this.audit('classify', { field, level }, t)
        break
      }
      case 'revoke': {
        const [user, caseId] = rest
        this.revocations.push({ user, caseId, t })
        this.audit('revoke', { user, caseId }, t)
        break
      }
      case 'device-observe': {
        const [caseId, machine, signal, state] = rest
        this.observations.push({ t, caseId, machine, signal, state })
        this.audit('device-observe', { caseId, machine, signal, state }, t)
        break
      }
      default:
        throw new Error(`未知事件类型：${kind}`)
    }
    if (t > this.now) this.now = t
  }

  applyCorrection({ t, machine, hall, account, from, to }) {
    this.corrections.push({ t, machine, hall, account, from, to })
    this.audit('assignment-correction', { machine, hall, account, from, to }, t)
    // 只按下发时刻是否落入更正区间判断原指向是否失效，绝不一概撤回
    for (const d of this.directives) {
      if (d.machine !== machine) continue
      if (from <= d.t && d.t < to) {
        d.status = 'invalidated'
        d.notes.push(`更正@${t}：下发时刻 ${d.t} 落入 [${from}, ${to})，原指向无效`)
        this.audit('directive-targeting-invalidated', { directive: d.id, caseId: d.caseId, machine, correctionAt: t }, t)
      } else {
        d.notes.push(`更正@${t}：仅涉及观察的次要字段，处置保持不变`)
        this.audit('directive-stands', { directive: d.id, caseId: d.caseId, machine, correctionAt: t }, t)
      }
    }
    // 更正借用关系只标注观察的次要字段，不改动记录主体、不重新归并身份
    for (const record of this.records.values()) {
      if (record.machine !== machine) continue
      if (record.reportedAt.some(rt => from <= rt && rt < to)) {
        record.attributionNotes.push({ correctionAt: t, window: [from, to], account })
        this.audit('observation-attribution-note', { key: record.key, window: [from, to], account }, t)
      }
    }
  }

  // ---- 值班查询 ----

  // 哪个信号还支持当前处置
  dutyDispositionSupport(caseId, at = this.now) {
    return this.directives.filter(d => d.caseId === caseId).map(d => {
      const key = this.signalSources.get(d.signal) ?? null
      const record = key ? this.records.get(key) : null
      const recordOk = !!record && (record.state === 'staged' || record.state === 'confirmed')
      const observed = this.observations
        .filter(o => o.caseId === d.caseId && o.machine === d.machine && o.signal === d.signal && o.t <= at)
        .sort((a, b) => a.t - b.t)
        .at(-1) ?? null
      const targetingOk = d.status !== 'invalidated'
      const reasons = []
      if (!record) reasons.push('signal-source-unknown')
      else if (!recordOk) reasons.push(`source-record-${record.state}`)
      if (!targetingOk) reasons.push('targeting-invalidated-by-correction')
      if (!observed) reasons.push('no-terminal-observation')
      else if (observed.state !== 'active') reasons.push(`terminal-state-${observed.state}`)
      return {
        directive: d.id, machine: d.machine, signal: d.signal, dispatchedAt: d.t,
        status: d.status,
        supports: recordOk && targetingOk && observed?.state === 'active',
        reasons, lastObserved: observed,
      }
    })
  }

  // 哪个外部工作集仍有正当范围
  dutyWorksetScope(at = this.now) {
    return [...this.worksets.values()].map(workset => ({
      ...this.worksetStatus(workset.id, at),
      followUps: this.followUps.filter(f => f.worksetId === workset.id),
    }))
  }

  // 暂存原字段何时到期处理
  dutyRawRetention(at = this.now) {
    const retained = []
    const disposed = []
    for (const record of this.records.values()) {
      (record.fields ? retained : disposed).push({ key: record.key, state: record.state })
    }
    return {
      now: at,
      deadline: this.rawExpiresAt,
      due: this.rawExpiresAt !== null && at >= this.rawExpiresAt,
      retained, disposed,
      pendingReview: this.reviewQueue(at),
    }
  }

  // 到期处理：未审核入卷的暂存原字段一律处置；已确认的按分级继续受控
  expireRaw(at = this.now) {
    if (this.rawExpiresAt === null) return { expired: [], message: '未设置保留期限' }
    if (at < this.rawExpiresAt) return { expired: [], message: `未到期限 ${this.rawExpiresAt}` }
    const expired = []
    for (const record of this.records.values()) {
      if (!record.fields || record.state === 'confirmed') continue
      record.fields = null
      record.state = record.state === 'provisional' ? 'expired' : 'raw-disposed'
      this.audit('raw-fields-disposed', { key: record.key, state: record.state }, at)
      expired.push(record.key)
    }
    return { expired, deadline: this.rawExpiresAt, at }
  }
}
