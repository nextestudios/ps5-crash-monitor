import type { DatabaseSync } from 'node:sqlite'
import type { LogFilter } from '../shared/model.js'
import { compare, logPage, report } from './reader.js'

export type Job =
  | { op: 'logs'; filter: LogFilter }
  | { op: 'report'; id: number }
  | { op: 'processes'; id: number }
  | { op: 'compare'; ids: number[] }

export function execute(db: DatabaseSync, job: Job, cancel: Int32Array) {
  switch (job.op) {
    case 'logs':
      return logPage(db, job.filter, cancel)
    case 'report':
      return report(db, job.id)
    case 'processes':
      return db
        .prepare(
          'SELECT DISTINCT process FROM logs WHERE sessionId=? AND process IS NOT NULL ORDER BY process LIMIT 1000',
        )
        .all(job.id)
        .map((r) => String(r.process))
    case 'compare':
      return job.ids.map((id) => compare(db, id))
  }
}
