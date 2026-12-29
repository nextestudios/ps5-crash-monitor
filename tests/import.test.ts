import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, until } from './helper.js'
import type { Page, Session, Incident, Report, LogPage } from '../shared/model.js'

async function upload(base: string, name: string, content: string): Promise<Session> {
  const response = await fetch(base + '/api/import?file=' + encodeURIComponent(name), {
    method: 'POST',
    headers: { 'X-PS5-Monitor': 'local', 'Content-Type': 'application/octet-stream' },
    body: content,
  })
  if (!response.ok) throw new Error(await response.text())
  return (await response.json()) as Session
}
test('importa arquivo sem horário em sessão isolada com contexto em linhas', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.sim.send('linha ao vivo\n')
  const body = Array.from({ length: 254 }, (_, i) =>
    i === 146 ? 'SIGBUS eboot.bin' : 'evento ' + (i + 1),
  ).join('\r\n')
  const s = await upload(f.base, 'registros locais.log', body)
  assert.equal(s.timing, 'order')
  assert.equal(s.start, 0)
  assert.equal(s.end, 0)
  assert.equal(s.total, 254)
  assert.equal(s.incidents, 1)
  assert.equal(s.fileName, 'registros locais.log')
  assert.equal(readFileSync(join(f.dir, 'raw', String(s.id), '00000001.log'), 'utf8'), body)
  const report = await f.api<Report>('incidents/1')
  assert.equal(report.total, 181)
  assert.equal(report.before, 120)
  assert.equal(report.after, 60)
  const logs = await f.api<LogPage>('logs?sessionId=2&incidentId=1')
  assert.equal(logs.rows[0].seq, 27)
  assert.equal(logs.rows.at(-1)?.seq, 207)
  const md = await (await fetch(f.base + '/api/incidents/1/diagnostic')).text()
  assert.ok(md.includes('ordem de linhas') && !md.includes('1970'))
  await until(() => f.app.runtime.store.latest()?.total === 1)
  assert.equal((await f.api('snapshot')).session?.id, 1)
  assert.equal((await f.api('snapshot')).session?.incidents, 0)
})
test('marcação manual na linha de uma sessão importada e download byte por byte', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  const body = Array.from({ length: 260 }, (_, i) =>
    i === 138 ? 'GTA VI eboot.bin' : 'ação ' + (i + 1),
  ).join('\r\n')
  const s = await upload(f.base, 'manual.log', body)
  const item = await f.api<Incident>('sessions/' + s.id + '/mark', { seq: 139 })
  assert.equal(item.mode, 'manual')
  assert.equal(item.process, 'eboot.bin')
  assert.equal(item.triggerSeq, 139)
  const r = await f.api<Report>('incidents/' + item.id)
  assert.equal(r.total, 181)
  assert.equal(r.before, 120)
  assert.equal(r.after, 60)
  const second = await f.api<Incident>('sessions/' + s.id + '/mark', { seq: 139 })
  assert.equal(second.id, item.id)
  const original = await fetch(f.base + '/api/sessions/' + s.id + '/raw')
  assert.equal(original.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), Buffer.from(body))
  await assert.rejects(f.api('sessions/' + s.id + '/mark', { seq: 300 }))
  await assert.rejects(f.api('sessions/1/mark', { seq: 1 }))
  assert.equal(f.app.runtime.store.latest()?.incidents, 0)
})
test('preserva horários ISO válidos e aplica janela temporal ao arquivo', async (t) => {
  const f = await fixture(false)
  t.after(() => f.close())
  const text = [
    '2026-05-04T00:00:00Z fora',
    '2026-05-04T00:00:01Z limite',
    '2026-05-04T00:02:01Z SIGILL',
    '2026-05-04T00:03:01Z depois',
    '2026-05-04T00:03:02Z fora',
  ].join('\n')
  const s = await upload(f.base, 'observação.txt', text)
  assert.equal(s.timing, 'timed')
  assert.equal(s.start, Date.parse('2026-05-04T00:00:00Z'))
  const r = await f.api<Report>('incidents/1')
  assert.equal(r.total, 3)
  assert.equal(r.incident.state, 'complete')
  assert.equal((await f.api('snapshot')).session, null)
  assert.equal(f.sim.clients.size, 0)
})
test('datas inexistentes, incompletas ou fora de ordem não inventam horários', async (t) => {
  const f = await fixture(false)
  t.after(() => f.close())
  for (const value of [
    '2026-02-30T10:00:00Z',
    '2026-02-28T10:00:00',
    '2026-02-27T23:59:00Z',
    '2026-02-28T24:00:00Z',
  ]) {
    const s = await upload(f.base, 'horas.log', '2026-02-28T00:00:00Z início\n' + value + ' SIGSEGV\n')
    assert.equal(s.timing, 'order', value)
    const rows = await f.api<LogPage>('logs?sessionId=' + s.id)
    assert.ok(rows.rows.every((r) => r.ts === 0))
    assert.ok(rows.rows[1].text.startsWith(value))
  }
})
test('reimporta exportações CSV, JSON e TXT e rejeita formatos inválidos', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.sim.send('ação "texto", erro\nGTA VI eboot.bin SIGILL\n')
  await until(() => f.app.runtime.store.latest()?.total === 2)
  for (const format of ['csv', 'json', 'txt']) {
    const body = await (await fetch(f.base + '/api/export?sessionId=1&format=' + format)).text()
    const s = await upload(f.base, 'sessão.' + format, body)
    assert.equal(s.timing, 'timed', format)
    assert.equal(s.incidents, 1, format)
    const logs = await f.api<LogPage>('logs?sessionId=' + s.id)
    assert.equal(logs.rows[0].text, 'ação "texto", erro', format)
  }
  await assert.rejects(upload(f.base, '../fora.log', 'x'))
  await assert.rejects(upload(f.base, 'invalido.json', '{"chave":true}'))
  await assert.rejects(upload(f.base, 'invalido.csv', 'a,b\n1,2'))
  await assert.rejects(upload(f.base, 'teste.exe', 'conteúdo'))
  assert.equal((await f.api<Page<Incident>>('incidents')).total, 4)
  assert.equal((await f.api<Page<Session>>('sessions')).total, 4)
})
