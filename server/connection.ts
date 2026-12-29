import { EventEmitter } from 'node:events'
import { Socket } from 'node:net'
import type { LinkState, Settings } from '../shared/model.js'

type Endpoint = Pick<Settings, 'ip' | 'port' | 'timeoutMs'>
interface Events {
  state: [state: LinkState]
  connected: []
  data: [chunk: Buffer, ts: number]
  lost: [message: string]
}

export function tcpMessage(code?: string) {
  switch (code) {
    case 'ETIMEDOUT':
      return 'Tempo limite ao conectar (ETIMEDOUT). Confira o IP e a rede.'
    case 'ECONNREFUSED':
      return 'Conexão recusada (ECONNREFUSED). Confira a porta e o klogsrv.'
    case 'ECONNRESET':
      return 'A conexão foi redefinida pelo destino (ECONNRESET).'
    case 'ENETUNREACH':
    case 'EHOSTUNREACH':
      return 'Destino inacessível (' + code + '). Verifique a rede local.'
    default:
      return code ? 'Erro na conexão TCP (' + code + ').' : 'O destino encerrou a conexão TCP.'
  }
}
const initial = (): LinkState => ({
  phase: 'offline',
  since: null,
  lastData: null,
  error: null,
  retryAt: null,
  attempt: 0,
})
export const backoff = (attempt: number, base = 1000) =>
  Math.min(30000, base * 2 ** Math.min(10, Math.max(0, attempt - 1)))

export class Connection extends EventEmitter<Events> {
  state = initial()
  private socket?: Socket
  private retry?: NodeJS.Timeout
  private deadline?: NodeJS.Timeout
  private failures = 0
  private active = false
  constructor(
    private config: () => Settings,
    private base = 1000,
    private createSocket = () => new Socket(),
  ) {
    super()
  }

  private change(fields: Partial<LinkState>) {
    this.state = { ...this.state, ...fields }
    this.emit('state', this.state)
  }
  connect() {
    if (this.socket) return
    this.active = true
    clearTimeout(this.retry)
    this.attempt()
  }
  private attempt() {
    if (!this.active) return
    const { ip, port, timeoutMs } = this.config()
    const socket = this.createSocket()
    this.socket = socket
    this.change({
      phase: this.failures ? 'retrying' : 'connecting',
      error: this.failures ? this.state.error : null,
      retryAt: null,
      attempt: this.failures,
    })
    let reason: string | undefined
    let opened = 0
    let sliceStart = performance.now()
    // A silent, established klogsrv is valid. Only the handshake has a deadline.
    this.deadline = setTimeout(() => {
      reason = 'ETIMEDOUT'
      socket.destroy()
    }, timeoutMs)
    socket.on('connect', () => {
      if (socket !== this.socket) return
      clearTimeout(this.deadline)
      socket.setKeepAlive(true, 30000)
      opened = Date.now()
      this.emit('connected')
      if (socket === this.socket)
        this.change({
          phase: 'waiting',
          since: opened,
          error: null,
          lastData: null,
          retryAt: null,
          attempt: 0,
        })
    })
    socket.on('data', (chunk: Buffer) => {
      if (socket !== this.socket) return
      const now = Date.now()
      this.failures = 0
      this.state.lastData = now
      this.emit('data', chunk, now)
      if (socket === this.socket && this.state.phase !== 'receiving') this.change({ phase: 'receiving' })
      // Bound consecutive sync SQLite work during a burst. TCP buffers the
      // unread bytes while timers, HTTP and WebSocket writes get a turn.
      if (performance.now() - sliceStart > 8) {
        socket.pause()
        setImmediate(() => {
          sliceStart = performance.now()
          if (socket === this.socket) socket.resume()
        })
      }
    })
    socket.on('error', (err: NodeJS.ErrnoException) => {
      reason = err.code ?? 'TCP'
    })
    socket.once('close', () => {
      if (this.socket !== socket) return
      this.socket = undefined
      clearTimeout(this.deadline)
      const error = tcpMessage(reason)
      if (opened) {
        if (Date.now() - opened > 10000) this.failures = 0
        this.emit('lost', error)
      }
      if (!this.active) return
      this.failures++
      const retry = this.config().reconnect
      const delay = backoff(this.failures, this.base)
      this.change({
        phase: 'error',
        error,
        since: null,
        retryAt: retry ? Date.now() + delay : null,
        attempt: this.failures,
      })
      if (retry && this.active) {
        this.retry = setTimeout(() => this.attempt(), delay)
      }
    })
    socket.connect({ host: ip, port, family: 4 })
  }

  tick(now = Date.now()) {
    if (this.state.phase === 'receiving' && this.state.lastData && now - this.state.lastData >= 5000)
      this.change({ phase: 'waiting' })
    if (this.state.phase === 'error' && this.state.retryAt && now < this.state.retryAt - 100)
      this.change({ phase: 'retrying' })
  }
  disconnect() {
    this.active = false
    clearTimeout(this.retry)
    clearTimeout(this.deadline)
    const current = this.socket
    this.socket = undefined
    current?.destroy()
    this.failures = 0
    this.change(initial())
  }
}

export function probe({ ip, port, timeoutMs }: Endpoint) {
  return new Promise<{ ok: boolean; ms: number; message: string }>((resolve) => {
    const socket = new Socket()
    const start = performance.now()
    let complete = false
    function done(ok: boolean, message: string) {
      if (complete) return
      complete = true
      clearTimeout(deadline)
      socket.destroy()
      resolve({ ok, ms: Math.round(performance.now() - start), message })
    }
    const deadline = setTimeout(() => done(false, tcpMessage('ETIMEDOUT')), timeoutMs)
    socket.once('error', (e: NodeJS.ErrnoException) => done(false, tcpMessage(e.code)))
    socket.once('connect', () =>
      done(true, 'Porta TCP acessível. O teste não confirma a origem dos dados.'),
    )
    socket.once('close', () => done(false, tcpMessage()))
    socket.connect({ host: ip, port, family: 4 })
  })
}
