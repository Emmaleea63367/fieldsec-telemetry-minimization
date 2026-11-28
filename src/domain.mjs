// 领域规则：字段分级、记录归键、上报行规范化。
// 身份判定只依据（来源, 事件身份）；共享账号、相同机器名、
// 以及后来更正的借用关系都不参与主体归并。

export const LEVELS = { 'case-share': 0, 'site-only': 1, 'local-restricted': 2 }
export const DEFAULT_LEVEL = 'local-restricted'

export function levelRank(level) {
  const rank = LEVELS[level]
  if (rank === undefined) throw new Error(`未知字段等级：${level}`)
  return rank
}

export function recordKey(source, eventId) {
  return `${source}:${eventId}`
}

// 两种代理的事件身份字段不同：按 sources 规格取出事件身份与主体键。
// 返回的 missing 非空时，记录应进入有时限的复审范围。
export function normalizeRow(sources, row) {
  if (!Array.isArray(row) || row.length < 3) {
    throw new TypeError('上报行必须是 [来源, 记录, 时刻]')
  }
  const [source, fields, reportedAt] = row
  const spec = sources[source]
  if (!spec) throw new Error(`未知来源：${source}`)
  const [eventField, subjectField] = spec
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new TypeError('记录字段必须是对象')
  }
  const eventId = fields[eventField]
  if (eventId === undefined || eventId === null || eventId === '') {
    throw new Error(`缺少事件身份字段 ${eventField}，无法落键`)
  }
  const subjectValue = fields[subjectField] ?? null
  const machine = fields.host ?? fields.device ?? null
  const missing = []
  if (subjectValue === null) missing.push(subjectField)
  if (machine === null) missing.push('machine')
  return {
    key: recordKey(source, eventId),
    source,
    eventId: String(eventId),
    subjectField,
    subjectValue,
    machine,
    fields: { ...fields },
    reportedAt,
    missing,
  }
}
