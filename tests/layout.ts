import { existsSync, mkdirSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium } from 'playwright'
import { fixture, until } from './helper.js'

const dir = resolve('.checks')
mkdirSync(dir, { recursive: true })
const channel = existsSync(chromium.executablePath())
  ? undefined
  : existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'chrome'
    : 'msedge'
const browser = await chromium.launch({ channel, headless: true })
const f = await fixture()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR' })
page.setDefaultTimeout(5000)
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
const widths = [320, 360, 390, 430, 540, 660, 760, 800, 960, 970, 1024, 1180, 1280, 1366, 1600]
async function check(stage: string, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const excess = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  if (excess > 1) errors.push(stage + ' ' + width + 'px excedeu a tela em ' + excess + 'px')
}
async function shot(stage: string) {
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: resolve(dir, stage + '.png'), fullPage: true, animations: 'disabled' })
}
let sent = 0
const events = [
  '[kernel] INFO  fila de eventos processada',
  '[SceShellCore] INFO  aplicativo em primeiro plano',
  '[kernel] DEBUG  atualização do contexto',
  '[SceAppMgr] INFO  processo ativo eboot.bin',
  '[kernel] SUCCESS  operação concluída',
  '[SceAppMgr] INFO  sessão do aplicativo ativa',
  '[kernel] DEBUG  sincronização concluída',
]
async function feed() {
  const start = Date.now()
  for (let k = 0; k < 65; k++) {
    await pause(Math.max(0, start + k * 1000 - Date.now()))
    const n = Math.max(
      3,
      Math.round(
        20 + 8 * Math.sin(k / 3.4) + 3 * Math.cos(1.6 * k) + (k % 7 === 0 ? 10 : 0) + (k === 38 ? 22 : 0),
      ),
    )
    const rows = Array.from({ length: n }, (_, j) => events[(j + k) % events.length])
    if (k % 5 === 0) rows.push('[kernel] WARNING  fila de leitura em espera')
    if (k === 29 || k === 37) rows.push('[storage] ERROR  I/O error')
    if (k === 38) rows.push('GTA VI eboot.bin SIGSEGV module=game.sprx', 'CE-108255-1 process terminated')
    if (k >= 63)
      rows.push(
        '[kernel] WARNING  solicitação em espera',
        '[SceShellCore] INFO  retorno à tela inicial',
        '[kernel] SUCCESS  contexto atualizado',
        '[kernel] DEBUG  fila de eventos processada',
      )
    sent += rows.length
    await f.sim.send(rows.join('\n') + '\n')
  }
}
try {
  await page.goto(f.base)
  await page.getByRole('heading', { name: 'Visão geral' }).waitFor()
  await page.getByRole('combobox', { name: 'Período do gráfico' }).click()
  await page.getByRole('option', { name: 'Último minuto' }).click()
  const loading = feed()
  for (const [route, name] of [
    ['', 'painel'],
    ['logs', 'terminal'],
    ['incidentes', 'incidentes'],
    ['sessoes', 'sessões'],
    ['configuracoes', 'configuração'],
  ]) {
    await page.evaluate((hash) => {
      location.hash = '/' + hash
    }, route)
    await page.locator('.page').waitFor()
    await pause(300)
    for (const w of widths) {
      await check(name, w)
      if (w === 320 || w === 1024) await shot('test-' + route + '-' + w)
    }
  }
  await page.evaluate(() => {
    location.hash = '/'
  })
  await check('visão geral', 1440)
  await page.getByRole('combobox', { name: 'Período do gráfico' }).click()
  await page.getByRole('option', { name: 'Último minuto' }).click()
  await page.locator('h1').click()
  await loading
  await until(() => f.app.runtime.store.latest()?.total === sent, 'fim da coleta')
  await pause(1700)
  await shot('painel-simulacao')
  await check('visão geral', 390)
  await shot('painel-celular')
  assert.equal(f.app.runtime.store.latest()?.incidents, 1)
  assert.equal(f.sim.received, 0)
  await f.sim.close()
  await until(() => f.app.runtime.link.state.attempt >= 3, 'reconexão')
  for (const w of [320, 390, 768, 1024, 1440]) {
    await check('reconexão', w)
    await shot('reconexao-' + w)
  }
  assert.equal(f.app.runtime.store.latest()?.incidents, 1)
  assert.deepEqual(errors, [])
  console.log('Layout OK · 5 telas em 15 larguras · reconexão em 5 larguras ·', sent, 'linhas coletadas')
} finally {
  await browser.close()
  await f.close()
}
