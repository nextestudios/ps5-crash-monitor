import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  PRE_MS,
  metricLabels,
  type Bucket,
  type Evidence,
  type FtpCapture,
  type Incident,
  type LogFilter,
  type LogPage,
  type LogRecord,
  type Sample,
  type Session,
  type Comparison,
} from '../shared/model.js'
import { compileSearch, InputError } from './rules.js'
import { analyze } from './analysis.js'

// Older node:sqlite releases truncate embedded NULs in TEXT results.
// Those lines are stored as BLOBs and decoded explicitly on every read path.
type DbRow = Omit<LogRecord, 'gta' | 'partial' | 'text'> & {
  gta: number
  partial: number
  text: string | Uint8Array
}
type Detailed = DbRow & { findings: string | null }
export const toLog = (row: DbRow): LogRecord => ({
  ...row,
  text: typeof row.text === 'string' ? row.text : Buffer.from(row.text).toString('utf8'),
  gta: !!row.gta,
  partial: !!row.partial,
})
function toEvidence({ findings, ...row }: Detailed): Evidence {
  return { ...toLog(row), findings: findings ? JSON.parse(findings) : {} }
}

export function requireRow<T>(item: T | undefined): T {
  if (!item) throw new InputError('Registro não encontrado ou removido pela política de retenção.')
  return item
}

export function* readLogs(db: DatabaseSync, f: LogFilter, ascending: boolean, cancelled?: Int32Array) {
  const fields = ['sessionId=?']
  const args: SQLInputValue[] = [f.sessionId]
  const clause = (sql: string, value: SQLInputValue) => {
    fields.push(sql)
    args.push(value)
  }
  if (f.incidentId) {
    const i = requireRow(
      db
        .prepare('SELECT * FROM incidents WHERE id=? AND sessionId=?')
        .get(f.incidentId, f.sessionId) as unknown as Incident | undefined,
    )
    if (i.ts === 0 && i.triggerSeq) {
      clause('seq>=?', i.triggerSeq - 120)
      clause('seq<=?', i.triggerSeq + 60)
    } else {
      clause('ts>=?', i.ts - PRE_MS)
      clause('ts<=?', i.until)
      if (i.firstId) clause('id>=?', i.firstId)
    }
  }
  if (f.before) clause('id<?', f.before)
  if (f.after) clause('id>?', f.after)
  if (f.through != null) clause('id<=?', f.through)
  if (f.minSeq) clause('seq>=?', f.minSeq)
  if (f.maxSeq != null) clause('seq<=?', f.maxSeq)
  if (f.process) clause('process=?', f.process)
  if (f.level) clause('level=?', f.level)
  if (f.gta) fields.push('gta=1')
  const search = f.q?.toLowerCase()
  const match = f.regex && f.q ? compileSearch(f.q) : undefined
  // Do not materialize every row in JS for plain ASCII searches. SQLite's
  // lower() is ASCII-only, so accented searches retain Unicode comparison.
  const ascii = search && !match && /^[\x20-\x7e]+$/.test(search)
  if (ascii) clause('instr(lower(text),?)>0', search)
  const order = ascending ? 'ASC' : 'DESC'
  const stmt = db.prepare(
    'SELECT id,sessionId,seq,ts,level,text,process,gta,partial FROM logs WHERE ' +
      fields.join(' AND ') +
      ' ORDER BY id ' +
      order,
  )
  for (const record of stmt.iterate(...args)) {
    if (cancelled && Atomics.load(cancelled, 0)) return
    const row = toLog(record as unknown as DbRow)
    if (match ? !match(row.text) : !ascii && search && !row.text.toLowerCase().includes(search)) continue
    yield row
  }
}
export function logPage(db: DatabaseSync, f: LogFilter, cancelled?: Int32Array): LogPage {
  const rows: LogRecord[] = []
  let more = false
  let size = 0
  for (const row of readLogs(db, f, !!f.forward, cancelled)) {
    if (rows.length >= (f.limit ?? 500) || size > 2 * 1024 * 1024) {
      more = true
      break
    }
    size += row.text.length
    rows.push(row)
  }
  if (!f.forward) rows.reverse()
  return { rows, more }
}

export function series(db: DatabaseSync, id: number, start: number, step: number) {
  return db
    .prepare(
      `SELECT (ts/?)*? AS ts,sum(total) AS total,sum(warnings) AS warnings,sum(errors) AS errors,
    sum(incidents) AS incidents FROM buckets WHERE sessionId=? AND ts>=? GROUP BY (ts/?) ORDER BY ts`,
    )
    .all(step, step, id, start, step) as unknown as Bucket[]
}
export function measurements(db: DatabaseSync, id: number) {
  const samples: Sample[] = []
  for (const metric of Object.keys(metricLabels)) {
    const rows = db
      .prepare(
        'SELECT ts,metric,value,unit,seq FROM samples WHERE sessionId=? AND metric=? ORDER BY ts DESC,rowid DESC LIMIT 120',
      )
      .all(id, metric) as unknown as Sample[]
    samples.push(...rows.reverse())
  }
  return samples
}

export function compare(db: DatabaseSync, id: number): Comparison {
  const session = requireRow(
    db.prepare('SELECT * FROM sessions WHERE id=?').get(id) as unknown as Session | undefined,
  )
  const signatures = db
    .prepare(
      `SELECT coalesce(signal,code,module,process,CASE WHEN mode='manual' THEN 'Marcação manual' ELSE 'Sem assinatura' END) AS name,
    count(*) AS count FROM incidents WHERE sessionId=? GROUP BY name ORDER BY count DESC,name LIMIT 20`,
    )
    .all(id)
  return { session, signatures: signatures as unknown as Comparison['signatures'] }
}

export function report(db: DatabaseSync, id: number) {
  const incident = requireRow(
    db.prepare('SELECT * FROM incidents WHERE id=?').get(id) as unknown as Incident | undefined,
  )
  const session = requireRow(
    db.prepare('SELECT * FROM sessions WHERE id=?').get(incident.sessionId) as unknown as
      Session | undefined,
  )
  const i = incident
  const ordered = session.timing === 'order'
  const seq = i.triggerSeq ?? 0
  const range = ordered
    ? [i.sessionId, seq - 120, seq + 60]
    : [i.sessionId, i.ts - PRE_MS, i.until, i.firstId ?? 0]
  const where = ordered
    ? 'sessionId=? AND seq BETWEEN ? AND ?'
    : 'sessionId=? AND ts BETWEEN ? AND ? AND id>=?'
  const mark =
    (db.prepare('SELECT ts,seq,source FROM manual_marks WHERE incidentId=?').get(id) as
      { ts: number; seq: number; source: 'live' | 'archive' } | undefined) ?? null
  // A manual observation between packets has no line of its own. The last
  // committed sequence at the click separates even equal-millisecond records.
  const manualFirst = i.triggerSeq === null && mark?.source === 'live'
  const axis = manualFirst || i.triggerSeq !== null ? 'seq' : 'ts'
  const target = manualFirst ? mark.seq : (i.triggerSeq ?? i.ts)
  const before = axis + (manualFirst ? '<=' : '<') + '?'
  const after = axis + (axis === 'ts' ? '>=' : '>') + '?'
  const counts = db
    .prepare(
      `SELECT count(*) AS total,
    coalesce(sum(${before}),0) AS before,
    coalesce(sum(${after}),0) AS after,
    coalesce(sum(level IN ('ERROR','CRITICAL','POSSIBLE CRASH')),0) AS errors
    FROM logs WHERE ` + where,
    )
    .get(target, target, ...range) as unknown as {
    total: number
    before: number
    after: number
    errors: number
  }
  // Bound the summary even on error storms. The entire window is independently pageable.
  const evidence = new Map<number, Evidence>()
  const collect = (sql: string, ...params: SQLInputValue[]) => {
    const rows = db.prepare(sql).all(...params) as unknown as Detailed[]
    for (const row of rows) {
      const item = toEvidence(row)
      if (item.text.length > 4096) item.text = item.text.slice(0, 4096) + ' […]'
      evidence.set(item.id, item)
    }
  }
  const base = 'SELECT * FROM logs WHERE ' + where
  if (i.triggerId) collect('SELECT * FROM logs WHERE id=? AND sessionId=?', i.triggerId, i.sessionId)
  for (const prev of [true, false]) {
    const order = prev ? 'DESC' : 'ASC'
    const query = base + ' AND ' + (prev ? before : after)
    const sort = ' ORDER BY ' + (ordered ? 'seq' : 'ts') + ' ' + order + ',id ' + order
    collect(query + sort + ' LIMIT 3', ...range, target)
    collect(
      query + " AND level IN ('WARNING','ERROR','CRITICAL','POSSIBLE CRASH')" + sort + ' LIMIT 24',
      ...range,
      target,
    )
  }
  const gaps = db
    .prepare(
      `SELECT ts,until,message FROM gaps WHERE sessionId=? AND ts<=?
    AND (until IS NULL OR until>=?) ORDER BY ts LIMIT 100`,
    )
    .all(i.sessionId, i.until, i.ts - PRE_MS) as unknown as {
    ts: number
    until: number | null
    message: string
  }[]
  return analyze({
    ftp: db
      .prepare(
        'SELECT id,incidentId,sessionId,title,started,finished,state,message,dumpBytes,reportBytes FROM ftp_captures WHERE incidentId=? ORDER BY id',
      )
      .all(id) as unknown as FtpCapture[],
    incident,
    session,
    mark,
    ...counts,
    evidence: [...evidence.values()].sort((a, b) => a.id - b.id),
    gaps,
  })
}
