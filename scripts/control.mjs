import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = resolve(root, 'data')
const runtime = resolve(dir, 'runtime.json')
const address = 'http://127.0.0.1:3000'
const entry = resolve(root, 'dist/server/index.js')
const logFile = resolve(dir, 'servidor.log')
async function health() {
  try {
    const res = await fetch(address + '/api/health', {
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    })
    const data = await res.json()
    if (res.ok && data.app === 'ps5-crash-monitor' && data.ready && !data.lab) return true
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return false
  }
  throw new Error(
    'A porta 3000 está ocupada ou não responde como PS5 Crash Monitor. Verifique o aplicativo em execução.',
  )
}
function validateNode() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 11))
    throw new Error('Instale o Node.js 24.11 ou superior e abra novamente.')
}
async function prepare() {
  if (await health()) throw new Error('O monitor está ativo. Use Encerrar.bat antes de reinstalar.')
  const { Store } = await import('../dist/server/database.js')
  const store = new Store(dir)
  try {
    store.settings()
    if (store.get('PRAGMA quick_check(1)').quick_check !== 'ok')
      throw new Error('SQLite encontrou uma inconsistência. Preserve a pasta data antes de fazer reparos.')
  } finally {
    store.close()
  }
  if (!existsSync(resolve(root, 'web/index.html')))
    throw new Error('Frontend ausente. Repita a instalação.')
  console.log('SQLite e painel prontos.')
}
async function start() {
  if (await health()) {
    console.log('O monitor já está em execução.')
    return
  }
  mkdirSync(dir, { recursive: true })
  if (existsSync(logFile) && statSync(logFile).size > 1024 * 1024) {
    rmSync(logFile + '.1', { force: true })
    renameSync(logFile, logFile + '.1')
  }
  const fd = openSync(logFile, 'a')
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    windowsHide: true,
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  let failed = false
  child.once('error', () => {
    failed = true
  })
  child.unref()
  const deadline = Date.now() + 30000
  do {
    await wait(180)
    if (await health()) {
      console.log('PS5 Crash Monitor disponível em http://localhost:3000')
      return
    }
    if (failed || child.exitCode !== null) break
  } while (Date.now() < deadline)
  throw new Error('Falha ao iniciar. Consulte data/servidor.log.')
}
async function stop() {
  if (!(await health())) {
    console.log('O monitor já está encerrado.')
    return
  }
  if (!existsSync(runtime))
    throw new Error('O monitor está em outra pasta. Use Encerrar.bat na pasta de origem.')
  const { shutdownToken } = JSON.parse(readFileSync(runtime, 'utf8'))
  const response = await fetch(address + '/api/shutdown', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PS5-Monitor': 'local',
      'X-Shutdown-Token': shutdownToken,
    },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('Esta instância não pertence à pasta atual.')
  const deadline = Date.now() + 30000
  while (existsSync(runtime) && Date.now() < deadline) await wait(160)
  if (existsSync(runtime))
    throw new Error('O encerramento ainda não foi confirmado. Consulte data/servidor.log.')
  console.log('Monitor encerrado. Histórico preservado.')
}
try {
  validateNode()
  const action = process.argv[2]
  if (action === 'check') {
    await import('node:sqlite')
    if (await health()) throw new Error('Use Encerrar.bat antes de reinstalar.')
  } else if (action === 'prepare') await prepare()
  else if (action === 'start') await start()
  else if (action === 'stop') await stop()
  else throw new Error('Ação desconhecida.')
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
