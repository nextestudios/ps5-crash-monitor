import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { simulator } from '../dev/simulator.js'
import { startMonitor } from '../server/app.js'
import type { Snapshot } from '../shared/model.js'

export function temporary() {
  const dir = mkdtempSync(join(tmpdir(), 'ps5-monitor-test-'))
  return {
    dir,
    remove: () => {
      if (!dir.startsWith(join(tmpdir(), 'ps5-monitor-test-')))
        throw new Error('Pasta temporária inválida.')
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })
    },
  }
}
export async function until(fn: () => unknown | Promise<unknown>, message = 'condição', timeout = 5000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await fn()) return
    await pause(20)
  }
  throw new Error('Tempo excedido para ' + message)
}
export async function fixture(autoConnect = true, ftpPort?: number) {
  const temp = temporary()
  const sim = await simulator()
  const options = {
    dir: temp.dir,
    web: resolve('web'),
    port: 0,
    lab: { port: sim.port, ftpPort, backoffMs: 100, autoConnect },
  }
  const app = await startMonitor(options)
  const base = 'http://127.0.0.1:' + app.port
  async function api<T = Snapshot>(
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<T> {
    const res = await fetch(base + '/api/' + path, {
      method,
      headers: { 'content-type': 'application/json', 'X-PS5-Monitor': 'local' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(await res.text())
    return (await res.json()) as T
  }
  if (autoConnect) await until(() => app.runtime.link.state.phase === 'waiting', 'conexão')
  return {
    dir: temp.dir,
    sim,
    app,
    base,
    api,
    options,
    async close() {
      await app.close()
      await sim.close()
      temp.remove()
    },
  }
}
