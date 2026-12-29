import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../server/database.js'
import { DailyArchive, localTimestamp } from '../server/daily.js'
import { Capture } from '../server/capture.js'
import { fixture, temporary, until } from './helper.js'
import type { DailyList, LogPage, Session } from '../shared/model.js'

test('TXT diário recupera histórico existente, atravessa a meia-noite local e une sessões sem repetir linhas', async () => {
  const tmp = temporary()
  let store = new Store(tmp.dir)
  try {
    const first = new Date(2026, 1, 28, 23, 59, 59, 998).getTime()
    assert.equal(Date.parse(localTimestamp(first)), first)
    const c = new Capture(store)
    c.begin(first)
    c.receive(Buffer.from('um\r\n[teste] ação\n'), first)
    c.receive(Buffer.from('zero\u0000entre\nlinha parcial'), first + 5)
    c.end('fim', first + 8)
    c.begin(first + 10)
    c.receive(Buffer.from('nova sessão\n'), first + 11)
    c.end('fim', first + 13)
    const archive = new DailyArchive(store)
    await archive.flush()
    assert.equal(archive.warning, null)
    const items = archive.list(1, 10)
    assert.equal(items.total, 2)
    assert.deepEqual(
      items.items.map((v) => v.name),
      ['2026-03-01.txt', '2026-02-28.txt'],
    )
    const read = (day: string) => readFileSync(join(archive.dir, day + '.txt'), 'utf8')
    assert.ok(read('2026-02-28').startsWith(localTimestamp(first) + '  S1  #1  [INFO]  um\r\n'))
    assert.ok(read('2026-02-28').includes('ação'))
    assert.equal(items.items[0].records, 3)
    assert.match(read('2026-03-01'), /S1  #3  \[INFO\]  zero\x00entre/)
    assert.match(read('2026-03-01'), /S1  #4  \[INFO\]  linha parcial/)
    assert.match(read('2026-03-01'), /S2  #1  \[INFO\]  nova sessão/)
    const original = read('2026-03-01')
    appendFileSync(join(archive.dir, '2026-03-01.txt'), 'escrita antes de uma interrupção')
    c.begin(first + 15)
    c.receive(Buffer.from('próximo registro\n'), first + 15)
    c.end('fim', first + 16)
    store.close()
    store = new Store(tmp.dir)
    const recovery = new DailyArchive(store)
    await recovery.flush()
    assert.equal(
      read('2026-03-01'),
      original + localTimestamp(first + 15) + '  S3  #1  [INFO]  próximo registro\r\n',
    )
    recovery.request()
    await recovery.flush()
    assert.equal(recovery.list(1, 1).items[0].records, 4)
    store.maintain({ ...store.settings(), retentionDays: 1 }, first + 20 * 86400000, true)
    assert.equal(store.latest(), undefined)
    assert.equal(recovery.list(1, 1).items[0].records, 4)
  } finally {
    store.close()
    tmp.remove()
  }
})

test('lista e baixa o TXT sem filtro, reimporta o conteúdo e mantém fontes importadas separadas', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.sim.send('texto em português\nWARN teste\n<118>ERROR I/O error\n')
  await until(async () => (await f.api<DailyList>('daily')).items[0]?.records === 3, 'TXT automático')
  const today = (await f.api<DailyList>('daily')).items[0]
  const res = await fetch(f.base + '/api/daily/' + today.name)
  assert.ok(res.ok)
  assert.match(res.headers.get('content-disposition') ?? '', /attachment/)
  const txt = await res.text()
  assert.equal(Buffer.byteLength(txt), today.bytes)
  assert.ok(txt.includes('WARN teste') && txt.includes('ERROR I/O error'))
  const load = async (body: string) => {
    const r = await fetch(f.base + '/api/import?file=antigo.txt', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-ps5-monitor': 'local' },
      body,
    })
    assert.ok(r.ok)
    return (await r.json()) as Session
  }
  const timed = await load(txt)
  assert.equal(timed.timing, 'timed')
  const ordered = await load('sem referência de tempo\n')
  await until(async () => (await f.api<DailyList>('daily')).total === 3)
  const list = await f.api<DailyList>('daily')
  assert.equal(list.items.find((i) => i.imported === 0)?.records, 3)
  const src = await f.api<LogPage>('logs?sessionId=' + timed.id + '&forward=true')
  assert.deepEqual(
    src.rows.map((x) => x.text),
    ['texto em português', 'WARN teste', '<118>ERROR I/O error'],
  )
  const noTime = list.items.find((i) => i.imported === ordered.id)!
  const body = await (await fetch(f.base + '/api/daily/' + noTime.name)).text()
  assert.match(body, /^  S3  #1  \[INFO\]  sem referência de tempo/)
  assert.equal(noTime.day, localTimestamp(ordered.importedAt!).slice(0, 10))
  assert.equal((await fetch(f.base + '/api/daily/%2e%2e%2fmonitor.sqlite')).ok, false)
  assert.equal(
    (await fetch(f.base + '/api/daily/' + today.name, { headers: { Origin: 'https://example.org' } }))
      .status,
    403,
  )
  const page = await f.api<DailyList>('daily?size=1&page=2')
  assert.equal(page.items[0].name, list.items[1].name)
  assert.equal(page.total, 3)
})

test('baixa o último lote ao encerrar e preserva os TXT ao reiniciar', async () => {
  const f = await fixture()
  try {
    const { runtime } = f.app
    const count = 8500
    await f.sim.send(
      Array.from({ length: count }, (_, i) => 'registro ' + i + '\n').join('') + 'fim sem LF',
    )
    await until(() => runtime.store.latest()?.total === count)
    await f.app.close()
    const files = readdirSync(runtime.daily.dir)
    const lines = files
      .sort()
      .map((n) => readFileSync(join(runtime.daily.dir, n), 'utf8'))
      .join('')
      .trimEnd()
      .split('\r\n')
    assert.equal(lines.length, count + 1)
    assert.ok(lines.at(-1)?.endsWith('fim sem LF'))
    assert.ok(lines.every((s, i) => s.includes('  #' + (i + 1) + '  ')))
  } finally {
    await f.close()
  }
})

test('falha isolada do TXT não perde a coleta nem descarta uma sessão pendente de cópia', async () => {
  const temp = temporary()
  const store = new Store(temp.dir)
  try {
    const archive = new DailyArchive(store)
    const c = new Capture(store)
    const old = Date.now() - 86_400_000 * 45
    c.begin(old)
    c.receive(Buffer.from('única linha\n'), old)
    c.end('ok', old)
    const badPath = archive.dir
    appendFileSync(badPath, 'conflito')
    await archive.flush()
    assert.match(archive.warning!, /TXT/)
    store.maintain(store.settings(), Date.now(), true)
    assert.equal(store.latest()?.total, 1)
    const { unlinkSync } = await import('node:fs')
    unlinkSync(badPath)
    await archive.flush(true)
    assert.equal(archive.warning, null)
    assert.equal(archive.list(1, 10).items[0]?.records, 1)
  } finally {
    store.close()
    temp.remove()
  }
})
