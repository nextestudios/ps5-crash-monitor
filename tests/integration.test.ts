import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { io } from 'socket.io-client'
import { fixture, until, temporary } from './helper.js'
import { backoff, tcpMessage } from '../server/connection.js'
import { startMonitor } from '../server/app.js'
import type {
  Incident,
  LogPage,
  LogRecord,
  Report,
  Settings,
  Page,
  Session,
  Comparison,
  Sample,
} from '../shared/model.js'

test('instalação pública fica offline e só conecta ao configurar o primeiro IP', async (t) => {
  const tmp = temporary()
  const app = await startMonitor({ dir: tmp.dir, port: 0, web: '.' })
  const base = 'http://127.0.0.1:' + app.port
  try {
    const { runtime } = app
    assert.equal(runtime.snapshot().lab, false)
    assert.equal(runtime.settings.ip, '')
    assert.equal(runtime.link.state.phase, 'offline')
    assert.equal(runtime.snapshot().session, null)
    const connect = t.mock.method(runtime.link, 'connect', () => {})
    const post = (path: string, body: unknown) =>
      fetch(base + '/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PS5-Monitor': 'local' },
        body: JSON.stringify(body),
      })
    assert.equal((await post('connect', {})).status, 400)
    assert.equal((await post('probe', { ip: '', port: 3232 })).status, 400)
    runtime.configure({ ...runtime.settings, notes: 'preferência local' })
    assert.equal(connect.mock.callCount(), 0)
    runtime.configure({ ...runtime.settings, ip: '10.0.0.42' })
    assert.equal(connect.mock.callCount(), 1)
    assert.equal(runtime.store.settings().ip, '10.0.0.42')
    runtime.configure({ ...runtime.settings, ip: '' })
    runtime.configure({ ...runtime.settings, ip: '10.0.0.43', autoConnect: false })
    assert.equal(connect.mock.callCount(), 1)
  } finally {
    await app.close()
    tmp.remove()
  }
})

test('TCP → SQLite → WebSocket, incidentes, relatórios e exportação filtrada', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  const socket = io(f.base, { transports: ['websocket'], reconnection: false })
  t.after(() => {
    socket.close()
  })
  const received: LogRecord[] = []
  socket.on('logs', (rows) => received.push(...rows))
  let ready = false
  socket.once('snapshot', () => {
    ready = true
  })
  await until(() => ready, 'primeiro snapshot')
  const bytes = Buffer.from(
    'kernel: olá ç\r\nGTA VI eboot.bin\nWARNING thermal warning\nSIGSEGV eboot.bin module=game.sprx\nCE-108255-1\nGPU temperature=65 °C FPS=60\n',
  )
  for (const b of bytes) await f.sim.send(Buffer.from([b]))
  await until(() => received.length >= 6, 'lote WebSocket')
  assert.equal(received.length, 6)
  assert.equal(received[0].text, 'kernel: olá ç')
  assert.deepEqual(readFileSync(join(f.dir, 'raw', '1', '00000001.log')), bytes)
  const s = await f.api('snapshot')
  assert.equal(s.session?.total, 6)
  assert.equal(s.session?.incidents, 1)
  assert.equal(s.capturing, 1)
  assert.equal(s.session?.errors, 2)
  assert.equal(s.session?.warnings, 1)
  const list = await f.api<Page<Incident>>('incidents')
  assert.equal(list.total, 1)
  assert.equal(list.items[0].matches, 2)
  const note = 'Minha observação pessoal'
  await f.api('incidents/1', { notes: note }, 'PATCH')
  const detail = await f.api<Report>('incidents/1')
  assert.equal(detail.incident.notes, note)
  assert.equal(detail.incident.process, 'eboot.bin')
  assert.equal(detail.incident.signal, 'SIGSEGV')
  assert.equal(detail.incident.module, 'game.sprx')
  assert.equal(detail.incident.code, 'CE-108255-1')
  assert.equal((await f.api<Sample[]>('telemetry?sessionId=1')).length, 3)
  assert.deepEqual(await f.api('processes?sessionId=1'), ['eboot.bin'])
  for (const [query, count] of [
    ['gta=true', 1],
    ['process=eboot.bin', 2],
    ['level=WARNING', 1],
    ['q=OL%C3%81', 1],
    ['q=CE-%5Cd%2B&regex=true', 1],
    ['limit=2', 2],
    ['before=2', 1],
    ['after=5', 1],
    ['through=4', 4],
  ] as const) {
    const result = await f.api<LogPage>('logs?sessionId=1&' + query)
    assert.equal(result.rows.length, count, query)
  }
  await assert.rejects(f.api('logs?sessionId=1&q=%5B&regex=1'), /regular/)
  for (const format of ['txt', 'json', 'csv', 'log']) {
    const file = await fetch(
      f.base + '/api/export?sessionId=1&incidentId=1&format=' + format + '&process=eboot.bin',
    )
    assert.equal(file.status, 200)
    assert.ok(file.headers.get('content-disposition')?.includes('.' + format))
    const text = await file.text()
    assert.ok(text.includes('SIGSEGV') && text.includes('GTA VI'))
    assert.ok(!text.includes('WARNING'))
    if (format === 'json') assert.equal(JSON.parse(text).length, 2)
  }
  const md = await (await fetch(f.base + '/api/incidents/1/diagnostic')).text()
  assert.ok(md.includes('CE-108255-1') && !md.includes(note))
  await f.api('disconnect', {})
  await until(
    () => f.app.runtime.store.get('SELECT * FROM reports WHERE incidentId=1'),
    'salvamento automático',
  )
  await f.api('sessions/1', { firmware: '14.43', game: '1.2.0' }, 'PATCH')
  await until(
    () =>
      f.app.runtime.store
        .get<{ markdown: string }>('SELECT markdown FROM reports WHERE incidentId=1')
        ?.markdown.includes('14.43'),
    'atualização do relatório',
  )
  const edited = await (await fetch(f.base + '/api/incidents/1/diagnostic')).text()
  assert.ok(edited.includes('1.2.0') && edited.includes('14.43'))
  assert.equal(f.sim.received, 0, 'monitor não deve enviar comandos')
  const state = await f.api('snapshot')
  assert.equal(state.link.phase, 'offline')
  assert.ok(state.session?.end)
})
test('silêncio, conexão perdida e retomada mantêm a sessão e separam fragmentos', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await pause(1100)
  assert.equal((await f.api('snapshot')).link.phase, 'waiting')
  await f.sim.send('linha incompleta')
  await until(() => f.app.runtime.link.state.phase === 'receiving')
  f.app.runtime.link.tick(Date.now() + 6000)
  assert.equal(f.app.runtime.link.state.phase, 'waiting')
  f.sim.drop()
  await until(() => f.app.runtime.link.state.phase === 'error')
  await until(() => f.app.runtime.link.state.phase === 'waiting')
  await f.sim.send('nova linha\n')
  await until(() => f.app.runtime.store.latest()?.total === 2)
  const s = await f.api('snapshot')
  assert.equal(s.session?.id, 1)
  assert.equal(s.session?.gaps, 1)
  assert.equal(s.session?.incidents, 0)
  const page = await f.api<LogPage>('logs?sessionId=1')
  assert.equal(page.rows[0].partial, true)
  assert.equal(page.rows[1].text, 'nova linha')
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((n) => backoff(n)),
    [1000, 2000, 4000, 8000, 16000, 30000, 30000],
  )
  for (const code of ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED']) assert.ok(tcpMessage(code).includes(code))
  f.sim.drop(true)
  await until(() => f.app.runtime.store.latest()?.gaps === 2)
  assert.equal(f.app.runtime.store.latest()?.incidents, 0)
  await f.api('disconnect', {})
  await pause(300)
  assert.equal(f.sim.clients.size, 0)
})

test('configuração persistente, marcação sem registros, sessões e comparação', async (t) => {
  const f = await fixture(false)
  t.after(() => f.close())
  const original = await f.api<Settings>('settings')
  assert.equal((await f.api('snapshot')).link.phase, 'offline')
  await f.api(
    'settings',
    {
      ...original,
      game: '1.1',
      plugins: 'teste',
      rules: [
        ...original.rules,
        { ...original.rules[0], pattern: 'LOCAL_TRIGGER', regex: false, id: 'test' },
      ],
    },
    'PUT',
  )
  assert.equal(f.app.runtime.store.settings().game, '1.1')
  const test = await f.api<{ ok: boolean }>('probe', original)
  assert.ok(test.ok)
  await until(() => !f.sim.clients.size)
  await f.api('connect', {})
  await until(() => !!f.app.runtime.link.state.since)
  const i = await f.api<Incident>('mark', {})
  assert.equal(i.mode, 'manual')
  await f.sim.send('LOCAL_TRIGGER\n')
  await until(() => f.app.runtime.store.incident(1)?.mode === 'both')
  await f.api('disconnect', {})
  await f.api('settings', { ...original, game: '1.2' }, 'PUT')
  await f.api('connect', {})
  await until(() => f.app.runtime.store.latest()?.id === 2)
  const edits = await f.api<Session>('sessions/2', { notes: 'anotação' }, 'PATCH')
  assert.equal(edits.notes, 'anotação')
  await f.sim.send('LOCAL_TRIGGER\n')
  await until(() => f.app.runtime.store.latest()?.total === 1)
  const result = await f.api<Comparison[]>('compare?ids=1,2')
  assert.equal(result[0].session.game, '1.1')
  assert.equal(result[0].session.incidents, 1)
  assert.equal(result[1].session.game, '1.2')
  assert.equal(result[1].session.incidents, 0)
  assert.equal((await f.api<Page<Session>>('sessions?page=2&size=1')).items[0].id, 1)
})
test('isolamento de laboratório, política de origem, instância única e validação', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  const denied = await fetch(f.base + '/api/disconnect', {
    method: 'POST',
    headers: {
      Origin: 'https://example.org',
      'Content-Type': 'application/json',
      'X-PS5-Monitor': 'local',
    },
    body: '{}',
  })
  assert.equal(denied.status, 403)
  assert.equal((await fetch(f.base + '/api/mark', { method: 'POST' })).status, 403)
  await assert.rejects(f.api('shutdown', {}))
  await assert.rejects(f.api('probe', { ip: '10.0.0.2', port: 3232 }), /laboratório/)
  await assert.rejects(f.api('logs?sessionId=1%20OR%201%3D1'))
  await assert.rejects(startMonitor({ ...f.options, port: f.app.port }), { code: 'EADDRINUSE' })
  assert.equal(f.app.runtime.store.latest()?.end, null)
  assert.equal(f.sim.clients.size, 1)
})
test('30 mil linhas, paginação e exportação integral sem perder dados', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.sim.burst(30000)
  await until(() => f.app.runtime.store.latest()?.total === 30000, '30 mil linhas', 30000)
  const page = await f.api<LogPage>('logs?sessionId=1&limit=100')
  assert.equal(page.rows[0].seq, 29901)
  assert.equal(page.rows[99].seq, 30000)
  assert.equal(page.more, true)
  const exported = await (await fetch(f.base + '/api/export?sessionId=1&format=log')).text()
  assert.equal(exported.split('\n').length, 30001)
  assert.ok(exported.endsWith('30000 — observação UTF-8\n'))
  assert.equal(f.app.runtime.store.latest()?.errors, 0)
  assert.equal(f.app.runtime.store.latest()?.incidents, 0)
})
