import express, { type Request, type Response } from 'express'
import { z } from 'zod'
import { levels, type Report, type Session } from '../shared/model.js'
import {
  endpointSchema,
  InputError,
  notesSchema,
  settingsSchema,
  sessionSchema,
  compileSearch,
} from './rules.js'
import { Runtime } from './runtime.js'
import { probe } from './connection.js'
import { probeFtp } from './ftp.js'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DailyFile, FtpCapture } from '../shared/model.js'
import { measurements, requireRow, series } from './reader.js'
import { formats, markdown } from './export.js'
import { markArchive, originalFiles } from './archive.js'
import { pipeline } from 'node:stream/promises'

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const flag = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional()
const filterSchema = z.object({
  sessionId: id,
  incidentId: id.optional(),
  before: id.optional(),
  after: id.optional(),
  through: z.coerce.number().int().nonnegative().optional(),
  minSeq: id.optional(),
  maxSeq: z.coerce.number().int().nonnegative().optional(),
  level: z.enum(levels).optional(),
  process: z.string().max(128).optional(),
  gta: flag,
  forward: flag,
  q: z.string().max(256).optional(),
  regex: flag,
  limit: z.coerce.number().int().min(1).max(2000).optional(),
})
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  sessionId: id.optional(),
})

export function buildApi(runtime: Runtime, shutdown: () => void) {
  const api = express.Router()
  const { store, queries } = runtime
  const endpoint = (path: string, handler: (req: Request, res: Response) => unknown) => {
    api.get(path, async (req, res) => {
      const data = await handler(req, res)
      if (!res.headersSent && !res.destroyed) res.json(data)
    })
  }
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  api.use((req, res, next) => {
    const type = req.path === '/import' ? 'application/octet-stream' : 'application/json'
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (!req.is(type) || req.header('X-PS5-Monitor') !== 'local')
    ) {
      res.status(403).json({ error: 'Solicitação inválida.' })
      return
    }
    next()
  })
  api.use(express.json({ limit: '256kb' }))
  endpoint('/health', () => ({ app: 'ps5-crash-monitor', lab: !!runtime.opts.lab, ready: true }))
  endpoint('/snapshot', () => runtime.snapshot())
  endpoint('/settings', () => runtime.settings)
  api.put('/settings', (req, res) => {
    const settings = settingsSchema.parse(req.body)
    runtime.configure(settings)
    res.json(settings)
  })
  api.post('/connect', (_req, res) => {
    runtime.connect()
    res.json(runtime.snapshot())
  })
  api.post('/disconnect', (_req, res) => {
    runtime.disconnect()
    res.json(runtime.snapshot())
  })
  let testing = false
  let testingFtp = false
  api.post('/ftp/probe', async (req, res) => {
    if (testingFtp) throw new InputError('Já há um teste de FTP em andamento.')
    const { ip, port } = endpointSchema.strict().parse(req.body)
    runtime.validateFtp(ip, port)
    testingFtp = true
    try {
      res.json(await probeFtp({ ip, port }))
    } finally {
      testingFtp = false
    }
  })
  api.post('/probe', async (req, res) => {
    if (testing) throw new InputError('Um teste de conexão já está em andamento.')
    const config = endpointSchema.parse(req.body)
    runtime.validateEndpoint(config.ip, config.port)
    if (
      runtime.link.state.since &&
      config.ip === runtime.settings.ip &&
      config.port === runtime.settings.port
    ) {
      res.json({ ok: true, message: 'Já existe uma conexão TCP ativa com este endereço.' })
      return
    }
    testing = true
    try {
      res.json(await probe({ ...config, timeoutMs: runtime.settings.timeoutMs }))
    } finally {
      testing = false
    }
  })
  api.post('/import', async (req, res) => {
    runtime.requireDisk()
    const key = await runtime.importer.load(req, z.string().max(255).parse(req.query.file))
    runtime.imported()
    res.json(store.session(key))
  })
  api.post('/mark', (_req, res) => {
    res.json(runtime.manual())
  })
  endpoint('/daily', (req) => {
    const { page, size } = pageSchema.parse(req.query)
    return runtime.daily.list(page, size)
  })
  api.get('/daily/:name', async (req, res) => {
    const name = z
      .string()
      .regex(/^\d{4}-\d\d-\d\d(?:-importado-S\d+)?\.txt$/)
      .parse(req.params.name)
    const row = requireRow(store.get<DailyFile>('SELECT * FROM daily_files WHERE name=? AND bytes>0', name))
    const file = join(runtime.daily.dir, name)
    const info = await stat(file).catch(() => null)
    if (!info?.isFile() || info.size < row.bytes)
      throw new InputError('O TXT diário não está disponível no disco.')
    res.attachment(name).type('text/plain; charset=utf-8').setHeader('Content-Length', row.bytes)
    await pipeline(createReadStream(file, { end: row.bytes - 1 }), res)
  })
  endpoint('/logs', (req, res) => queries.query({ op: 'logs', filter: filterSchema.parse(req.query) }, res))
  endpoint('/processes', (req, res) =>
    queries.query({ op: 'processes', id: id.parse(req.query.sessionId) }, res),
  )
  api.get('/export', (req, res) => {
    const filter = filterSchema.parse(req.query)
    requireRow(store.session(filter.sessionId))
    if (filter.regex && filter.q) compileSearch(filter.q)
    const format = z.enum(formats).parse(req.query.format)
    const types = { log: 'text/plain', txt: 'text/plain', csv: 'text/csv', json: 'application/json' }
    res.attachment(
      'ps5-' +
        (filter.incidentId ? 'incidente-' + filter.incidentId : 'sessao-' + filter.sessionId) +
        '.' +
        format,
    )
    res.type(types[format] + '; charset=utf-8')
    queries.export(filter, format, res)
  })
  endpoint('/series', (req) => {
    const sid = id.parse(req.query.sessionId)
    const s = requireRow(store.session(sid))
    const minutes = z.enum(['1', '5', '15', '60']).parse(req.query.minutes ?? '5')
    const step = Number(minutes) * 1000
    const end = s.end ?? Date.now()
    const start = Math.floor(end / step) * step - 59 * step
    return { step, start, end, buckets: series(store.db, sid, start, step) }
  })
  endpoint('/telemetry', (req) => measurements(store.db, id.parse(req.query.sessionId)))
  for (const table of ['sessions', 'incidents'] as const) {
    endpoint('/' + table, (req) => {
      const { page, size, sessionId } = pageSchema.parse(req.query)
      const filter = table === 'incidents' && sessionId
      const visible =
        table === 'sessions'
          ? "(timing='tcp' OR end IS NOT NULL)"
          : "sessionId NOT IN (SELECT id FROM sessions WHERE timing!='tcp' AND end IS NULL)"
      const base = ' FROM ' + table + ' WHERE ' + visible + (filter ? ' AND sessionId=?' : '')
      const values = filter ? [filter] : []
      const total = store.get<{ n: number }>('SELECT count(*) AS n' + base, ...values)!.n
      const items = store.all(
        'SELECT *' + base + ' ORDER BY id DESC LIMIT ? OFFSET ?',
        ...values,
        size,
        (page - 1) * size,
      )
      return { items, total }
    })
  }
  endpoint('/compare', (req, res) => {
    const ids = z
      .string()
      .regex(/^\d+(,\d+){1,3}$/)
      .parse(req.query.ids)
      .split(',')
      .map((v) => id.parse(v))
    return queries.query({ op: 'compare', ids }, res)
  })
  endpoint('/sessions/:id', (req) => requireRow(store.session(id.parse(req.params.id))))
  api.post('/sessions/:id/mark', (req, res) => {
    runtime.requireDisk()
    const item = markArchive(store, id.parse(req.params.id), id.parse(req.body.seq))
    runtime.invalidateReport(item.id)
    runtime.notify()
    res.json(item)
  })
  api.get('/sessions/:id/raw', async (req, res) => {
    const s = requireRow(store.session(id.parse(req.params.id)))
    if (s.timing !== 'tcp' && s.end === null) throw new InputError('Aguarde a conclusão da importação.')
    const ext = s.fileName?.match(/\.(log|txt|json|csv)$/i)?.[1].toLowerCase() ?? 'log'
    res.attachment('ps5-original-' + s.id + '.' + ext).type('application/octet-stream')
    res.setHeader('Content-Length', s.rawBytes)
    await pipeline(originalFiles(store.raw(s.id), s.rawBytes), res)
  })
  api.patch('/sessions/:id', (req, res) => {
    const sid = id.parse(req.params.id)
    const session = requireRow<Session>(store.session(sid))
    const data = sessionSchema.partial().strict().parse(req.body)
    const { firmware, game, plugins, notes } = { ...session, ...data }
    store.atomic(() => {
      store.run(
        'UPDATE sessions SET firmware=?,game=?,plugins=?,notes=? WHERE id=?',
        firmware,
        game,
        plugins,
        notes,
        sid,
      )
      runtime.invalidateSession(sid)
    })
    runtime.notify()
    res.json(store.session(sid))
  })
  endpoint('/incidents/:id', (req, res) =>
    queries.query({ op: 'report', id: id.parse(req.params.id) }, res),
  )
  api.get('/incidents/:id/ftp/:capture/:kind', async (req, res) => {
    const key = id.parse(req.params.id)
    const fileId = id.parse(req.params.capture)
    const kind = z.enum(['dump', 'report']).parse(req.params.kind)
    const row = requireRow(
      store.get<FtpCapture>(
        'SELECT * FROM ftp_captures WHERE incidentId=? AND id=? AND finished IS NOT NULL',
        key,
        fileId,
      ),
    )
    const location = store.ftpFile(row.sessionId, row.id, kind)
    const bytes = kind === 'dump' ? row.dumpBytes : row.reportBytes
    if (!bytes || (await stat(location).catch(() => null))?.size !== bytes)
      throw new InputError('Arquivo ausente ou incompleto no computador.')
    const suffix =
      kind === 'report' ? '-report.log' : (row.state === 'saved' ? '' : '-nao-confirmado') + '.prosperodmp'
    res
      .attachment('ps5-incidente-' + key + '-' + fileId + suffix)
      .type('application/octet-stream')
      .setHeader('Content-Length', bytes)
    await pipeline(createReadStream(location), res)
  })
  api.patch('/incidents/:id', (req, res) => {
    const key = id.parse(req.params.id)
    const item = requireRow(store.incident(key))
    const { notes, pinned } = z
      .object({ notes: notesSchema.optional(), pinned: z.boolean().optional() })
      .strict()
      .parse(req.body)
    store.run(
      'UPDATE incidents SET notes=?,pinned=? WHERE id=?',
      notes ?? item.notes,
      Number(pinned ?? item.pinned),
      key,
    )
    runtime.notify()
    res.json(store.incident(key))
  })
  api.get('/incidents/:id/diagnostic', async (req, res) => {
    const key = id.parse(req.params.id)
    const saved = store.get<{ markdown: string }>('SELECT markdown FROM reports WHERE incidentId=?', key)
    const content = saved?.markdown ?? markdown(await queries.query<Report>({ op: 'report', id: key }, res))
    res
      .attachment('ps5-diagnostico-' + key + '.md')
      .type('text/markdown; charset=utf-8')
      .send(content)
  })
  api.post('/shutdown', (req, res) => {
    if (
      !runtime.opts.shutdownToken ||
      req.header('Origin') ||
      req.header('X-Shutdown-Token') !== runtime.opts.shutdownToken
    ) {
      res.status(403).json({ error: 'Use Encerrar.bat.' })
      return
    }
    res.json({ ok: true })
    setImmediate(shutdown)
  })
  api.use((_req, res) => {
    res.status(404).json({ error: 'Rota não encontrada.' })
  })
  return api
}
