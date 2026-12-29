import { createReadStream, readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { parse } from 'csv-parse'
import { Framer, maxLine, type Frame } from './stream.js'

const { path, extension, size } = workerData as { path: string; extension: string; size: number }
const port = parentPort!
const iso = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:?\d\d))\]?(?:\s|$)/i
const timestamp = (value: unknown) => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8640000000000000)
    return value
  const match = typeof value === 'string' ? iso.exec(value) : null
  if (!match) return 0
  const valueISO = match[1]
  const [year, month, day] = valueISO.slice(0, 10).split('-').map(Number)
  // Date.parse may normalize e.g. 31 February to March. An invalid date
  // must fall back to ordered lines, never a manufactured time window.
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    Number(valueISO.slice(11, 13)) > 23
  )
    return 0
  const n = Date.parse(valueISO)
  return Number.isFinite(n) && n > 0 ? n : 0
}
function fromObject(text: unknown, ts: unknown, partial = false): Frame {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxLine) throw new Error('Linha inválida.')
  return { text, ts: timestamp(ts), partial, end: size }
}
let jsonRows: unknown[] | undefined
async function* records(): AsyncGenerator<Frame> {
  if (extension === 'json') {
    if (!jsonRows) {
      const rows = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as unknown
      if (!Array.isArray(rows)) throw new Error('Lista esperada.')
      jsonRows = rows
    }
    for (const value of jsonRows) {
      const r = value as Record<string, unknown>
      yield fromObject(r.text ?? r.message, r.ts ?? r.timestamp, r.partial === true)
    }
    return
  }
  if (extension === 'csv') {
    const input = createReadStream(path)
    const parser = input.pipe(
      parse({ columns: true, bom: true, skip_empty_lines: true, max_record_size: 2 * maxLine + 1024 }),
    )
    input.on('error', (e) => parser.destroy(e))
    try {
      for await (const r of parser) {
        const text = r.registro ?? r.text ?? r.message
        yield fromObject(text, r.horario_utc ?? r.ts ?? r.timestamp, r.parcial === 'sim')
      }
    } finally {
      input.destroy()
    }
    return
  }
  const framer = new Framer()
  const frames: Frame[] = []
  function line(r: Frame) {
    const written = r.text.replace(/^\uFEFF/, '')
    r.ts = timestamp(written)
    const prefix =
      extension === 'txt'
        ? written.match(
            /^(?:\S+)?(?:  S\d+)?  #\d+  \[(?:INFO|SUCCESS|ERROR|POSSIBLE CRASH|DEBUG|WARNING|CRITICAL)\]  /,
          )
        : null
    if (prefix) r.text = written.slice(prefix[0].length)
    frames.push(r)
  }
  for await (const data of createReadStream(path)) {
    framer.push(data, 0, line)
    yield* frames
    frames.length = 0
  }
  framer.flush(line)
  yield* frames
}
async function run() {
  let count = 0,
    first = 0,
    last = 0
  let ordered = false
  for await (const r of records()) {
    if (count === 0) first = r.ts
    if (!r.ts || r.ts < last) ordered = true
    last = r.ts
    if (++count > 1_000_000) throw new Error('Limite de um milhão de linhas.')
  }
  if (!count) throw new Error('Sem registros.')
  port.postMessage({ start: ordered ? 0 : first, ordered })
  await once(port, 'message')
  let rows: Frame[] = []
  let length = 0
  for await (const r of records()) {
    if (ordered) r.ts = 0
    rows.push(r)
    length += r.text.length
    if (rows.length >= 500 || length >= 512 * 1024) {
      port.postMessage({ rows })
      await once(port, 'message')
      rows = []
      length = 0
    }
  }
  if (rows.length) {
    port.postMessage({ rows })
    await once(port, 'message')
  }
  port.postMessage({ done: true, end: ordered ? 0 : last })
}
run()
  .catch(() =>
    port.postMessage({
      error: 'Arquivo vazio, muito extenso ou inválido. Confira as colunas, os campos e o formato.',
    }),
  )
  .finally(() => port.close())
