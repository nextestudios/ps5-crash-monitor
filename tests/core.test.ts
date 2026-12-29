import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../server/database.js'
import { Capture } from '../server/capture.js'
import { Framer, RawFiles, maxLine, type Frame } from '../server/stream.js'
import { createClassifier, defaults, telemetry, settingsSchema, compileSearch } from '../server/rules.js'
import { logPage, report, measurements } from '../server/reader.js'
import { markdown, serialize } from '../server/export.js'
import { temporary } from './helper.js'

function setup(t: test.TestContext) {
  const tmp = temporary()
  const store = new Store(tmp.dir)
  const c = new Capture(store)
  t.after(() => {
    c.end('fim')
    store.close()
    tmp.remove()
  })
  return { c, store }
}

test('fragmentação em todos os limites UTF-8, CRLF, NUL, várias linhas e fim parcial', () => {
  const src = Buffer.from('ação 😀\r\n\nreg\u0000istro\núltima')
  for (let k = 1; k <= src.length; k++) {
    const framer = new Framer()
    const rows: Frame[] = []
    for (let i = 0; i < src.length; i += k) framer.push(src.subarray(i, i + k), 123, (r) => rows.push(r))
    framer.flush((r) => rows.push(r))
    assert.deepEqual(
      rows.map((r) => r.text),
      ['ação 😀', '', 'reg\u0000istro', 'última'],
    )
    assert.deepEqual(
      rows.map((r) => r.partial),
      [false, false, false, true],
    )
    assert.equal(rows.at(-1)?.end, src.length)
  }
  const large = 'x'.repeat(maxLine - 1) + 'é'.repeat(10)
  const rows: Frame[] = []
  new Framer().push(Buffer.from(large + '\n'), 123, (r) => rows.push(r))
  assert.equal(rows.map((r) => r.text).join(''), large)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((r) => r.partial))
  const exact = new Framer()
  const boundary: Frame[] = []
  exact.push(Buffer.alloc(maxLine, 65), 1, (r) => boundary.push(r))
  exact.push(Buffer.from('\n'), 2, (r) => boundary.push(r))
  assert.equal(boundary.length, 1)
  assert.equal(boundary[0].text.length, maxLine)
  assert.equal(boundary[0].partial, false)
})

test('NUL interno é preservado no SQLite, na pesquisa e nas evidências', (t) => {
  const { store, c } = setup(t)
  const original = 'antes\u0000depois ÁRVORE SIGSEGV'
  c.begin(10)
  c.receive(Buffer.from(original + '\n'), 11)
  c.end('fim', 12)
  for (const q of ['depois', 'árvore', '']) {
    assert.equal(logPage(store.db, { sessionId: 1, q }).rows[0].text, original)
  }
  assert.equal(report(store.db, 1).evidence[0].text, original)
})

test('todos os indicadores padrão, classificação local e expressões limitadas', () => {
  const classify = createClassifier(defaults.rules)
  for (const keyword of [
    'SIGSEGV',
    'SIGBUS',
    'SIGABRT',
    'SIGILL',
    'SIGFPE',
    'segmentation fault',
    'general protection fault',
    'page fault',
    'kernel panic',
    'fatal error',
    'unhandled exception',
    'process terminated',
    'application crash',
    'CE-108255-1',
  ])
    assert.equal(classify(keyword).level, 'POSSIBLE CRASH', keyword)
  for (const keyword of ['GPU fault', 'GPU hang', 'GPU timeout', 'out of memory', 'allocation failed'])
    assert.equal(classify(keyword).level, 'CRITICAL')
  assert.equal(classify('I/O error').level, 'ERROR')
  assert.equal(classify('eboot.bin').gta, false)
  for (const keyword of ['GTA VI', 'PPSA01547', 'PPSA29660', 'PPSA38500']) {
    assert.equal(classify(keyword).gta, true)
    assert.equal(classify(keyword).level, 'INFO')
  }
  for (const [text, level] of [
    ['warning', 'WARNING'],
    ['success', 'SUCCESS'],
    ['trace', 'DEBUG'],
    ['texto', 'INFO'],
    ['error', 'ERROR'],
  ])
    assert.equal(classify(text).level, level)
  assert.equal(classify('proc=abc.elf SIGBUS mod=teste.sprx code=0x80000001').findings.module, 'teste.sprx')
  assert.equal(classify('proc=abc.elf SIGBUS mod=teste.sprx code=0x80000001').findings.code, '0x80000001')
  assert.equal(
    createClassifier(defaults.rules.map((r) => ({ ...r, enabled: false })))('SIGSEGV').level,
    'INFO',
  )
  assert.equal(
    createClassifier([{ ...defaults.rules[0], regex: false, pattern: 'meu evento' }])('MEU EVENTO').level,
    'POSSIBLE CRASH',
  )
  assert.throws(() => compileSearch('((((('))
  assert.equal(compileSearch('evento [0-9]+')('Evento 13'), true)
  assert.throws(() => settingsSchema.parse({ ...defaults, ip: '8.8.8.8' }))
  assert.throws(() => settingsSchema.parse({ ...defaults, port: 65536 }))
  assert.equal(settingsSchema.parse(defaults).firmware, 'Não informado')
  assert.equal(settingsSchema.parse(defaults).ip, '')
})

test('telemetria exige valores, rótulos e unidades explícitos', (t) => {
  assert.deepEqual(telemetry('CPU 55 GPU 21 SoC 42 60 FPS RAM 100'), [])
  const { c, store } = setup(t)
  c.begin(10)
  c.receive(
    Buffer.from(
      'CPU temp=50 °C GPU temperature: 61.2 C SoC temp=70C RAM used=80% memory free: 512 MiB CPU freq=3.5 GHz FPS=56 thermal warning I/O error\n',
    ),
    12,
  )
  c.flush()
  assert.equal(measurements(store.db, 1).length, 9)
  assert.equal(measurements(store.db, 1).find((m) => m.metric === 'gpu')?.value, 61.2)
})

test('janela inclusiva −120/+60 s, grupo por processo, linha do tempo e marcação', (t) => {
  const { store, c } = setup(t)
  const sid = c.begin(1)
  const send = (text: string, ts: number) => c.receive(Buffer.from(text + '\n'), ts)
  send('fora', 999)
  send('limite anterior', 1000)
  send('ERROR I/O error', 119000)
  send('eboot.bin SIGBUS', 121000)
  send('eboot.bin code=CE-108255-1 module=game.prx', 121100)
  send('other.elf SIGILL', 121200)
  c.flush()
  assert.equal(c.capturing, 2)
  assert.equal(store.incident(1)?.matches, 2)
  assert.equal(store.incident(1)?.module, 'game.prx')
  assert.equal(store.incident(1)?.signal, 'SIGBUS')
  assert.equal(store.incident(1)?.code, 'CE-108255-1')
  assert.equal(store.incident(2)?.process, 'other.elf')
  send('limite posterior', 181000)
  send('fora depois', 181001)
  c.tick(181001)
  const snap = report(store.db, 1)
  assert.equal(snap.before, 2)
  assert.equal(snap.after, 3)
  assert.equal(snap.total, 6)
  assert.equal(snap.incident.state, 'complete')
  assert.equal(snap.hypotheses[0].category, 'Aplicação ou jogo')
  assert.ok(snap.hypotheses.some((h) => h.category === 'Armazenamento'))
  assert.deepEqual(
    logPage(store.db, { sessionId: sid, incidentId: 1 }).rows.map((r) => r.seq),
    [2, 3, 4, 5, 6, 7],
  )
  c.tick(181300)
  const manual = c.manual(181400)
  assert.equal(c.manual(181401).id, manual.id)
  assert.equal(manual.mode, 'manual')
  c.end('fim', 181600)
  assert.equal(store.incident(manual.id)?.state, 'interrupted')
  assert.equal(store.session(sid)?.incidents, 3)
})

test('marcação no meio de um milissegundo e sinal posterior preservam a ordem real', (t) => {
  const { c, store } = setup(t)
  c.begin(1)
  c.receive(Buffer.from('a\nb\nc\n'), 5000)
  const item = c.manual(5000)
  c.receive(Buffer.from('d\nprocess=game.elf SIGILL\nf\n'), 5000)
  c.flush()
  assert.equal(c.manual(7000).id, item.id)
  const r = report(store.db, item.id)
  assert.equal(r.incident.mode, 'both')
  assert.equal(r.mark?.ts, 5000)
  assert.equal(r.mark?.seq, 3)
  assert.equal(r.before, 3)
  assert.equal(r.after, 3)
  assert.equal(r.incident.signal, 'SIGILL')
  assert.ok(markdown(r).includes('após a linha 3'))
})

test('linhas vizinhas no mesmo pacote e confiança conservadora para palavras sobrepostas', (t) => {
  const { c, store } = setup(t)
  c.begin(1)
  c.receive(Buffer.from('início\n'.repeat(80) + 'eboot.bin fatal error\n' + 'fim\n'.repeat(80)), 5000)
  c.flush()
  c.manual(14000)
  const r = report(store.db, 1)
  assert.deepEqual(
    r.evidence.map((e) => e.seq),
    [78, 79, 80, 81, 82, 83, 84],
  )
  assert.equal(r.before, 80)
  assert.equal(r.after, 80)
  assert.equal(r.mark?.ts, 14000)
  assert.equal(r.incident.ts, 5000)
  assert.equal(r.hypotheses[0].confidence, 'Moderada')
})

test('uma queda iniciada antes da janela consta até a retomada, sem gerar crash', (t) => {
  const { c, store } = setup(t)
  c.begin(1)
  c.gap('conexão perdida', 1000)
  assert.equal(store.latest()?.incidents, 0)
  const item = c.manual(132000)
  const r = report(store.db, item.id)
  assert.deepEqual(
    r.gaps.map((g) => ({ ...g })),
    [{ ts: 1000, until: null, message: 'conexão perdida' }],
  )
  assert.equal(r.total, 0)
  assert.ok(r.hypotheses.some((h) => h.category === 'Conectividade'))
  assert.ok(r.hypotheses.some((h) => h.category === 'Causa desconhecida'))
  assert.equal(c.begin(140000), 1)
  assert.equal(report(store.db, item.id).gaps[0].until, 140000)
  c.tick(200000)
  const latest = c.manual(260001)
  assert.equal(report(store.db, latest.id).gaps.length, 0)
})

test('exportação Markdown por lista permitida e proteção de fórmulas CSV', (t) => {
  const { c, store } = setup(t)
  const secrets = [
    '10.20.30.40',
    'jose@example.com',
    'meuToken',
    'João',
    'ABC123',
    '0000-1111',
    'UserXYZ',
    'user.ini',
    'alert(42)',
  ]
  c.configure({
    ...defaults,
    notes: secrets.join(' '),
    plugins: 'UserXYZ',
    game: 'ABC123',
    firmware: '10.20.30.40',
  })
  c.begin(1)
  c.receive(
    Buffer.from(
      '=HYPERLINK("file:///") SIGABRT CE-108255-1 GTA VI module=user.ini ' + secrets.join(' ') + '\n',
    ),
    120100,
  )
  c.tick(181000)
  const data = report(store.db, 1)
  const md = markdown(data)
  for (const s of secrets) assert.ok(!md.includes(s), s)
  for (const s of ['SIGABRT', 'CE-108255-1', 'GTA VI', 'Perguntas', 'Possíveis causas'])
    assert.ok(md.includes(s))
  const csv = [...serialize(data.evidence, 'csv')].join('')
  assert.ok(csv.includes("'=HYPERLINK"))
  assert.equal(JSON.parse([...serialize(data.evidence, 'json')].join(''))[0].seq, 1)
})

test('rotação conserva bytes exatos, inclusive UTF-8 dividido entre arquivos', (t) => {
  const tmp = temporary()
  t.after(tmp.remove)
  const raw = new RawFiles(tmp.dir, 17)
  const bytes = Buffer.from('teste de rotação\r\n'.repeat(80))
  raw.append(bytes)
  raw.close()
  const parts = readdirSync(tmp.dir)
    .sort()
    .map((f) => readFileSync(join(tmp.dir, f)))
  assert.ok(parts.every((p) => p.length <= 17))
  assert.deepEqual(Buffer.concat(parts), bytes)
  assert.deepEqual(Buffer.concat([...RawFiles.tail(tmp.dir, 19)].map((p) => p.bytes)), bytes.subarray(19))
})

test('recuperação do cursor após interrupção de uma escrita em lote', (t) => {
  const tmp = temporary()
  t.after(tmp.remove)
  const store = new Store(tmp.dir)
  const capture = new Capture(store)
  capture.begin()
  capture.receive(Buffer.from('um\ndois\npar'))
  capture.flush()
  capture.receive(Buffer.from('cial\nSIGSEGV\nfragmento'))
  capture.abandon()
  store.close()
  const store2 = new Store(tmp.dir)
  new Capture(store2)
  assert.deepEqual(
    logPage(store2.db, { sessionId: 1 }).rows.map((r) => r.text),
    ['um', 'dois', 'parcial', 'SIGSEGV', 'fragmento'],
  )
  assert.equal(store2.incident(1)?.state, 'interrupted')
  assert.ok(store2.latest()?.end)
  new Capture(store2)
  assert.equal(store2.session(1)?.total, 5)
  assert.equal(store2.session(1)?.incidents, 1)
  store2.close()
})

test('retenção por idade e tamanho protege incidente e sessão ativa', (t) => {
  const { store, c } = setup(t)
  c.begin(100)
  c.receive(Buffer.from('primeira\n'), 101)
  c.end('fim', 110)
  c.begin(200)
  c.manual(210)
  c.end('fim', 220)
  c.begin(300)
  store.maintain(defaults, Date.now())
  assert.equal(store.session(1), undefined)
  assert.ok(!existsSync(store.raw(1)))
  assert.ok(store.session(2))
  assert.ok(store.session(3))
  store.run('UPDATE incidents SET pinned=0')
  store.maintain({ ...defaults, storageMB: 0.001 }, 310)
  assert.equal(store.session(2), undefined)
  assert.ok(store.session(3))
})
