import { mkdir, open, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as yieldThread } from 'node:timers/promises'
import type { DailyFile, DailyList, LogRecord, Session } from '../shared/model.js'
import type { Store } from './database.js'
import { MiB } from './stream.js'

type Pending = Pick<Session, 'id' | 'timing' | 'importedAt'> & { cursor: number }
type Line = Pick<LogRecord, 'ts' | 'seq' | 'level'> & { text: string | Uint8Array }
const pad = (v: number) => String(v).padStart(2, '0')
export function localTimestamp(ts: number) {
  const offset = -new Date(ts).getTimezoneOffset()
  const n = Math.abs(offset)
  return (
    new Date(ts + offset * 60000).toISOString().slice(0, -1) +
    (offset >= 0 ? '+' : '-') +
    pad(Math.floor(n / 60)) +
    ':' +
    pad(n % 60)
  )
}

// SQLite holds a per-session committed sequence and a per-file byte offset.
// If the process dies after appending but before COMMIT, only the uncommitted
// tail is replaced next time. Nothing is queued in RAM while the disk is busy.
export class DailyArchive {
  readonly dir: string
  warning: string | null = null
  private dirty = true
  private running?: Promise<void>
  private retryAt = 0

  constructor(private store: Store) {
    this.dir = join(store.dir, 'diarios')
  }

  request() {
    this.dirty = true
  }

  flush(force = false) {
    if (this.running) return this.running
    if (!this.dirty || (!force && Date.now() < this.retryAt)) return Promise.resolve()
    this.running = this.drain()
      .catch(() => {
        this.warning =
          'Falha ao salvar o TXT diário. Verifique o espaço e a pasta data/diarios. O monitor tentará novamente.'
        this.retryAt = Date.now() + 15_000
        this.dirty = true
      })
      .finally(() => {
        this.running = undefined
      })
    return this.running
  }

  private async drain() {
    await mkdir(this.dir, { recursive: true })
    for (;;) {
      this.dirty = false
      const s = this.store
        .get<Pending>(`SELECT s.id,s.timing,s.importedAt,coalesce(p.throughSeq,0) AS cursor
        FROM sessions s LEFT JOIN daily_progress p ON p.sessionId=s.id
        WHERE (s.timing='tcp' OR s.end IS NOT NULL) AND s.total>coalesce(p.throughSeq,0)
        ORDER BY s.id LIMIT 1`)
      if (!s) {
        this.warning = null
        this.retryAt = 0
        return
      }
      await this.writeBatch(s)
      await yieldThread()
    }
  }

  private async writeBatch(s: Pending) {
    const lines: string[] = []
    let day = ''
    let bytes = 0
    let last = s.cursor
    const rows = this.store
      .stmt('SELECT seq,ts,level,text FROM logs WHERE sessionId=? AND seq>? ORDER BY seq LIMIT 2000')
      .iterate(s.id, s.cursor) as unknown as Iterable<Line>
    for (const row of rows) {
      const ts = row.ts ? localTimestamp(row.ts) : ''
      const key = (ts || localTimestamp(s.importedAt!)).slice(0, 10)
      if (day && day !== key) break
      day = key
      const source = typeof row.text === 'string' ? row.text : Buffer.from(row.text).toString('utf8')
      const text = source.replaceAll('\r', '\\r').replaceAll('\n', '\\n')
      const line = ts + '  S' + s.id + '  #' + row.seq + '  [' + row.level + ']  ' + text + '\r\n'
      lines.push(line)
      bytes += Buffer.byteLength(line)
      last = row.seq
      if (bytes >= MiB) break
    }
    if (!day || last === s.cursor) throw new Error('Sequência de registros indisponível.')
    const imported = s.timing === 'tcp' ? 0 : s.id
    const name = day + (imported ? '-importado-S' + s.id : '') + '.txt'
    const file = join(this.dir, name)
    const disk = await statfs(this.dir)
    if (disk.bavail * disk.bsize < bytes + 64 * MiB) throw new Error('Espaço insuficiente.')
    const current = this.store.get<DailyFile>('SELECT * FROM daily_files WHERE name=?', name)
    const committed = current?.bytes ?? 0
    const output = await open(file, committed ? 'r+' : 'a+', 0o600)
    try {
      const info = await output.stat()
      if (!info.isFile() || info.size < committed || (!current && info.size !== 0))
        throw new Error('TXT diário ausente ou alterado.')
      if (!current) this.store.run('INSERT INTO daily_files VALUES(?,?,?,0,0)', name, day, imported)
      if (info.size > committed) await output.truncate(committed)
      const chunk = Buffer.from(lines.join(''))
      let position = 0
      while (position < chunk.length) {
        const result = await output.write(chunk, position, chunk.length - position, committed + position)
        if (!result.bytesWritten) throw new Error('Falha ao gravar o TXT.')
        position += result.bytesWritten
      }
      await output.sync()
    } finally {
      await output.close()
    }
    this.store.atomic(() => {
      this.store.run(
        'UPDATE daily_files SET bytes=bytes+?,records=records+? WHERE name=?',
        bytes,
        lines.length,
        name,
      )
      this.store.run(
        'INSERT INTO daily_progress VALUES(?,?) ON CONFLICT(sessionId) DO UPDATE SET throughSeq=excluded.throughSeq',
        s.id,
        last,
      )
    })
  }

  list(page: number, limit: number): DailyList {
    const stats = this.store.get<{ total: number; bytes: number }>(
      'SELECT count(*) AS total,coalesce(sum(bytes),0) AS bytes FROM daily_files WHERE bytes>0',
    )!
    const items = this.store.all<DailyFile>(
      'SELECT * FROM daily_files WHERE bytes>0 ORDER BY day DESC,name DESC LIMIT ? OFFSET ?',
      limit,
      (page - 1) * limit,
    )
    return { ...stats, items, warning: this.warning }
  }
}
