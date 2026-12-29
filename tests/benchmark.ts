import { cpus } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { fixture, until } from './helper.js'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'

const count = 100000
console.log(process.platform, process.version, cpus()[0]?.model)
for (let run = 1; run <= 3; run++) {
  const f = await fixture()
  const delay = monitorEventLoopDelay({ resolution: 10 })
  try {
    delay.enable()
    await pause(50)
    const start = performance.now()
    const mem = process.memoryUsage().rss
    await f.sim.burst(count)
    await until(() => f.app.runtime.store.latest()?.total === count, 'carga', 60000)
    const ms = performance.now() - start
    await pause(40)
    delay.disable()
    const { runtime } = f.app
    const session = runtime.store.latest()!
    assert.equal(session.incidents, 0)
    assert.equal(session.errors, 0)
    assert.equal(session.total, count)
    await runtime.daily.flush(true)
    assert.equal(
      runtime.daily.list(1, 10).items.reduce((sum, file) => sum + file.records, 0),
      count,
    )
    const elapsed = (v: number) => Math.round(v / 10000) / 100
    const searchStart = performance.now()
    const result = await f.api<{ rows: unknown[] }>('logs?sessionId=1&q=carga%201%20')
    assert.equal(result.rows.length, 1)
    console.log({
      run,
      lines: session.total,
      durationMs: Math.round(ms),
      rowsSecond: Math.round((count * 1000) / ms),
      p50ms: elapsed(delay.percentile(50)),
      p95ms: elapsed(delay.percentile(95)),
      maxMs: elapsed(delay.max),
      rssDeltaMiB: Math.round((process.memoryUsage().rss - mem) / 1048576),
      queryMs: Math.round(performance.now() - searchStart),
    })
  } finally {
    await f.close()
  }
}
