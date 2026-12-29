import test from 'node:test'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { temporary, until } from './helper.js'
import { Store } from '../server/database.js'
import { Capture } from '../server/capture.js'
import { logPage, report } from '../server/reader.js'
import { Runtime } from '../server/runtime.js'

test('processo encerrado sem fechar SQLite ou arquivo recupera o lote final e salva relatório', async (t) => {
  const tmp = temporary()
  t.after(tmp.remove)
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./crash-child.js', import.meta.url)), tmp.dir],
    { windowsHide: true },
  )
  assert.equal(result.status, 27, result.stderr.toString())
  const rt = new Runtime({ dir: tmp.dir, port: 0, web: '.' })
  try {
    const s = rt.store.latest()!
    assert.equal(s.total, 5)
    assert.equal(s.incidents, 1)
    assert.equal(s.reason, 'Encerramento inesperado · sessão recuperada')
    const raw = readFileSync(join(rt.store.raw(s.id), '00000001.log'))
    assert.equal(raw.length, s.rawBytes)
    assert.equal(
      logPage(rt.store.db, { sessionId: 1 })
        .rows.map((r) => r.text)
        .join('\n'),
      raw.toString(),
    )
    const r = report(rt.store.db, 1)
    assert.equal(r.incident.mode, 'auto')
    assert.equal(r.incident.state, 'interrupted')
    assert.equal(r.incident.matches, 2)
    assert.equal(r.incident.code, 'CE-108255-1')
    await until(() => rt.store.get('SELECT * FROM reports WHERE incidentId=1'))
    assert.equal(rt.store.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
  } finally {
    await rt.close()
  }
  const reopened = new Store(tmp.dir)
  new Capture(reopened)
  assert.equal(reopened.latest()?.total, 5)
  reopened.close()
})
test('falha durante a marcação interrompe a coleta e recupera bytes sem duplicação', async (t) => {
  const tmp = temporary()
  t.after(tmp.remove)
  const opts = { dir: tmp.dir, port: 0, web: '.' }
  const rt = new Runtime(opts)
  try {
    rt.capture.begin()
    rt.capture.receive(Buffer.from('confirmado\n'))
    rt.capture.flush()
    rt.capture.receive(Buffer.from('SIGSEGV eboot.bin\nfim\n'))
    rt.store.db.exec(`CREATE TEMP TRIGGER force_error BEFORE INSERT ON logs WHEN new.seq=3
      BEGIN SELECT RAISE(ABORT, 'erro de teste'); END`)
    const error = t.mock.method(console, 'error', () => {})
    assert.throws(() => rt.manual(), /armazenamento/)
    assert.equal(error.mock.callCount(), 1)
    error.mock.restore()
    assert.match(rt.snapshot().storageWarning!, /armazenamento/)
    assert.throws(() => rt.connect(), /armazenamento/)
    assert.equal(rt.store.latest()?.total, 1)
    assert.equal(rt.store.latest()?.incidents, 0)
    assert.equal(rt.store.latest()?.end, null)
  } finally {
    await rt.close()
  }
  const recovered = new Runtime(opts)
  try {
    assert.equal(recovered.store.latest()?.total, 3)
    assert.equal(recovered.store.latest()?.incidents, 1)
    assert.deepEqual(
      logPage(recovered.store.db, { sessionId: 1 }).rows.map((r) => r.seq),
      [1, 2, 3],
    )
    await until(() => recovered.store.get('SELECT * FROM reports WHERE incidentId=1'))
  } finally {
    await recovered.close()
  }
})
test('importação interrompida não aparece como coleta TCP recuperada', (t) => {
  const tmp = temporary()
  t.after(tmp.remove)
  const store = new Store(tmp.dir)
  const importing = new Capture(store, true)
  importing.beginImport('incompleto.log', 0, true)
  importing.importBatch([{ text: 'SIGBUS', end: 7, ts: 0, partial: false }])
  store.close()
  const after = new Store(tmp.dir)
  new Capture(after)
  assert.equal(after.session(1), undefined)
  assert.equal(after.incident(1), undefined)
  after.close()
})
