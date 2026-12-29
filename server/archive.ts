import { createReadStream, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Findings, Incident } from '../shared/model.js'
import { POST_MS, PRE_MS } from '../shared/model.js'
import { InputError } from './rules.js'
import type { Store } from './database.js'
import { requireRow } from './reader.js'

export function markArchive(store: Store, id: number, seq: number) {
  const s = requireRow(store.session(id))
  if (s.end === null) throw new InputError('A sessão ainda está ativa. Use a marcação em tempo real.')
  const row = requireRow(
    store.get<{ id: number; ts: number; process: string | null; findings: string | null }>(
      'SELECT id,ts,process,findings FROM logs WHERE sessionId=? AND seq=?',
      id,
      seq,
    ),
  )
  const ordered = s.timing === 'order'
  const f: Findings = row.findings ? JSON.parse(row.findings) : {}
  const until = ordered ? 0 : row.ts + POST_MS
  const state = ordered || until <= s.end ? 'complete' : 'interrupted'
  return store.atomic(() => {
    const overlap = ordered
      ? store.get<Incident>(
          'SELECT * FROM incidents WHERE sessionId=? AND abs(triggerSeq-?)<=12 AND (process IS NULL OR ? IS NULL OR process=?) ORDER BY abs(triggerSeq-?) LIMIT 1',
          id,
          seq,
          row.process,
          row.process,
          seq,
        )
      : store.get<Incident>(
          'SELECT * FROM incidents WHERE sessionId=? AND abs(ts-?)<=? AND (process IS NULL OR ? IS NULL OR process=?) ORDER BY abs(ts-?) LIMIT 1',
          id,
          row.ts,
          POST_MS,
          row.process,
          row.process,
          row.ts,
        )
    if (overlap) {
      store.run(
        "UPDATE incidents SET mode=CASE WHEN mode='auto' THEN 'both' ELSE mode END,pinned=1 WHERE id=?",
        overlap.id,
      )
      store.recordMark(overlap.id, row.ts, seq, 'archive')
      return store.incident(overlap.id)!
    }
    const first = ordered
      ? null
      : store.get<{ id: number }>(
          'SELECT id FROM logs WHERE sessionId=? AND ts>=? ORDER BY ts,id LIMIT 1',
          id,
          row.ts - PRE_MS,
        )
    const key = Number(
      store.run(
        `INSERT INTO incidents(sessionId,ts,until,triggerId,triggerSeq,firstId,mode,state,process,code,signal,module,title,level)
      VALUES(?,?,?,?,?,?,'manual',?,?,?,?,?,?,'POSSIBLE CRASH')`,
        id,
        row.ts,
        until,
        row.id,
        seq,
        first?.id ?? null,
        state,
        row.process,
        f.code ?? null,
        f.signal ?? null,
        f.module ?? null,
        f.title ?? null,
      ).lastInsertRowid,
    )
    store.run('UPDATE sessions SET incidents=incidents+1 WHERE id=?', id)
    if (!ordered)
      store.run(
        'UPDATE buckets SET incidents=incidents+1 WHERE sessionId=? AND ts=?',
        id,
        Math.floor(row.ts / 1000) * 1000,
      )
    store.recordMark(key, row.ts, seq, 'archive')
    return store.incident(key)!
  })
}

// Stream only bytes accounted for in the committed session snapshot.
export async function* originalFiles(dir: string, bytes: number) {
  let left = bytes
  for (const file of readdirSync(dir)
    .filter((name) => /^\d{8}\.log$/.test(name))
    .sort()) {
    if (!left) return
    for await (const data of createReadStream(join(dir, file), { end: left - 1 })) {
      left -= data.length
      yield data
    }
  }
  if (left > 0) throw new Error('Arquivo bruto incompleto.')
}
