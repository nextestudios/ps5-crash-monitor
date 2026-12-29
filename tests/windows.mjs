import { execFileSync } from 'node:child_process'
import { mkdtempSync, cpSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'

if (process.platform !== 'win32') throw new Error('Este teste requer Windows.')
const base = 'http://127.0.0.1:3000'
try {
  await fetch(base + '/api/health', { signal: AbortSignal.timeout(1500) })
  throw new Error('A porta 3000 precisa estar livre para verificar os lançadores.')
} catch (e) {
  if (e.cause?.code !== 'ECONNREFUSED') throw e
}
const prefix = join(tmpdir(), 'ps5-instalação limpa-')
const work = mkdtempSync(prefix)
const runtime = resolve(work, 'data/runtime.json')
const launch = (file, ...args) =>
  execFileSync('cmd.exe', ['/d', '/c', file, ...args], {
    cwd: work,
    windowsHide: true,
    env: { ...process.env, PS5_MONITOR_NO_BROWSER: '1' },
    stdio: 'inherit',
    timeout: 180000,
  })
try {
  for (const source of [
    'server',
    'shared',
    'src',
    'dev',
    'public',
    'tests',
    'scripts',
    'package.json',
    'package-lock.json',
    'index.html',
    'vite.config.ts',
    'tsconfig.server.json',
    'tsconfig.json',
    'Instalar.bat',
    'Iniciar.bat',
    'Encerrar.bat',
  ]) {
    cpSync(resolve(source), resolve(work, source), { recursive: true })
  }
  launch('Instalar.bat', '--silent')
  const path = resolve(work, 'data/monitor.sqlite')
  const db = new DatabaseSync(path)
  try {
    const cfg = JSON.parse(db.prepare('SELECT value FROM config').get().value)
    assert.equal(cfg.ip, '')
    assert.equal(cfg.firmware, 'Não informado')
    assert.equal(cfg.port, 3232)
    assert.equal(cfg.autoConnect, true)
  } finally {
    db.close()
  }
  launch('Iniciar.bat')
  const { pid } = JSON.parse(readFileSync(runtime, 'utf8'))
  assert.ok(pid > 0)
  const local = await fetch('http://localhost:3000/')
  assert.equal(local.status, 200)
  assert.ok((await local.text()).includes('PS5 Crash Monitor'))
  launch('Iniciar.bat')
  assert.equal(JSON.parse(readFileSync(runtime, 'utf8')).pid, pid)
  const state = await (await fetch(base + '/api/snapshot')).json()
  assert.equal(state.lab, false)
  assert.equal(state.session, null)
  assert.equal(state.link.phase, 'offline')
  launch('Encerrar.bat')
  assert.equal(existsSync(runtime), false)
  await assert.rejects(fetch(base + '/api/health'))
  launch('Encerrar.bat')
  console.log('Windows OK · instalação limpa, localhost, instância única e encerramento confirmado.')
} finally {
  if (existsSync(runtime)) launch('Encerrar.bat')
  await pause(200)
  if (work.startsWith(prefix) && !existsSync(runtime))
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
