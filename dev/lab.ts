import { resolve } from 'node:path'
import { startMonitor } from '../server/app.js'
import { simulator } from './simulator.js'

const sim = await simulator(43232)
const { close } = await startMonitor({
  dir: resolve('.lab'),
  web: resolve('web'),
  port: 3100,
  lab: { port: sim.port },
})
console.log('SIMULAÇÃO LOCAL · http://127.0.0.1:3100 · TCP 127.0.0.1:43232')
console.log('Dados sintéticos exclusivos de desenvolvimento. Ctrl+C para encerrar.')
const events = [
  '[SceShellCore] INFO  sessão de demonstração iniciada',
  '[kernel] DEBUG  fila de eventos esvaziada',
  '[SceAppMgr] process=eboot.bin GTA VI PPSA01547',
  '[fs] SUCCESS  arquivo de teste acessível',
  '[display] FPS=60',
  '[kernel] WARNING  solicitação em espera',
  '[memory] memory available=5210 MiB',
  '[driver] GPU temperature=61 °C',
  '[storage] ERROR  I/O error',
  '[kernel] INFO  sistema em execução',
  '[app] process=eboot.bin allocation failed',
  '[app] GTA VI eboot.bin SIGSEGV module=demo.sprx',
  '[app] CE-108255-1 process terminated',
  '[SceShellCore] INFO  retorno à tela inicial',
]
let tick = 0
const timer = setInterval(() => {
  const idx = tick++ % 80
  const line = idx < events.length ? events[idx] : '[kernel] INFO  evento de laboratório ' + tick
  void sim.send('[SIM] ' + line + '\n')
}, 1000)
async function stop() {
  clearInterval(timer)
  await close()
  await sim.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
