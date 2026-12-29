import { Client, FTPError } from 'basic-ftp'
import { mkdir, open, rename, rm, statfs } from 'node:fs/promises'
import { rmSync, statSync } from 'node:fs'
import { Writable } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import type { FtpCapture, Settings } from '../shared/model.js'
import { dumpRoots, type DumpEvent } from './dump-notice.js'
import type { Store } from './database.js'
import { MiB } from './stream.js'

type Start = Extract<DumpEvent, { type: 'path' }>
type Result = Pick<FtpCapture, 'state' | 'message'>
type Target = { ip: string; port: number }
const reportName = 'report.log'
const notFound = (e: unknown) => e instanceof FTPError && e.code === 550
class TransferError extends Error {}
class GrowingFile extends TransferError {}

function explain(error: unknown) {
  if (error instanceof TransferError) return error.message
  if (error instanceof FTPError) {
    if (error.code === 530) return 'O servidor recusou o acesso FTP anônimo.'
    if (notFound(error)) return 'Pasta ou arquivo ausente no FTP. O PS5 pode ter feito a limpeza.'
    return 'O servidor FTP recusou a operação de leitura (' + error.code + ').'
  }
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'ECONNREFUSED':
      return 'Conexão FTP recusada. Confira se o ftpsrv está ativo e verifique a porta.'
    case 'ENOSPC':
      return 'Não há espaço livre para a cópia no computador.'
    case 'EACCES':
    case 'EPERM':
      return 'Verifique a permissão para salvar na pasta local de dados.'
    default:
      return 'A leitura FTP foi interrompida ou excedeu o tempo limite. Verifique a rede e o ftpsrv.'
  }
}

async function login(client: Client, target: Target) {
  await client.connect(target.ip, target.port)
  await client.login('anonymous', 'guest')
  await client.send('TYPE I')
}

async function selectDirectory(client: Client, folder?: string) {
  for (const root of dumpRoots) {
    try {
      await client.cd(folder ? root + '/' + folder : root)
      return true
    } catch (e) {
      if (!notFound(e)) throw e
    }
  }
  return false
}

export async function probeFtp(target: Target) {
  const client = new Client(2200)
  const stop = setTimeout(() => client.close(), 5000)
  try {
    await login(client, target)
    const ok = await selectDirectory(client)
    return {
      ok,
      message: ok
        ? 'FTP conectado. A pasta de relatórios está acessível para consulta.'
        : 'FTP conectado, mas a pasta de relatórios não foi encontrada ou não está acessível.',
    }
  } catch (e) {
    return { ok: false, message: explain(e) }
  } finally {
    clearTimeout(stop)
    client.close()
  }
}

async function size(client: Client, file: string) {
  try {
    const n = await client.size(file)
    if (!Number.isSafeInteger(n) || n < 0) throw new TransferError('Tamanho inválido informado pelo FTP.')
    return n
  } catch (e) {
    if (notFound(e)) return 0
    throw e
  }
}

// FTP 226, byte count and fsync are all required before publishing a file.
// A remote file growing during RETR must not overrun its quota or become a valid dump.
async function retrieve(client: Client, remote: string, dest: string, expected: number) {
  const part = dest + '.part'
  const output = await open(part, 'wx', 0o600)
  let bytes = 0
  let written = Promise.resolve()
  const sink = new Writable({
    write(chunk: Buffer, _enc, done) {
      bytes += chunk.length
      if (bytes > expected) return done(new GrowingFile('O arquivo mudou durante a transferência.'))
      written = output.writeFile(chunk)
      written.then(() => done(), done)
    },
  })
  try {
    const response = await client.downloadTo(sink, remote)
    if (![226, 250].includes(response.code) || bytes !== expected) return false
    await output.sync()
    return true
  } finally {
    await written.catch(() => {})
    await output.close()
  }
}

const missing = 'O arquivo não ficou disponível a tempo. O PS5 pode tê-lo removido.'
const interrupted = 'A transferência foi interrompida. Os registros da sessão foram preservados.'

class Transfer {
  private client = new Client(3000, { allowSeparateTransferHost: false })
  private cancelled = false
  confirmed = false
  deleted = false
  private readonly started = performance.now()
  private reportBytes = 0
  private dumpBytes = 0
  private readonly dump: string
  private readonly report: string
  constructor(
    readonly notice: Start,
    readonly id: number,
    private store: Store,
    private settings: Settings,
    private changed: () => void,
  ) {
    this.dump = store.ftpFile(notice.sessionId, id, 'dump')
    this.report = store.ftpFile(notice.sessionId, id, 'report')
  }

  cancel() {
    this.cancelled = true
    this.client.close()
  }
  private update(fields: Result, final = false) {
    this.store.run(
      'UPDATE ftp_captures SET state=?,message=?,finished=?,dumpBytes=?,reportBytes=? WHERE id=?',
      fields.state,
      fields.message,
      final ? Date.now() : null,
      this.dumpBytes,
      this.reportBytes,
      this.id,
    )
    this.changed()
  }

  private async optionalReport(final = false) {
    if ((this.reportBytes && !final) || this.cancelled || this.deleted) return
    try {
      const n = await size(this.client, reportName)
      if (
        n &&
        n !== this.reportBytes &&
        n <= 4 * MiB &&
        (await retrieve(this.client, reportName, this.report, n))
      ) {
        await rename(this.report + '.part', this.report)
        this.reportBytes = n
      }
    } catch {
      // The companion file is optional. Its absence must never hide a saved dump.
    } finally {
      await rm(this.report + '.part', { force: true }).catch(() => {})
    }
  }

  private async connect() {
    await login(this.client, { ip: this.settings.ip, port: this.settings.ftpPort })
  }
  private async copy(): Promise<Result> {
    const destination = this.store.ftpDir(this.notice.sessionId)
    await Promise.all([this.connect(), mkdir(destination, { recursive: true })])
    let selected = false
    let previous = 0
    let stableSince = 0
    let lastReport = -Infinity
    let requested = false
    let retries = 0
    const elapsed = () => performance.now() - this.started
    while (!this.cancelled && !this.deleted && elapsed() < 10_000) {
      if (this.client.closed) {
        await this.connect()
        selected = false
      }
      if (!selected) selected = await selectDirectory(this.client, this.notice.folder)
      if (!selected) {
        await wait(100)
        continue
      }

      const n = await size(this.client, this.notice.file)
      if (n !== previous) {
        previous = n
        stableSince = elapsed()
      }
      if (n > this.settings.ftpMaxMB * MiB) {
        await this.optionalReport(true)
        throw new TransferError('O binário ultrapassa o limite por arquivo nas configurações de FTP.')
      }

      // Open the control connection on prepare(). Prefer the explicit completion
      // marker. With no marker, keep a size-checked copy and label it unverified.
      const ready = this.confirmed
      if (n && (ready || (elapsed() - stableSince >= 400 && n !== this.dumpBytes))) {
        const volume = await statfs(destination)
        if (volume.bavail * volume.bsize < n + 64 * MiB)
          throw new TransferError('Espaço insuficiente no PC para copiar e manter a reserva de 64 MB.')
        if (this.cancelled || this.deleted) break
        if (!requested) {
          this.update({ state: 'transferring', message: 'Recebendo o relatório binário do PS5…' })
          requested = true
        }
        const temp = this.dump + '.part'
        try {
          if (await retrieve(this.client, this.notice.file, this.dump, n)) {
            const after = this.deleted ? 0 : await size(this.client, this.notice.file)
            if (!after || after === n) {
              await rename(temp, this.dump)
              this.dumpBytes = n
              if (ready) {
                await this.optionalReport(true)
                return { state: 'saved', message: 'Transferência concluída e tamanho conferido.' }
              }
              retries = 0
            } else if (++retries >= 3) {
              throw new TransferError('O tamanho do binário não estabilizou durante a leitura.')
            }
          } else if (++retries >= 3) {
            throw new TransferError('O tamanho recebido não corresponde ao anunciado pelo FTP.')
          }
        } catch (error) {
          const transient =
            error instanceof GrowingFile ||
            (error instanceof FTPError && [425, 426, 450, 550].includes(error.code)) ||
            ['ECONNRESET', 'EPIPE'].includes((error as NodeJS.ErrnoException).code ?? '')
          if (!transient || ++retries >= 3) throw error
          this.client.close()
          previous = 0
        } finally {
          await rm(temp, { force: true })
        }
      } else if (elapsed() - lastReport > 450) {
        lastReport = elapsed()
        await this.optionalReport()
      }
      await wait(this.confirmed ? 55 : 85)
    }
    throw new TransferError(missing)
  }

  async run() {
    const timeout = setTimeout(() => this.cancel(), 120_000)
    try {
      const result = await this.copy()
      this.update(result, true)
    } catch (e) {
      const message = this.cancelled ? interrupted : explain(e)
      this.update(
        this.dumpBytes
          ? {
              state: 'unverified',
              message: 'Cópia sem confirmação de término pelo PS5. O binário pode estar incompleto.',
            }
          : {
              state: this.cancelled ? 'interrupted' : 'failed',
              message: this.reportBytes ? 'Somente report.log salvo. ' + message : message,
            },
        true,
      )
    } finally {
      this.client.close()
      clearTimeout(timeout)
    }
  }
}

export class FtpCaptures {
  private jobs = new Map<number, { transfer: Transfer; done: Promise<void> }>()
  warning: string | null = null
  constructor(
    private store: Store,
    private changed: () => void,
  ) {
    // Never reconnect for stale notices on startup. Only names assigned by this
    // monitor are eligible for cleanup. An atomically renamed file can survive.
    for (const item of store.all<FtpCapture>('SELECT * FROM ftp_captures WHERE finished IS NULL')) {
      const local = (kind: 'report' | 'dump') => {
        const path = store.ftpFile(item.sessionId, item.id, kind)
        try {
          rmSync(path + '.part', { force: true })
          return statSync(path, { throwIfNoEntry: false })?.size ?? 0
        } catch {
          return 0
        }
      }
      const dump = local('dump')
      store.run(
        'UPDATE ftp_captures SET finished=?,state=?,message=?,dumpBytes=?,reportBytes=? WHERE id=?',
        Date.now(),
        dump ? 'unverified' : 'interrupted',
        interrupted,
        dump,
        local('report'),
        item.id,
      )
    }
  }
  handle(event: DumpEvent, settings: Settings) {
    if (!settings.ftpEnabled || !settings.ip) return
    try {
      if (event.type !== 'path') {
        const active = [...this.jobs.values()].map((v) => v.transfer)
        if (event.type === 'finished') {
          // Completion has no PID. Never apply it to unrelated concurrent dumps.
          const waiting = active.filter((job) => !job.confirmed && !job.deleted)
          if (waiting.length === 1) waiting[0].confirmed = true
        } else {
          for (const job of active) if (job.notice.folder === event.folder) job.deleted = true
        }
        return
      }
      const record = this.store.run(
        'INSERT OR IGNORE INTO ftp_captures(incidentId,sessionId,title,folder,started,message) VALUES(?,?,?,?,?,?)',
        event.incidentId,
        event.sessionId,
        event.title,
        event.folder,
        event.ts,
        'Aguardando o arquivo no PS5…',
      )
      if (!record.changes) return
      const id = Number(record.lastInsertRowid)
      if (this.jobs.size >= 2) {
        this.store.run(
          "UPDATE ftp_captures SET finished=?,state='failed',message=? WHERE id=?",
          Date.now(),
          'Duas transferências já estão em andamento.',
          id,
        )
      } else {
        const transfer = new Transfer(event, id, this.store, settings, this.changed)
        const done = transfer
          .run()
          .catch(() => this.warn())
          .finally(() => {
            this.jobs.delete(id)
          })
        this.jobs.set(id, { transfer, done })
      }
      this.changed()
    } catch {
      // An optional transfer failure must not enter the TCP disk-error guard.
      this.warn()
    }
  }
  private warn() {
    this.warning = 'Não foi possível registrar o estado da cópia FTP. A coleta TCP continua.'
  }
  cancel() {
    for (const { transfer } of this.jobs.values()) transfer.cancel()
  }
  async close() {
    this.cancel()
    await Promise.all([...this.jobs.values()].map((v) => v.done))
  }
}
