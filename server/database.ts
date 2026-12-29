import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { mkdirSync, readdirSync, statSync, rmSync, rmdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Session, Settings, Incident } from '../shared/model.js'
import { defaults, settingsSchema } from './rules.js'
import { MiB } from './stream.js'

const schema = `
CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, start INTEGER NOT NULL, end INTEGER, lastSeen INTEGER NOT NULL,
  reason TEXT, ip TEXT NOT NULL, port INTEGER NOT NULL, firmware TEXT NOT NULL,
  game TEXT NOT NULL, plugins TEXT NOT NULL, notes TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
  warnings INTEGER NOT NULL DEFAULT 0, incidents INTEGER NOT NULL DEFAULT 0, gaps INTEGER NOT NULL DEFAULT 0,
  rawBytes INTEGER NOT NULL DEFAULT 0, timing TEXT NOT NULL DEFAULT 'tcp', fileName TEXT, importedAt INTEGER
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, ts INTEGER NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL, process TEXT,
  gta INTEGER NOT NULL, partial INTEGER NOT NULL, findings TEXT
);
CREATE INDEX IF NOT EXISTS log_by_id ON logs(sessionId,id);
CREATE INDEX IF NOT EXISTS log_by_seq ON logs(sessionId,seq);
CREATE INDEX IF NOT EXISTS log_by_time ON logs(sessionId,ts);
CREATE INDEX IF NOT EXISTS log_by_level ON logs(sessionId,level,id);
CREATE INDEX IF NOT EXISTS log_by_process ON logs(sessionId,process,id) WHERE process IS NOT NULL;
CREATE INDEX IF NOT EXISTS log_by_gta ON logs(sessionId,id) WHERE gta=1;
CREATE INDEX IF NOT EXISTS log_by_evidence ON logs(sessionId,ts) WHERE findings IS NOT NULL;
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL, until INTEGER NOT NULL, triggerId INTEGER, triggerSeq INTEGER, firstId INTEGER, mode TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'collecting', process TEXT, code TEXT, module TEXT, signal TEXT, title TEXT,
  level TEXT NOT NULL, matches INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS incident_by_session ON incidents(sessionId,ts);
CREATE INDEX IF NOT EXISTS incident_state ON incidents(state,until);
CREATE TABLE IF NOT EXISTS manual_marks (
  incidentId INTEGER PRIMARY KEY REFERENCES incidents(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL, seq INTEGER NOT NULL, source TEXT NOT NULL CHECK(source IN ('live','archive'))
);
CREATE TABLE IF NOT EXISTS reports (
  incidentId INTEGER PRIMARY KEY REFERENCES incidents(id) ON DELETE CASCADE,
  markdown TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gaps (
  sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL, message TEXT NOT NULL, until INTEGER
);
CREATE INDEX IF NOT EXISTS gap_by_session ON gaps(sessionId,ts);
CREATE TABLE IF NOT EXISTS samples (
  sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL, seq INTEGER NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sample_by_metric ON samples(sessionId,metric,ts);
CREATE TABLE IF NOT EXISTS buckets (
  sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts INTEGER NOT NULL,
  total INTEGER NOT NULL, errors INTEGER NOT NULL, warnings INTEGER NOT NULL, incidents INTEGER NOT NULL,
  PRIMARY KEY(sessionId,ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pending_cleanup (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS ftp_captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incidentId INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  sessionId INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  title TEXT NOT NULL, folder TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER,
  state TEXT NOT NULL DEFAULT 'waiting', message TEXT NOT NULL DEFAULT '',
  dumpBytes INTEGER NOT NULL DEFAULT 0, reportBytes INTEGER NOT NULL DEFAULT 0,
  UNIQUE(sessionId,folder)
);
CREATE INDEX IF NOT EXISTS ftp_by_incident ON ftp_captures(incidentId);
CREATE TABLE IF NOT EXISTS daily_files (
  name TEXT PRIMARY KEY, day TEXT NOT NULL, imported INTEGER NOT NULL,
  bytes INTEGER NOT NULL, records INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_by_day ON daily_files(day,name);
CREATE TABLE IF NOT EXISTS daily_progress (
  sessionId INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, throughSeq INTEGER NOT NULL
);
PRAGMA user_version=4;`

export class Store {
  readonly db: DatabaseSync
  readonly path: string
  private statements = new Map<string, StatementSync>()
  constructor(readonly dir: string) {
    mkdirSync(join(dir, 'raw'), { recursive: true })
    this.path = join(dir, 'monitor.sqlite')
    this.db = new DatabaseSync(this.path, { timeout: 5000 })
    this.db.exec(
      'PRAGMA foreign_keys=ON; PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA journal_size_limit=8388608; PRAGMA temp_store=MEMORY;',
    )
    const version = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version
    if (version > 4) throw new Error('Banco criado por uma versão mais nova.')
    if (version === 1)
      this.atomic(() =>
        this.db.exec(`
      ALTER TABLE sessions ADD COLUMN timing TEXT NOT NULL DEFAULT 'tcp';
      ALTER TABLE sessions ADD COLUMN fileName TEXT;
      ALTER TABLE sessions ADD COLUMN importedAt INTEGER;
      ALTER TABLE incidents ADD COLUMN triggerSeq INTEGER;
      UPDATE incidents SET triggerSeq=(SELECT seq FROM logs WHERE id=triggerId);
      PRAGMA user_version=2;`),
      )
    if (version === 1 || version === 2)
      this.atomic(() =>
        this.db.exec(`
      ALTER TABLE gaps ADD COLUMN until INTEGER;
      -- Old gaps have no known duration. Keep them as point-in-time events.
      UPDATE gaps SET until=ts;
      PRAGMA user_version=3;`),
      )
    this.db.exec(schema)
    this.run('INSERT OR IGNORE INTO config VALUES(1,?)', JSON.stringify(defaults))
    this.finishCleanup()
    for (const row of this.all<{ id: number }>(
      "SELECT id FROM sessions WHERE end IS NULL AND timing!='tcp'",
    ))
      this.discardImport(row.id)
    for (const name of readdirSync(this.dir)) {
      if (/^upload-[a-f\d-]{36}\.part$/.test(name)) rmSync(join(this.dir, name), { force: true })
    }
  }
  discardImport(id: number) {
    this.atomic(() => {
      const res = this.run("DELETE FROM sessions WHERE id=? AND timing!='tcp' AND end IS NULL", id)
      if (res.changes) this.run('INSERT INTO pending_cleanup VALUES(?)', id)
    })
    this.finishCleanup()
  }
  raw(id: number) {
    return join(this.dir, 'raw', String(id))
  }
  ftpDir(sessionId: number) {
    return join(this.dir, 'ftp', String(sessionId))
  }
  ftpFile(sessionId: number, id: number, kind: 'dump' | 'report') {
    return join(this.ftpDir(sessionId), id + (kind === 'dump' ? '.prosperodmp' : '-report.log'))
  }
  stmt(sql: string) {
    let s = this.statements.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.statements.set(sql, s)
    }
    return s
  }
  get<T>(sql: string, ...args: SQLInputValue[]) {
    return this.stmt(sql).get(...args) as T | undefined
  }
  all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.stmt(sql).all(...args) as T[]
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.stmt(sql).run(...args)
  }
  atomic<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
  }
  settings(): Settings {
    return settingsSchema.parse(
      JSON.parse(this.get<{ value: string }>('SELECT value FROM config WHERE id=1')!.value),
    )
  }
  session(id: number) {
    return this.get<Session>('SELECT * FROM sessions WHERE id=?', id)
  }
  latest() {
    return this.get<Session>("SELECT * FROM sessions WHERE timing='tcp' ORDER BY id DESC LIMIT 1")
  }
  incident(id: number) {
    return this.get<Incident>('SELECT * FROM incidents WHERE id=?', id)
  }
  recordMark(incidentId: number, ts: number, seq: number, source: 'live' | 'archive') {
    // Keep the first manual observation even when an automatic signal is
    // grouped with it, or when the user clicks twice.
    this.run(
      'INSERT OR IGNORE INTO manual_marks(incidentId,ts,seq,source) VALUES(?,?,?,?)',
      incidentId,
      ts,
      seq,
      source,
    )
  }
  createSession(s: Settings, now: number) {
    const id = this.run(
      'INSERT INTO sessions(start,lastSeen,ip,port,firmware,game,plugins,notes) VALUES(?,?,?,?,?,?,?,?)',
      now,
      now,
      s.ip,
      s.port,
      s.firmware,
      s.game,
      s.plugins,
      s.notes,
    ).lastInsertRowid
    return Number(id)
  }
  private finishCleanup() {
    for (const { id } of this.all<{ id: number }>('SELECT id FROM pending_cleanup')) {
      const folder = this.raw(id)
      if (existsSync(folder)) {
        for (const name of readdirSync(folder)) {
          if (/^\d{8}\.log$/.test(name)) rmSync(join(folder, name), { force: true })
        }
        if (!readdirSync(folder).length) {
          // Only remove a known, empty directory created by this monitor.
          rmdirSync(folder)
        }
      }
      const ftp = this.ftpDir(id)
      if (existsSync(ftp)) {
        for (const name of readdirSync(ftp)) {
          if (/^\d+(?:\.prosperodmp|-report\.log)(?:\.part)?$/.test(name))
            rmSync(join(ftp, name), { force: true })
        }
        if (!readdirSync(ftp).length) rmdirSync(ftp)
      }
      this.run('DELETE FROM pending_cleanup WHERE id=?', id)
    }
  }
  usage() {
    const raw = this.get<{ bytes: number }>(
      'SELECT COALESCE(sum(rawBytes),0) AS bytes FROM sessions',
    )!.bytes
    let db = 0
    for (const ext of ['', '-wal', '-shm']) {
      try {
        db += statSync(this.path + ext).size
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
    }
    const ftp = this.get<{ bytes: number }>(
      'SELECT COALESCE(sum(dumpBytes+reportBytes),0) AS bytes FROM ftp_captures',
    )!.bytes
    return raw + db + ftp
  }
  maintain(settings: Settings, now: number, archiveFirst = false) {
    this.finishCleanup()
    const limit = settings.storageMB * MiB
    const cutoff = now - settings.retentionDays * 86400000
    let used = this.usage()
    const eligible = this.all<{
      id: number
      end: number
    }>(
      `SELECT id,coalesce(importedAt,end) AS end FROM sessions s
      WHERE end IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM incidents i WHERE i.sessionId=s.id AND (i.pinned=1 OR i.state='collecting'))
      AND NOT EXISTS (SELECT 1 FROM ftp_captures f WHERE f.sessionId=s.id AND f.finished IS NULL)
      AND (?=0 OR s.total<=coalesce((SELECT throughSeq FROM daily_progress WHERE sessionId=s.id),0))
      ORDER BY end,id`,
      Number(archiveFirst),
    )
    if (used > limit) {
      this.db.exec(
        'PRAGMA wal_checkpoint(PASSIVE); PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE)',
      )
      used = this.usage()
    }
    for (const { id, end } of eligible) {
      if (end >= cutoff && used <= limit) break
      this.atomic(() => {
        this.run('INSERT INTO pending_cleanup VALUES(?)', id)
        this.run('DELETE FROM sessions WHERE id=?', id)
      })
      this.finishCleanup()
      this.db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE)')
      used = this.usage()
    }
    return used
  }
  close() {
    if (this.db.isOpen) this.db.close()
  }
}
