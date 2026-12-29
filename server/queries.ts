import { Worker } from 'node:worker_threads'
import type { Response } from 'express'
import { InputError } from './rules.js'
import type { Job } from './jobs.js'
import type { LogFilter } from '../shared/model.js'
import type { Format } from './export.js'

const source = new URL('./reader-worker.js', import.meta.url)
export class Queries {
  private next = 0
  private pending = new Map<number, { resolve: (data: unknown) => void; reject: (reason: Error) => void }>()
  private worker?: Worker
  private streams = new Set<Worker>()
  constructor(private path: string) {}
  private start() {
    const worker = new Worker(source, { workerData: { path: this.path } })
    worker.on('message', ({ id, result, error }) => {
      const request = this.pending.get(id)
      if (!request) return
      if (error) request.reject(new InputError(error))
      else request.resolve(result)
      this.pending.delete(id)
    })
    const stop = () => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const q of this.pending.values()) q.reject(new Error('A leitura do histórico foi interrompida.'))
      this.pending.clear()
    }
    worker.on('error', stop)
    worker.on('exit', stop)
    return worker
  }
  query<T>(job: Job, res?: Response): Promise<T> {
    if (this.pending.size >= 32)
      throw new InputError('Muitas consultas. Aguarde a conclusão das anteriores.')
    const id = ++this.next
    const cancel = new Int32Array(new SharedArrayBuffer(4))
    this.worker ??= this.start()
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (data) => resolve(data as T), reject })
      res?.once('close', () => {
        if (this.pending.delete(id)) {
          Atomics.store(cancel, 0, 1)
          reject(new InputError('Consulta cancelada.'))
        }
      })
      this.worker!.postMessage({ id, job, cancel })
    })
  }
  export(filter: LogFilter, format: Format, res: Response) {
    if (this.streams.size >= 2)
      throw new InputError('Duas exportações em andamento. Tente de novo em instantes.')
    const worker = new Worker(source, { workerData: { path: this.path, filter, format } })
    this.streams.add(worker)
    res.once('close', () => {
      this.streams.delete(worker)
      void worker.terminate()
    })
    const error = (message: string) => {
      if (!res.headersSent) {
        res.removeHeader('Content-Disposition')
        res.status(400).type('text').end(message)
      } else res.destroy()
    }
    worker.once('error', () => error('Falha ao exportar o histórico.'))
    worker.on('message', ({ chunk, done, error: message }) => {
      if (message) {
        error(message)
        return
      }
      if (done) {
        res.end(chunk)
        return
      }
      const ack = () => worker.postMessage(true)
      if (res.write(chunk)) ack()
      else res.once('drain', ack)
    })
  }
  async close() {
    await Promise.all([...this.streams, this.worker].map((w) => w?.terminate()))
  }
}
