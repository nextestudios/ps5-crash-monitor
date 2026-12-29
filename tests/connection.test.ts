import { strict as assert } from 'node:assert'
import test from 'node:test'
import { Socket } from 'node:net'
import { Connection, probe } from '../server/connection.js'
import { defaults } from '../server/rules.js'
import { simulator } from '../dev/simulator.js'
import { until } from './helper.js'

test('prazo expira antes do handshake e cancela novas tentativas quando solicitado', async (t) => {
  const link = new Connection(
    () => ({ ...defaults, ip: '127.0.0.1', timeoutMs: 50, reconnect: false }),
    10,
    () => {
      const socket = new Socket()
      socket.connect = (() => socket) as Socket['connect']
      return socket
    },
  )
  t.after(() => link.disconnect())
  link.connect()
  assert.equal(link.state.phase, 'connecting')
  await until(() => link.state.phase === 'error')
  assert.ok(link.state.error?.includes('ETIMEDOUT'))
  assert.equal(link.state.retryAt, null)
})
test('porta local recusada, backoff e retomada da conexão quando a fonte volta', async (t) => {
  const first = await simulator()
  const port = first.port
  await first.close()
  const settings = { ...defaults, ip: '127.0.0.1', port }
  const result = await probe(settings)
  assert.equal(result.ok, false)
  assert.ok(result.message.includes('ECONNREFUSED'))
  const link = new Connection(() => settings, 100)
  t.after(() => link.disconnect())
  link.connect()
  await until(() => link.state.phase === 'error')
  assert.ok(link.state.error?.includes('ECONNREFUSED'))
  assert.ok(link.state.retryAt)
  const again = await simulator(port)
  t.after(() => again.close())
  await until(() => link.state.phase === 'waiting')
  assert.equal(link.state.error, null)
  assert.equal(again.received, 0)
})
