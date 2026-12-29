// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMonitor } from './app.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = resolve(root, 'data')
const web = resolve(root, 'web')
const file = resolve(dir, 'runtime.json')
const shutdownToken = randomBytes(32).toString('hex')
async function start() {
  if (!existsSync(resolve(web, 'index.html'))) throw new Error('Execute Instalar.bat primeiro.')
  mkdirSync(dir, { recursive: true })
  const monitor = await startMonitor({ dir, web, port: 3000, shutdownToken })
  const stop = () => {
    void monitor.close()
  }
  process.once('exit', () => {
    try {
      if (JSON.parse(readFileSync(file, 'utf8')).shutdownToken === shutdownToken) unlinkSync(file)
    } catch {
      /* Another instance may have already taken the port. */
    }
  })
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.once(sig, stop)
  try {
    writeFileSync(file, JSON.stringify({ pid: process.pid, shutdownToken }), { mode: 0o600 })
  } catch (e) {
    await monitor.close()
    throw e
  }
  console.log('PS5 Crash Monitor disponível em http://localhost:3000')
}
start().catch((err: NodeJS.ErrnoException) => {
  console.error(err.code === 'EADDRINUSE' ? 'A porta 3000 já está em uso.' : err.message)
  process.exitCode = 1
})
