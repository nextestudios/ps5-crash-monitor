import { EventEmitter } from 'node:events'
import type { Incident, LogRecord, Report, Settings, Snapshot } from '../shared/model.js'
import { Store } from './database.js'
import { Importer } from './importer.js'
import { Capture } from './capture.js'
import { Connection } from './connection.js'
import { DailyArchive } from './daily.js'
import { FtpCaptures } from './ftp.js'
import { Queries } from './queries.js'
import { InputError, createClassifier } from './rules.js'
import { MiB } from './stream.js'
import { markdown } from './export.js'
import { toLog } from './reader.js'

export interface Options {
  dir: string
  port: number
  web: string
  lab?: { port: number; ftpPort?: number; backoffMs?: number; autoConnect?: boolean }
  shutdownToken?: string
}

export class Runtime extends EventEmitter<{
  snapshot: [snapshot: Snapshot]
  logs: [rows: LogRecord[]]
  changed: []
  incident: [incident: Incident]
}> {
  readonly store: Store
  readonly capture: Capture
  readonly importer: Importer
  readonly link: Connection
  readonly queries: Queries
  readonly daily: DailyArchive
  readonly ftp: FtpCaptures
  private used = 0
  private fatal: string | null = null
  private warning: string | null = null
  private rate: { ts: number; count: number }[] = []
  private outbound: LogRecord[] = []
  private outboundSize = 0
  private timers: NodeJS.Timeout[] = []
  private saving?: Promise<void>
  private reportsVersion = 0
  private reportWarning: string | null = null
  private stopped = false

  get settings() {
    return this.capture.settings
  }
  constructor(readonly opts: Options) {
    super()
    this.store = new Store(opts.dir)
    this.capture = new Capture(this.store)
    this.daily = new DailyArchive(this.store)
    this.ftp = new FtpCaptures(this.store, () => this.notify())
    this.importer = new Importer(this.store)
    this.queries = new Queries(this.store.path)
    if (opts.lab) {
      this.capture.configure({
        ...this.settings,
        ip: '127.0.0.1',
        port: opts.lab.port,
        ftpPort: opts.lab.ftpPort ?? 2121,
        ftpEnabled: !!opts.lab.ftpPort,
        autoConnect: opts.lab.autoConnect ?? true,
        timeoutMs: 1000,
      })
    }
    this.link = new Connection(() => this.settings, opts.lab?.backoffMs)
    this.link.on('connected', () =>
      this.guard(() => {
        this.capture.begin()
      }),
    )
    this.link.on('lost', (reason) =>
      this.guard(() => {
        this.capture.gap(reason)
        if (!this.settings.reconnect) this.capture.end('Conexão encerrada')
      }),
    )
    this.link.on('data', (data, ts) => this.guard(() => this.capture.receive(data, ts)))
    this.link.on('state', () => this.publish())
    this.capture.on('dump', (event) => this.ftp.handle(event, this.settings))
    this.capture.on('logs', (rows) => {
      this.daily.request()
      this.rate.push({ ts: Date.now(), count: rows.length })
      for (const row of rows) {
        this.outbound.push(row)
        this.outboundSize += row.text.length
      }
      if (this.outbound.length > 2500 || this.outboundSize > MiB) {
        this.outbound = this.outbound.slice(-1000)
        this.outboundSize = this.outbound.reduce((n, r) => n + r.text.length, 0)
        while (this.outboundSize > MiB && this.outbound.length > 1)
          this.outboundSize -= this.outbound.shift()!.text.length
      }
    })
    this.capture.on('incident', (incident) => {
      this.emit('incident', incident)
      this.notify()
    })
    this.capture.on('changed', () => {
      this.notify()
      this.saveReports()
    })
    const last = this.store.latest()
    if (last) {
      const row = this.store.db
        .prepare(
          `SELECT id,sessionId,seq,ts,level,text,process,gta,partial FROM logs
        WHERE sessionId=? AND level IN ('POSSIBLE CRASH','CRITICAL') ORDER BY id DESC LIMIT 1`,
        )
        .get(last.id)
      if (row) this.capture.lastCritical = toLog(row as unknown as Parameters<typeof toLog>[0])
    }
    this.maintain()
    this.saveReports()
  }

  start() {
    void this.daily.flush()
    this.timers.push(
      setInterval(() => void this.daily.flush(), 500),
      setInterval(
        () =>
          this.guard(() => {
            this.capture.tick()
            this.sendLogs()
          }),
        100,
      ),
      setInterval(() => {
        this.link.tick()
        this.publish()
      }, 1000),
      setInterval(
        () =>
          this.guard(() => {
            this.capture.heartbeat()
            this.used = this.store.usage()
          }),
        5000,
      ),
      setInterval(() => {
        this.maintain()
        this.saveReports()
      }, 60000),
    )
    if (this.settings.autoConnect && this.settings.ip) this.connect()
  }
  private sendLogs() {
    if (this.outbound.length) {
      this.emit('logs', this.outbound)
      this.outbound = []
      this.outboundSize = 0
    }
  }
  private guard<T>(fn: () => T): T | undefined {
    if (this.fatal || this.stopped) return
    try {
      return fn()
    } catch (e) {
      this.fatal =
        'Coleta suspensa por erro de armazenamento. Verifique o espaço livre e reinicie para recuperar a sessão.'
      console.error('Erro de captura', (e as NodeJS.ErrnoException).code ?? 'SQLite')
      this.link.disconnect()
      try {
        this.capture.abandon()
      } catch {
        /* Preserve the original failure. */
      }
      this.publish()
    }
  }
  private maintain() {
    try {
      this.used = this.store.maintain(this.settings, Date.now(), true)
      this.warning = null
    } catch {
      this.warning = 'Não foi possível concluir a retenção. Confira as permissões da pasta de dados.'
    }
  }
  private saveReports() {
    if (this.fatal) return
    this.reportsVersion++
    if (this.saving) return
    this.saving = Promise.resolve()
      .then(async () => {
        let cursor = 0
        let version = this.reportsVersion
        for (;;) {
          if (this.fatal) return
          const row = this.store.get<{ id: number }>(
            `SELECT i.id FROM incidents i LEFT JOIN reports r ON i.id=r.incidentId
          WHERE i.id>? AND i.state!='collecting' AND r.incidentId IS NULL ORDER BY i.id LIMIT 1`,
            cursor,
          )
          if (!row) {
            this.reportWarning = null
            return
          }
          const result = await this.queries.query<Report>({ op: 'report', id: row.id })
          // The session or incident may have been edited while the worker read
          // its previous snapshot. Re-read outstanding reports in that case.
          if (version !== this.reportsVersion) {
            version = this.reportsVersion
            cursor = 0
            continue
          }
          this.store.run(
            'INSERT OR REPLACE INTO reports SELECT id,? FROM incidents WHERE id=?',
            markdown(result),
            row.id,
          )
          cursor = row.id
        }
      })
      .catch(() => {
        this.reportWarning =
          'Falha ao salvar o diagnóstico. As evidências permanecem no histórico. Nova tentativa em até um minuto.'
      })
      .finally(() => {
        this.saving = undefined
      })
  }
  snapshot(): Snapshot {
    const now = Date.now()
    this.rate = this.rate.filter((v) => v.ts > now - 1000)
    const { ip, port, firmware, storageMB } = this.settings
    const limitBytes = storageMB * MiB
    const session = this.store.latest() ?? null
    const last = this.capture.lastCritical
    return {
      now,
      lab: !!this.opts.lab,
      ftpAvailable: !this.opts.lab || !!this.opts.lab.ftpPort,
      ip,
      port,
      firmware,
      link: this.link.state,
      session,
      lastCritical:
        last && session?.id === last.sessionId ? { ...last, text: last.text.slice(0, 512) } : null,
      rate: this.rate.reduce((n, v) => n + v.count, 0),
      usedBytes: this.used,
      limitBytes,
      storageWarning:
        this.fatal ??
        this.daily.warning ??
        this.ftp.warning ??
        this.warning ??
        this.reportWarning ??
        (this.used > limitBytes
          ? 'Limite excedido. Sessões em andamento e incidentes protegidos são preservados. Revise a retenção.'
          : null),
      capturing: this.capture.capturing,
    }
  }
  private publish() {
    if (!this.stopped) this.emit('snapshot', this.snapshot())
  }
  notify() {
    this.publish()
    this.emit('changed')
  }
  requireDisk() {
    if (this.fatal) throw new InputError(this.fatal)
  }
  manual() {
    this.requireDisk()
    const item = this.guard(() => this.capture.manual())
    if (!item) throw new InputError(this.fatal ?? 'A captura está encerrada.')
    return item
  }
  connect() {
    this.requireDisk()
    if (!this.settings.ip) throw new InputError('Informe o IP do PS5 em Configurações antes de conectar.')
    this.link.connect()
  }
  disconnect(reason = 'Desconexão manual') {
    this.link.disconnect()
    this.guard(() => this.capture.end(reason))
    this.sendLogs()
    this.publish()
  }
  validateFtp(ip: string, port: number) {
    if (this.opts.lab && (ip !== '127.0.0.1' || port !== this.opts.lab.ftpPort))
      throw new InputError('FTP indisponível fora do simulador local configurado.')
    if (!this.opts.lab && ip.startsWith('127.'))
      throw new InputError('Use o IPv4 do console na rede local.')
  }
  validateEndpoint(ip: string, port: number) {
    if (this.opts.lab && (ip !== '127.0.0.1' || port !== this.opts.lab.port))
      throw new InputError('O laboratório só aceita o simulador local configurado.')
    if (!this.opts.lab && ip.startsWith('127.'))
      throw new InputError('Use o IPv4 da rede local do console. Loopback é reservado ao laboratório.')
  }
  configure(next: Settings) {
    this.requireDisk()
    this.validateEndpoint(next.ip, next.port)
    if (next.ftpEnabled) this.validateFtp(next.ip, next.ftpPort)
    createClassifier(next.rules)
    if (!next.ftpEnabled || next.ip !== this.settings.ip || next.ftpPort !== this.settings.ftpPort)
      this.ftp.cancel()
    const changed = next.ip !== this.settings.ip || next.port !== this.settings.port
    const reconnect =
      changed &&
      !!next.ip &&
      (this.link.state.phase !== 'offline' || (!this.settings.ip && next.autoConnect))
    if (changed) this.disconnect('Destino TCP alterado')
    else if (!next.reconnect && this.link.state.retryAt) this.disconnect('Reconexão desativada')
    this.guard(() => this.capture.configure(next))
    this.requireDisk()
    if (reconnect) this.connect()
    this.maintain()
    this.notify()
  }
  imported() {
    this.daily.request()
    void this.daily.flush()
    this.used = this.store.usage()
    this.notify()
    this.saveReports()
  }
  invalidateSession(id: number) {
    this.store.run(
      'DELETE FROM reports WHERE incidentId IN (SELECT id FROM incidents WHERE sessionId=?)',
      id,
    )
    this.saveReports()
  }
  invalidateReport(id: number) {
    this.store.run('DELETE FROM reports WHERE incidentId=?', id)
    this.saveReports()
  }
  async close() {
    for (const timer of this.timers) clearInterval(timer)
    this.disconnect('Monitor encerrado')
    this.stopped = true
    await this.ftp.close()
    await this.importer.close()
    await this.daily.flush(true)
    await this.saving
    this.saveReports()
    await this.saving
    await this.queries.close()
    this.store.close()
  }
}
