import { EventEmitter } from 'node:events'
import { Store } from './database.js'
import { parseDumpNotice, type DumpEvent, type DumpNotice } from './dump-notice.js'
import { createClassifier, telemetry } from './rules.js'
import { Framer, MiB, RawFiles, RecentWindow, type Frame } from './stream.js'
import {
  isError,
  POST_MS,
  PRE_MS,
  type Bucket,
  type Findings,
  type Incident,
  type LogRecord,
  type Settings,
} from '../shared/model.js'

interface CaptureEvents {
  dump: [notice: DumpEvent]
  logs: [rows: LogRecord[]]
  incident: [incident: Incident]
  changed: []
}

export class Capture extends EventEmitter<CaptureEvents> {
  settings: Settings
  sessionId: number | null = null
  private raw?: RawFiles
  private framer = new Framer()
  private window = new RecentWindow()
  private pending: (Frame & { notice?: DumpNotice })[] = []
  private announced = new Map<string, number>()
  private processHeader?: { pid: number; ts: number; name?: string }
  private pendingSize = 0
  private seq = 0
  private cursor = 0
  private detached = false
  private classify: ReturnType<typeof createClassifier>
  private open: Incident[] = []
  private replay = false
  private lastTs = 0
  lastCritical: LogRecord | null = null

  private ordered = false
  constructor(
    readonly store: Store,
    importing = false,
  ) {
    super()
    this.settings = store.settings()
    this.classify = createClassifier(this.settings.rules)
    if (!importing) this.recover()
    this.replay = importing
  }
  get capturing() {
    return this.open.length
  }

  configure(next: Settings) {
    const classify = createClassifier(next.rules)
    this.flush()
    this.store.run('UPDATE config SET value=? WHERE id=1', JSON.stringify(next))
    this.settings = next
    this.classify = classify
    if (this.raw) this.raw.limit = next.rotationMB * MiB
  }

  private recover() {
    const { store } = this
    this.replay = true
    for (const { id } of store.all<{ id: number }>(
      "SELECT id FROM sessions WHERE end IS NULL AND timing='tcp' ORDER BY id",
    )) {
      const session = store.session(id)!
      this.sessionId = id
      this.lastTs = session.lastSeen
      this.seq = session.total
      this.cursor = session.rawBytes
      this.framer = new Framer(this.cursor)
      this.window = new RecentWindow()
      this.open = store.all<Incident>(
        "SELECT * FROM incidents WHERE sessionId=? AND state='collecting'",
        id,
      )
      for (const row of store.all<{ id: number; ts: number }>(
        `SELECT min(id) AS id,min(ts) AS ts FROM logs
        WHERE sessionId=? AND ts>=? GROUP BY ts/1000 ORDER BY ts`,
        id,
        this.lastTs - PRE_MS,
      )) {
        this.window.add(row.id, row.ts)
      }
      for (const { bytes, modified } of RawFiles.tail(store.raw(id), this.cursor)) {
        this.lastTs = Math.max(this.lastTs, modified)
        this.framer.push(bytes, this.lastTs, this.enqueue)
      }
      this.end('Encerramento inesperado · sessão recuperada', this.lastTs)
    }
    this.replay = false
  }

  begin(now = Date.now()) {
    this.detached = false
    if (this.sessionId !== null) {
      this.closeGap(now)
      this.emit('changed')
      return this.sessionId
    }
    this.sessionId = this.store.createSession(this.settings, now)
    this.announced.clear()
    this.processHeader = undefined
    this.raw = new RawFiles(this.store.raw(this.sessionId), this.settings.rotationMB * MiB)
    this.framer = new Framer()
    this.window = new RecentWindow()
    this.seq = 0
    this.cursor = 0
    this.lastTs = now
    this.lastCritical = null
    this.emit('changed')
    return this.sessionId
  }

  beginImport(file: string, start: number, ordered: boolean) {
    this.ordered = ordered
    this.lastTs = start
    this.sessionId = Number(
      this.store.run(
        `INSERT INTO sessions(start,lastSeen,ip,port,firmware,game,plugins,notes,timing,fileName,importedAt)
      VALUES(?,?,'',0,'Não informado','','','',?,?,?)`,
        start,
        start,
        ordered ? 'order' : 'timed',
        file,
        Date.now(),
      ).lastInsertRowid,
    )
    return this.sessionId
  }
  importBatch(rows: Frame[]) {
    for (const row of rows) {
      this.lastTs = row.ts
      this.enqueue(row)
    }
    this.flush()
  }

  receive(chunk: Buffer, ts = Date.now()) {
    if (!this.raw || this.sessionId === null) throw new Error('Nenhuma sessão de captura.')
    this.raw.append(chunk)
    this.lastTs = Math.max(this.lastTs, ts)
    this.framer.push(chunk, this.lastTs, this.enqueue)
  }

  private enqueue = (row: Frame) => {
    const notice = !this.replay && !row.partial ? parseDumpNotice(row.text) : undefined
    this.pending.push(notice ? { ...row, notice } : row)
    this.pendingSize += row.text.length
    // Commit the incident before starting FTP, without waiting for the periodic flush.
    if (notice || this.pending.length >= 1000 || this.pendingSize >= MiB) this.flush()
  }

  private bucket(b: Bucket) {
    this.store.run(
      `INSERT INTO buckets(sessionId,ts,total,errors,warnings,incidents) VALUES(?,?,?,?,?,?)
      ON CONFLICT(sessionId,ts) DO UPDATE SET total=total+excluded.total, errors=errors+excluded.errors,
      warnings=warnings+excluded.warnings, incidents=incidents+excluded.incidents`,
      this.sessionId,
      b.ts,
      b.total,
      b.errors,
      b.warnings,
      b.incidents,
    )
  }

  flush() {
    const sid = this.sessionId
    if (sid === null || !this.pending.length) return
    this.raw?.sync()
    const rows: LogRecord[] = []
    const created: Incident[] = []
    const events: DumpEvent[] = []
    this.store.atomic(() => {
      const buckets = new Map<number, Bucket>()
      let errors = 0,
        warnings = 0
      for (const frame of this.pending) {
        const { text, ts, partial, notice } = frame
        const classified = this.classify(text)
        const { findings } = classified
        const dump = notice?.type === 'path' ? notice : undefined
        const announcement = dump && !this.announced.has(dump.folder)
        // The binary filename can be eboot.bin even when the failing process is
        // the console shell. Prefer the matching PID from the fatal header.
        const header =
          text.startsWith('#') || text.includes('# proc ')
            ? text.match(/^(?:<\d+>)?\s*#\s*proc (ID|name):\s*([\w.$-]{1,96})\s*$/)
            : null
        if (header?.[1] === 'ID') this.processHeader = { pid: Number(header[2]), ts }
        if (header?.[1] === 'name' && this.processHeader && ts - this.processHeader.ts < 1500)
          this.processHeader.name = header[2]
        const name =
          dump && this.processHeader?.pid === dump.pid && ts - this.processHeader.ts < 15000
            ? this.processHeader.name
            : undefined
        const process = name ?? dump?.process ?? classified.process
        const gta = classified.gta || (!!dump && /^PPSA(?:01547|29660|38500)$/.test(dump.title))
        const level = announcement ? 'POSSIBLE CRASH' : classified.level
        if (dump) findings.title = dump.title
        if (notice && notice.type !== 'path') events.push(notice)
        const seq = ++this.seq
        const detail = Object.keys(findings).length ? JSON.stringify(findings) : null
        const id = Number(
          this.store.run(
            `INSERT INTO logs(sessionId,seq,ts,level,text,process,gta,partial,findings)
            VALUES(?,?,?,?,?,?,?,?,?)`,
            sid,
            seq,
            ts,
            level,
            text.includes('\0') ? Buffer.from(text, 'utf8') : text,
            process,
            Number(gta),
            Number(partial),
            detail,
          ).lastInsertRowid,
        )
        const row: LogRecord = { id, sessionId: sid, seq, ts, level, text, process, gta, partial }
        rows.push(row)
        if (!this.ordered) this.window.add(id, ts)
        this.cursor = frame.end
        const t = Math.floor(ts / 1000) * 1000
        const b = buckets.get(t) ?? { ts: t, total: 0, errors: 0, warnings: 0, incidents: 0 }
        b.total++
        if (isError(level)) {
          errors++
          b.errors++
        }
        if (level === 'WARNING') {
          warnings++
          b.warnings++
        }
        if (level === 'CRITICAL' || level === 'POSSIBLE CRASH') this.lastCritical = row
        if (level === 'POSSIBLE CRASH') {
          const result = this.trigger(ts, row, findings, !!announcement)
          if (announcement) {
            if (this.announced.size >= 64) this.announced.delete(this.announced.keys().next().value!)
            this.announced.set(dump.folder, result.item.id)
            events.push({ ...dump, ts, sessionId: sid, incidentId: result.item.id })
          }
          if (result.fresh) {
            created.push(result.item)
            b.incidents++
          }
        } else if (this.open.length && (detail || header?.[1] === 'name')) {
          this.enrich(row, findings)
        }
        buckets.set(t, b)
        for (const d of telemetry(text)) {
          this.store.run('INSERT INTO samples VALUES(?,?,?,?,?,?)', sid, ts, seq, d.metric, d.value, d.unit)
        }
      }
      if (!this.ordered) for (const b of buckets.values()) this.bucket(b)
      this.store.run(
        `UPDATE sessions SET total=?,errors=errors+?,warnings=warnings+?,rawBytes=?,lastSeen=max(lastSeen,?) WHERE id=?`,
        this.seq,
        errors,
        warnings,
        this.cursor,
        this.lastTs,
        sid,
      )
    })
    this.pending = []
    this.pendingSize = 0
    if (!this.replay) {
      for (const event of events) this.emit('dump', event)
      this.emit('logs', rows)
      for (const item of created) this.emit('incident', item)
    }
  }

  private hasDump(item: Incident) {
    for (const id of this.announced.values()) if (id === item.id) return true
    return false
  }
  private related(ts: number, process: string | null, title?: string, onlyPending = false) {
    const active = this.open.filter((i) =>
      this.ordered ? this.seq - (i.triggerSeq ?? 0) <= 12 : i.ts <= ts && ts <= i.until,
    )
    if (this.replay) this.open = active
    const candidates = active.filter(
      (i) =>
        (!onlyPending || !this.hasDump(i)) &&
        (!title ||
          !i.title ||
          !/^(PPSA|CUSA|NPXS)/.test(title) ||
          !/^(PPSA|CUSA|NPXS)/.test(i.title) ||
          i.title === title),
    )
    if (process) {
      const exact = candidates.findLast((i) => i.process?.toLowerCase() === process.toLowerCase())
      if (exact) return exact
      return candidates.findLast((i) => !i.process)
    }
    return candidates.at(-1)
  }

  private enrich(row: LogRecord, findings: Findings) {
    const item = this.related(row.ts, row.process, findings.title, true)
    if (
      !item ||
      row.ts - item.ts > 5000 ||
      (!row.process && this.open.some((i) => i !== item && i.until >= row.ts && !this.hasDump(i)))
    )
      return
    if (!findings.code && !findings.module && !findings.signal && !findings.title && !row.process) return
    this.update(item, row, findings, false)
  }
  private update(item: Incident, row: LogRecord | null, f: Findings, match: boolean) {
    if (match && (row === null ? item.mode === 'auto' : item.mode === 'manual')) item.mode = 'both'
    if (row && match) {
      item.matches++
      item.triggerId ??= row.id
    }
    item.process ??= row?.process ?? null
    item.code ??= f.code ?? null
    item.signal ??= f.signal ?? null
    item.module ??= f.module ?? null
    item.title ??= f.title ?? null
    this.store.run(
      `UPDATE incidents SET mode=?,matches=?,triggerId=?,process=?,code=?,signal=?,module=?,title=? WHERE id=?`,
      item.mode,
      item.matches,
      item.triggerId,
      item.process,
      item.code,
      item.signal,
      item.module,
      item.title,
      item.id,
    )
  }
  private trigger(ts: number, row: LogRecord | null, f: Findings, dump = false) {
    // An already reported application and a new fatal header can share the same
    // 60-second window. Keep their metadata separate, even before the new PID arrives.
    const newHeader =
      dump || (!!row && /^(?:<\d+>)?\s*(?:#\s*signal:|Unhandled Exception\s*:)/i.test(row.text))
    const related = this.related(ts, row?.process ?? null, f.title, newHeader)
    if (related) {
      this.update(related, row, f, true)
      return { item: related, fresh: false }
    }
    const sid = this.sessionId!
    const bound = this.window.lowerBound(ts) ?? 0
    const first = this.ordered
      ? null
      : this.store.get<{ id: number }>(
          `SELECT id FROM logs WHERE sessionId=? AND ts>=? AND id>=? ORDER BY ts,id LIMIT 1`,
          sid,
          ts - PRE_MS,
          bound,
        )
    const id = Number(
      this.store.run(
        `INSERT INTO incidents(sessionId,ts,until,triggerId,triggerSeq,firstId,mode,process,code,module,signal,title,level,matches)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        sid,
        ts,
        this.ordered ? 0 : ts + POST_MS,
        row?.id ?? null,
        row?.seq ?? null,
        first?.id ?? null,
        row ? 'auto' : 'manual',
        row?.process ?? null,
        f.code ?? null,
        f.module ?? null,
        f.signal ?? null,
        f.title ?? null,
        'POSSIBLE CRASH',
        row ? 1 : 0,
      ).lastInsertRowid,
    )
    this.store.run('UPDATE sessions SET incidents=incidents+1 WHERE id=?', sid)
    const item = this.store.incident(id)!
    this.open.push(item)
    return { item, fresh: true }
  }

  manual(now = Date.now()) {
    if (this.sessionId === null) {
      this.begin(now)
      this.detached = true
      this.gap('Marcação sem conexão TCP ativa', now)
    }
    this.flush()
    const ts = Math.max(this.lastTs, now)
    const result = this.store.atomic(() => {
      const mark = this.trigger(ts, null, {})
      this.store.recordMark(mark.item.id, ts, this.seq, 'live')
      if (mark.fresh)
        this.bucket({ ts: Math.floor(ts / 1000) * 1000, total: 0, errors: 0, warnings: 0, incidents: 1 })
      return mark
    })
    if (result.fresh) this.emit('incident', result.item)
    this.emit('changed')
    return result.item
  }

  private closeGap(ts: number) {
    this.store.run(
      'UPDATE gaps SET until=max(ts,?) WHERE sessionId=? AND until IS NULL',
      ts,
      this.sessionId,
    )
  }
  gap(message: string, ts = Date.now()) {
    if (this.sessionId === null) return
    this.framer.flush(this.enqueue)
    this.flush()
    this.store.atomic(() => {
      this.closeGap(ts)
      this.store.run('INSERT INTO gaps(sessionId,ts,message) VALUES(?,?,?)', this.sessionId, ts, message)
      this.store.run(
        'UPDATE sessions SET gaps=gaps+1,lastSeen=max(lastSeen,?) WHERE id=?',
        ts,
        this.sessionId,
      )
    })
    this.emit('changed')
  }

  tick(now = Date.now()) {
    if (this.sessionId === null) return
    this.flush()
    if (this.open.some((item) => item.until < now)) {
      this.store.run(
        "UPDATE incidents SET state='complete' WHERE sessionId=? AND state='collecting' AND until<?",
        this.sessionId,
        now,
      )
      this.open = this.open.filter((i) => i.until >= now)
      if (this.detached && !this.open.length) this.end('Marcação sem conexão', now)
      else this.emit('changed')
    }
  }
  heartbeat(now = Date.now()) {
    if (this.sessionId !== null)
      this.store.run('UPDATE sessions SET lastSeen=max(lastSeen,?) WHERE id=?', now, this.sessionId)
  }
  end(reason: string, now = Date.now()) {
    if (this.sessionId === null) return
    this.framer.flush(this.enqueue)
    this.flush()
    this.raw?.close()
    this.raw = undefined
    const end = Math.max(now, this.lastTs)
    this.store.atomic(() => {
      this.closeGap(end)
      this.store.run(
        `UPDATE incidents SET state=CASE WHEN until<=? THEN 'complete' ELSE 'interrupted' END
        WHERE sessionId=? AND state='collecting'`,
        end,
        this.sessionId,
      )
      this.store.run(
        'UPDATE sessions SET end=?,lastSeen=?,reason=? WHERE id=?',
        end,
        end,
        reason,
        this.sessionId,
      )
    })
    this.sessionId = null
    this.open = []
    this.detached = false
    this.emit('changed')
  }
  // Stop writes if a disk error leaves the batch state uncertain. The next
  // process recovers using the last committed cursor, never a partial retry.
  abandon() {
    try {
      this.raw?.close()
    } finally {
      this.pending = []
      this.raw = undefined
      this.sessionId = null
      this.open = []
    }
  }
}
