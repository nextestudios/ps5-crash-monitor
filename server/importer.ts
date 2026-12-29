import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { Worker } from 'node:worker_threads'
import type { Request } from 'express'
import type { Store } from './database.js'
import { Capture } from './capture.js'
import { InputError } from './rules.js'
import { MiB } from './stream.js'

export class Importer {
  private running?: Promise<number>
  private worker?: Worker
  constructor(private store: Store) {}
  async load(req: Request, file: string) {
    if (this.running) throw new InputError('Já existe uma importação em andamento.')
    if (!req.is('application/octet-stream')) throw new InputError('Envie um arquivo de registros.')
    const extension = file.toLowerCase().split('.').at(-1)!
    if (
      !/^(log|txt|csv|json)$/.test(extension) ||
      !file ||
      file.length > 255 ||
      /[\\/\x00-\x1f]/.test(file)
    )
      throw new InputError('Selecione um arquivo LOG, TXT, CSV ou JSON.')
    const limit = extension === 'json' ? 16 : 128
    const len = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(len) || len <= 0 || len > limit * MiB)
      throw new InputError('Escolha um arquivo entre 1 byte e ' + limit + ' MB.')
    const path = join(this.store.dir, 'upload-' + randomUUID() + '.part')
    this.running = this.process(req, path, extension, file, len)
    try {
      return await this.running
    } finally {
      this.running = undefined
      this.worker = undefined
      rmSync(path, { force: true })
    }
  }

  private async process(req: Request, path: string, extension: string, file: string, size: number) {
    let n = 0
    await pipeline(
      req,
      new Transform({
        transform(data, _enc, cb) {
          n += data.length
          cb(n > size ? new InputError('Tamanho inválido.') : null, data)
        },
      }),
      createWriteStream(path, { flags: 'wx', flush: true }),
    )
    if (n !== size) throw new InputError('Arquivo incompleto.')
    const capture = new Capture(this.store, true)
    let id: number | undefined
    try {
      const end = await new Promise<number>((resolve, reject) => {
        const worker = (this.worker = new Worker(new URL('./import-worker.js', import.meta.url), {
          workerData: { path, extension, size },
          resourceLimits: { maxOldGenerationSizeMb: 256 },
        }))
        worker.once('error', () =>
          reject(new InputError('Falha ao ler o arquivo. Verifique o conteúdo e o tamanho.')),
        )
        worker.once('exit', () => reject(new InputError('Importação interrompida.')))
        worker.on('message', (msg) => {
          try {
            if (msg.error) throw new InputError(msg.error)
            if (msg.done) {
              resolve(msg.end)
              return
            }
            if (msg.rows) capture.importBatch(msg.rows)
            else id = capture.beginImport(file, msg.start, msg.ordered)
            setImmediate(() => worker.postMessage(true))
          } catch (e) {
            reject(e)
          }
        })
      })
      if (!id) throw new InputError('Arquivo sem registros.')
      const dir = this.store.raw(id)
      mkdirSync(dir, { recursive: true })
      renameSync(path, join(dir, '00000001.log'))
      this.store.run('UPDATE sessions SET rawBytes=? WHERE id=?', size, id)
      capture.end('Arquivo importado', end)
      return id
    } catch (e) {
      await this.worker?.terminate()
      if (id) this.store.discardImport(id)
      throw e
    }
  }
  async close() {
    if (this.worker) await this.worker.terminate()
    await this.running?.catch(() => {})
  }
}
