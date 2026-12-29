import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express, { type ErrorRequestHandler } from 'express'
import { Server } from 'socket.io'
import { ZodError } from 'zod'
import { buildApi } from './api.js'
import { Runtime, type Options } from './runtime.js'
import { InputError } from './rules.js'
import type { LogRecord } from '../shared/model.js'

export async function startMonitor(opts: Options) {
  const app = express()
  app.disable('x-powered-by')
  const http = createServer(app)
  let ready = false
  let closed = false
  app.use((_req, res, next) => {
    if (!ready) {
      res.sendStatus(503)
      return
    }
    next()
  })
  // Reserve the local address before opening SQLite or connecting to the console.
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port, '127.0.0.1', () => {
      http.off('error', reject)
      resolve()
    })
  })
  const port = (http.address() as AddressInfo).port
  const hosts = new Set(['localhost:' + port, '127.0.0.1:' + port])
  if (opts.lab) hosts.add('127.0.0.1:5173')
  const allowed = (host?: string, origin?: string) =>
    !!host && hosts.has(host) && (!origin || origin === 'http://' + host)
  const io = new Server(http, {
    serveClient: false,
    transports: ['websocket'],
    maxHttpBufferSize: 16384,
    allowRequest: (req, callback) => callback(null, allowed(req.headers.host, req.headers.origin)),
  })
  let runtime: Runtime
  try {
    runtime = new Runtime(opts)
  } catch (e) {
    await io.close()
    throw e
  }

  const close = async () => {
    if (closed) return
    closed = true
    ready = false
    const closing = io.close()
    http.closeAllConnections()
    await runtime.close()
    await closing
  }
  app.use((req, res, next) => {
    if (!allowed(req.headers.host, req.headers.origin) || req.header('Sec-Fetch-Site') === 'cross-site') {
      res.status(403).end()
      return
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self' ws://" + req.headers.host,
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; '),
    )
    next()
  })
  app.use(
    '/api',
    buildApi(runtime, () => {
      void close()
    }),
  )
  app.use(
    express.static(opts.web, {
      dotfiles: 'deny',
      setHeaders: (res, path) => {
        if (path.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store')
      },
    }),
  )
  const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent || res.destroyed) {
      res.end()
      return
    }
    if (err instanceof InputError) {
      res.status(400).json({ error: err.message })
      return
    }
    if (err instanceof ZodError) {
      const key = err.issues[0]?.path.join('.')
      const msg =
        err.issues[0]?.code === 'custom'
          ? err.issues[0].message
          : 'Valor inválido' + (key ? ' em ' + key : '') + '. Revise os campos.'
      res.status(400).json({ error: msg })
      return
    }
    if (err.status === 400 || err.status === 413) {
      res.status(err.status).json({ error: 'Conteúdo inválido ou muito extenso.' })
      return
    }
    console.error('Falha local', err.code ?? err.name)
    res.status(500).json({ error: 'Falha ao acessar os dados locais.' })
  }
  app.use(handleError)
  io.on('connection', (socket) => {
    socket.emit('snapshot', runtime.snapshot())
    let queued: LogRecord[] | undefined
    const send = () => {
      if (socket.connected && queued) socket.emit('logs', queued)
      queued = undefined
    }
    const onRows = (rows: LogRecord[]) => {
      if (socket.conn.transport.writable) {
        socket.emit('logs', rows)
        return
      }
      // Retain one pending batch during a slow write, even when it follows an
      // incident notification. Clients detect older gaps via seq and SQLite.
      if (!queued) socket.conn.transport.once('ready', send)
      queued = rows
    }
    runtime.on('logs', onRows)
    socket.once('disconnect', () => {
      runtime.off('logs', onRows)
      socket.conn.transport.off('ready', send)
    })
  })
  runtime.on('snapshot', (status) => io.emit('snapshot', status))
  runtime.on('incident', (incident) => io.emit('incident', incident))
  runtime.on('changed', () => io.emit('changed'))
  ready = true
  runtime.start()
  return { runtime, port, close, http }
}
