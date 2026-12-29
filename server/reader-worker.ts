import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { execute, type Job } from './jobs.js'
import { readLogs } from './reader.js'
import { serialize } from './export.js'
import { InputError } from './rules.js'

const db = new DatabaseSync(workerData.path, { readOnly: true, timeout: 5000 })
const port = parentPort!
const describe = (err: unknown) =>
  err instanceof InputError ? err.message : 'Não foi possível ler o histórico local.'

async function stream() {
  try {
    const { filter, format } = workerData
    let buffer = ''
    for (const part of serialize(readLogs(db, filter, true), format)) {
      buffer += part
      if (buffer.length >= 64 * 1024) {
        port.postMessage({ chunk: buffer })
        buffer = ''
        await once(port, 'message')
      }
    }
    port.postMessage({ chunk: buffer, done: true })
  } catch (e) {
    port.postMessage({ error: describe(e) })
  } finally {
    db.close()
    port.close()
  }
}
if (workerData.format) void stream()
else
  port.on('message', ({ id, job, cancel }: { id: number; job: Job; cancel: Int32Array }) => {
    try {
      if (Atomics.load(cancel, 0)) return
      db.exec('BEGIN')
      const result = execute(db, job, cancel)
      db.exec('COMMIT')
      port.postMessage({ id, result })
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK')
      port.postMessage({ id, error: describe(e) })
    }
  })
