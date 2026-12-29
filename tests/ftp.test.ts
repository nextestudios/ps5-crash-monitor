import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture, temporary, until } from './helper.js'
import {
  deleted,
  dump,
  folder,
  ftpServer,
  kick,
  prepare,
  ready,
  root,
  signal,
  start,
  path,
} from './ftp-server.js'
import type { FtpCapture, Report, Settings } from '../shared/model.js'
import { parseDumpNotice } from '../server/dump-notice.js'
import { Runtime } from '../server/runtime.js'
import { Store } from '../server/database.js'
import { defaults } from '../server/rules.js'
import { Capture } from '../server/capture.js'

async function setup(t: TestContext) {
  const ftp = await ftpServer()
  const f = await fixture(true, ftp.port)
  t.after(async () => {
    await f.close()
    await ftp.close()
  })
  const { store } = f.app.runtime
  const record = () => store.get<FtpCapture>('SELECT * FROM ftp_captures WHERE id=1')
  const finished = async () => {
    await until(() => record()?.finished, 'fim da cópia FTP')
    return record()!
  }
  return { ...f, ftp, store, record, finished }
}

test('aceita apenas caminhos de dump de aplicativo em mensagens reconhecidas do PS5', () => {
  for (const line of [
    prepare,
    kick,
    start,
    prepare.replace('devlog/', '/user/devlog/'),
    start.replace('devlog/', '/devlog/'),
  ])
    assert.equal(parseDumpNotice(line.trimEnd())?.type, 'path')
  for (const line of [
    'nota ' + prepare,
    prepare.replace(folder, '..'),
    prepare.replace(folder, folder + '/..'),
    kick.replace('devlog', 'outro'),
    prepare.replace(dump, 'senhas.txt'),
    start.replace('000000ab', '00/0ab'),
    kick.replace('eboot', '../eboot'),
    start.replace('1700000001-', '1700000002-'),
    prepare.trimEnd() + '\r\nDELE outro',
    prepare.replace('.0/', '.1/'),
    ready.replace('0x00000000', '0x00000001'),
  ])
    assert.equal(parseDumpNotice(line.trimEnd()), undefined)
})

test('captura real por TCP/FTP passivo em janela curta, deduplica avisos, salva sem anexar segredos ao Markdown', async (t) => {
  const f = await setup(t)
  const { ftp, sim, store } = f
  const orig = Buffer.alloc(2 * 1024 * 1024 + 171, 0xa7)
  orig.write('DADO-PRIVADO-DO-BINARIO')
  const report = Buffer.from('relatório privado sintético, não exportar')
  const res = await f.api<{ ok: boolean }>('ftp/probe', { ip: '127.0.0.1', port: ftp.port })
  assert.equal(res.ok, true)
  await assert.rejects(f.api('ftp/probe', { ip: '127.0.0.1', port: ftp.port + 1 }))
  ftp.commands.length = 0
  ftp.opts.present = false
  await sim.send('SIGSEGV:       normal\n' + signal + prepare.slice(0, 53))
  await wait(125)
  assert.equal(ftp.commands.length, 0)
  await sim.send(prepare.slice(53) + kick + start)
  await until(() => ftp.commands.some((c) => c.startsWith('CWD ')), 'FTP iniciado antes do fim do minidump')
  ftp.opts.present = true
  ftp.files.set(dump, Buffer.alloc(0))
  ftp.files.set('report.log', report)
  await until(() => ftp.commands.includes('RETR report.log'), 'cópia do texto')
  ftp.files.set(dump, Buffer.alloc(64))
  await wait(120)
  ftp.files.set(dump, orig)
  const clock = performance.now()
  await sim.send(ready + '[CRS][filter_ckr] result=0x00000000\n' + kick)
  const done = await f.finished()
  assert.equal(done.state, 'saved', done.message)
  const elapsed = Math.round(performance.now() - clock)
  t.diagnostic('Binário de 2 MiB conferido em ' + elapsed + ' ms após o marcador final')
  assert.ok(elapsed < 3784)
  ftp.files.clear()
  ftp.opts.present = false
  await sim.send(deleted + 'coleta continua\n')
  await f.api('mark', {})
  assert.deepEqual(
    ftp.commands.filter((c) => c.startsWith('RETR ')),
    ['RETR report.log', 'RETR ' + dump],
  )
  assert.ok(ftp.commands.every((c) => /^(USER |PASS |TYPE I|CWD |SIZE |EPSV|PASV|RETR |QUIT)/.test(c)))
  assert.equal(store.latest()?.incidents, 1)
  const r = await f.api<Report>('incidents/1')
  assert.equal(r.ftp.length, 1)
  assert.equal(r.incident.signal, 'SIGBUS')
  assert.equal(r.incident.process, 'eboot.bin')
  assert.equal(r.incident.title, 'PPSA01547')
  assert.equal(r.incident.code, null)
  assert.equal(r.incident.module, null)
  assert.equal(r.incident.mode, 'both')
  assert.equal(r.ftp[0].dumpBytes, orig.length)
  const file = store.ftpFile(1, 1, 'dump')
  assert.deepEqual(readFileSync(file), orig)
  assert.equal(existsSync(file + '.part'), false)
  const url = f.base + '/api/incidents/1/ftp/1/'
  const response = await fetch(url + 'dump')
  assert.match(response.headers.get('content-disposition') ?? '', /attachment;.*prosperodmp/)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), orig)
  assert.deepEqual(Buffer.from(await (await fetch(url + 'report')).arrayBuffer()), report)
  assert.equal((await fetch(url + 'invalid')).ok, false)
  assert.equal((await fetch(f.base + '/api/incidents/2/ftp/1/dump')).ok, false)
  assert.equal((await fetch(url + 'dump', { headers: { origin: 'https://example.org' } })).status, 403)
  const md = await (await fetch(f.base + '/api/incidents/1/diagnostic')).text()
  assert.doesNotMatch(md, /DADO-PRIVADO|relatório privado|prosperocore|prosperodmp|devlog\//)
  await f.api('disconnect', {})
  await f.app.runtime.daily.flush()
  store.maintain({ ...f.app.runtime.settings, retentionDays: 1 }, Date.now() + 4 * 86400000)
  assert.ok(existsSync(file))
  store.run('UPDATE incidents SET pinned=0')
  store.maintain({ ...f.app.runtime.settings, retentionDays: 1 }, Date.now() + 4 * 86400000)
  assert.ok(!existsSync(file))
  assert.ok(!existsSync(store.ftpFile(1, 1, 'report')))
})

test('a limpeza do console sem binário é registrada sem derrubar a coleta', async (t) => {
  const f = await setup(t)
  f.ftp.opts.present = false
  await f.sim.send(prepare)
  await until(() => f.record()?.state === 'waiting')
  await f.sim.send(deleted + 'texto após a limpeza\n')
  assert.equal((await f.finished()).state, 'failed')
  await until(() => f.store.latest()?.total === 3)
  assert.ok(f.app.runtime.link.state.since)
  assert.equal(f.store.latest()?.incidents, 1)
  assert.equal((await fetch(f.base + '/api/incidents/1/ftp/1/dump')).ok, false)
})

test('FTP indisponível, acesso negado e mudança de host passivo não interrompem o TCP', async (t) => {
  const f = await setup(t)
  f.ftp.opts.deny = true
  await f.sim.send(start + ready)
  assert.match((await f.finished()).message, /anônimo/)
  f.ftp.opts.deny = false
  f.ftp.opts.unexpectedHost = true
  f.ftp.files.set(dump, Buffer.from('privado'))
  await f.api('disconnect', {})
  await f.api('connect', {})
  await until(() => f.store.latest()?.id === 2)
  await f.sim.send(start + ready)
  await until(() => f.store.get<FtpCapture>('SELECT * FROM ftp_captures WHERE id=2')?.finished)
  assert.ok(!f.ftp.commands.some((c) => c.startsWith('RETR ')))
  assert.ok(f.app.runtime.link.state.since)
})

test('importação, marcação manual, cópia desligada e caminho não confiável não abrem FTP', async (t) => {
  const f = await setup(t)
  await f.api('mark', {})
  const imported = await fetch(f.base + '/api/import?file=anterior.txt', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-ps5-monitor': 'local' },
    body: signal + prepare + kick + start + ready,
  })
  assert.ok(imported.ok)
  await f.sim.send(start.replace(path, '../../secret') + prepare.replace('devlog', 'malicioso'))
  await f.api('settings', { ...f.app.runtime.settings, ftpEnabled: false }, 'PUT')
  await f.sim.send(prepare + ready)
  await until(() => f.store.latest()?.total === 4)
  assert.equal(f.record(), undefined)
  assert.equal(f.ftp.commands.length, 0)
})

test('não certifica uma cópia sem o evento de conclusão, usa o diretório alternativo e EPSV', async (t) => {
  const f = await setup(t)
  f.ftp.opts.root = root.slice(5)
  f.ftp.opts.epsv = true
  f.ftp.files.set(dump, Buffer.from('primeira versão'))
  await f.sim.send(prepare)
  await until(() => existsSync(f.store.ftpFile(1, 1, 'dump')))
  await f.sim.send(deleted)
  const item = await f.finished()
  assert.equal(item.state, 'unverified')
  assert.equal(item.dumpBytes, f.ftp.files.get(dump)?.length)
  assert.ok(f.ftp.commands.includes('CWD ' + root.slice(5) + '/' + folder))
})

test('troca a cópia provisória por bytes finais, mesmo se o tamanho não mudar', async (t) => {
  const f = await setup(t)
  f.ftp.files.set(dump, Buffer.from('AAAA'))
  await f.sim.send(prepare)
  const file = f.store.ftpFile(1, 1, 'dump')
  await until(() => existsSync(file))
  f.ftp.files.set(dump, Buffer.from('BBBB'))
  await f.sim.send(ready)
  assert.equal((await f.finished()).state, 'saved')
  assert.equal(readFileSync(file, 'utf8'), 'BBBB')
})

test('rejeita tamanho excessivo antes da transferência e preserva o limite na configuração', async (t) => {
  const f = await setup(t)
  const current = f.app.runtime.settings
  await assert.rejects(f.api('settings', { ...current, ftpMaxMB: 0 }, 'PUT'))
  await assert.rejects(f.api('settings', { ...current, ftpPort: current.port }, 'PUT'))
  const next = await f.api<Settings>('settings', { ...current, ftpMaxMB: 1 }, 'PUT')
  assert.equal(next.ftpMaxMB, 1)
  f.ftp.files.set(dump, Buffer.alloc(1024 * 1024 + 1))
  await f.sim.send(prepare + ready)
  assert.match((await f.finished()).message, /limite por arquivo/)
  assert.ok(!f.ftp.commands.some((c) => c.startsWith('RETR ')))
})

test('preserva o relatório de texto quando há um aviso de conclusão sem o binário', async (t) => {
  const f = await setup(t)
  const file = Buffer.from('relatório de texto sem dump')
  f.ftp.files.set('report.log', file)
  await f.sim.send(prepare + ready)
  await until(() => existsSync(f.store.ftpFile(1, 1, 'report')))
  await f.sim.send(deleted)
  const job = await f.finished()
  assert.equal(job.state, 'failed')
  assert.equal(job.dumpBytes, 0)
  assert.equal(job.reportBytes, file.length)
  assert.equal((await fetch(f.base + '/api/incidents/1/ftp/1/dump')).ok, false)
  assert.equal(await (await fetch(f.base + '/api/incidents/1/ftp/1/report')).text(), file.toString())
})

test('rejeita transferência truncada mesmo com 226 e remove arquivos temporários', async (t) => {
  const f = await setup(t)
  f.ftp.opts.truncate = true
  f.ftp.files.set(dump, Buffer.alloc(4096))
  await f.sim.send(start + ready)
  await until(() => f.ftp.commands.some((c) => c.startsWith('RETR ')))
  await f.sim.send(deleted)
  assert.equal((await f.finished()).state, 'failed')
  assert.deepEqual(readdirSync(f.store.ftpDir(1)), [])
})

test('desligar a captura FTP interrompe uma tentativa pendente sem fechar o klogsrv', async (t) => {
  const f = await setup(t)
  f.ftp.opts.hold = true
  await f.sim.send(prepare)
  await until(() => f.ftp.commands.includes('SIZE ' + dump))
  await f.api('settings', { ...f.app.runtime.settings, ftpEnabled: false }, 'PUT')
  assert.equal((await f.finished()).state, 'interrupted')
  await f.sim.send('continua coletando\n')
  await until(() => f.store.latest()?.total === 2)
})

test('refaz a leitura se o arquivo crescer entre SIZE e RETR, respeitando o tamanho final', async (t) => {
  const f = await setup(t)
  f.ftp.files.set(dump, Buffer.alloc(48))
  f.ftp.opts.grow = true
  await f.sim.send(start + ready)
  const item = await f.finished()
  assert.equal(item.state, 'saved', item.message)
  assert.equal(item.dumpBytes, 70000)
  assert.deepEqual(readFileSync(f.store.ftpFile(1, 1, 'dump')), Buffer.alloc(70000, 0x4a))
  assert.equal(f.ftp.commands.filter((c) => c === 'RETR ' + dump).length, 2)
})

test('separa SceShellUI de eboot.bin e associa o título ao PID observado', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.sim.send('SIGSEGV: normal\n' + signal + prepare)
  await f.sim.send(
    'Unhandled Exception: app failed\n# exception: 0xa0028401 (SYSTEM_VM_RUNTIME)\n# proc ID: 58\n# proc name: SceShellUI\n' +
      '<118>[SceLncService] notifyAppCrash() titleId={NPXS40087}, crashReportMode={0}\n' +
      start.replace('PPSA01547', 'NPXS40087').replace('0x000000ab', '0x0000003a'),
  )
  await until(() => f.app.runtime.store.latest()?.incidents === 2)
  const second = await f.api<Report>('incidents/2')
  assert.equal((await f.api<Report>('incidents/1')).incident.code, null)
  assert.equal(second.incident.process, 'SceShellUI')
  assert.equal(second.incident.title, 'NPXS40087')
  assert.equal(second.incident.code, '0xa0028401')
  assert.equal(second.ftp.length, 0)
})

test('reinício migra as configurações, limpa .part pendente e não repete FTP de sessões recuperadas', async () => {
  const tmp = temporary()
  const store = new Store(tmp.dir)
  const capture = new Capture(store)
  const sid = capture.begin()
  capture.manual()
  mkdirSync(store.ftpDir(sid), { recursive: true })
  const part = store.ftpFile(sid, 1, 'dump') + '.part'
  appendFileSync(part, 'incompleto')
  store.run(
    "INSERT INTO ftp_captures(incidentId,sessionId,title,folder,started) VALUES (1,1,'PPSA01547',?,?)",
    folder,
    Date.now(),
  )
  const old: Partial<Settings> = { ...defaults }
  delete old.ftpEnabled
  delete old.ftpPort
  delete old.ftpMaxMB
  store.run('UPDATE config SET value=?', JSON.stringify(old))
  store.db.exec('PRAGMA user_version=3')
  capture.abandon()
  store.close()
  const runtime = new Runtime({ dir: tmp.dir, port: 0, web: 'web' })
  try {
    assert.equal(runtime.settings.ftpPort, 2121)
    assert.equal(runtime.settings.ftpEnabled, false)
    assert.equal(runtime.store.get<FtpCapture>('SELECT * FROM ftp_captures')?.state, 'interrupted')
    assert.ok(!existsSync(part))
  } finally {
    await runtime.close()
    tmp.remove()
  }
})
