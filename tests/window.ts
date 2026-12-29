import { setTimeout as pause } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { fixture, until } from './helper.js'
import type { Report, LogPage } from '../shared/model.js'

const f = await fixture()
const start = Date.now()
const at = async (seconds: number) => pause(Math.max(0, start + seconds * 1000 - Date.now()))
try {
  console.log('Teste com relógio real. Duração aproximada de 185 segundos.')
  await f.sim.send('fora da janela anterior\n')
  await at(4)
  await f.sim.send('anterior preservado\n')
  await at(61)
  assert.equal(f.app.runtime.link.state.phase, 'waiting')
  await f.sim.send('GTA VI eboot.bin\n')
  await at(122)
  await f.sim.send('SIGSEGV eboot.bin module=test.sprx\nCE-108255-1\n')
  await until(() => f.app.runtime.capture.capturing === 1, 'início do incidente')
  await f.api('mark', {})
  console.log('Incidente único iniciado após 122 segundos, com marcação manual agrupada.')
  await at(150)
  await f.sim.send('processo encerrado\n')
  await at(180)
  await f.sim.send('posterior preservado\n')
  await until(
    () => {
      const warning = f.app.runtime.snapshot().storageWarning
      if (warning) throw new Error(warning)
      return f.app.runtime.store.get('SELECT * FROM reports WHERE incidentId=1')
    },
    'relatório automático',
    10000,
  )
  await at(185)
  await f.sim.send('fora da janela posterior\n')
  await until(() => f.app.runtime.store.latest()?.total === 8)
  const r = await f.api<Report>('incidents/1')
  const logs = await f.api<LogPage>('logs?sessionId=1&incidentId=1')
  assert.equal(r.incident.state, 'complete')
  assert.equal(r.incident.mode, 'both')
  assert.equal(r.incident.matches, 2)
  assert.equal(r.mark?.source, 'live')
  assert.equal(r.mark?.seq, 5)
  assert.ok(r.mark.ts >= r.incident.ts)
  assert.deepEqual(
    logs.rows.map((row) => row.seq),
    [2, 3, 4, 5, 6, 7],
  )
  assert.equal(r.before, 2)
  assert.equal(r.after, 3)
  assert.equal(r.gaps.length, 0)
  assert.equal(f.sim.received, 0)
  console.log('Janela validada com TCP e relógio real.', {
    ms: Date.now() - start,
    total: r.total,
    antes: r.before,
    depois: r.after,
    estado: r.incident.state,
  })
} finally {
  await f.close()
}
