import { Store } from '../server/database.js'
import { Capture } from '../server/capture.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = process.argv[2]
if (!dir?.startsWith(join(tmpdir(), 'ps5-monitor-test-'))) process.exit(2)
const store = new Store(dir)
const capture = new Capture(store)
capture.begin()
capture.receive(Buffer.from('antes\neboot.bin SIGSEGV\npar'))
capture.flush()
capture.receive(Buffer.from('cial\nCE-108255-1\nrestante'))
// Deliberately omit close, tick, flush and every orderly shutdown path.
process.exit(27)
