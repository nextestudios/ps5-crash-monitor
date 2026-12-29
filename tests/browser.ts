import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Locator } from 'playwright'
import { fixture, until, temporary } from './helper.js'
import { ftpServer, dump, prepare, ready, start } from './ftp-server.js'
import { startMonitor } from '../server/app.js'
import type { Settings } from '../shared/model.js'

const path = resolve('.checks')
mkdirSync(path, { recursive: true })
const channel = existsSync(chromium.executablePath())
  ? undefined
  : existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'chrome'
    : existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
      ? 'msedge'
      : undefined
const browser = await chromium.launch({ channel, headless: true })
const ftp = await ftpServer()
const f = await fixture(false, ftp.port)
const page = await browser.newPage({
  viewport: { width: 1440, height: 960 },
  locale: 'pt-BR',
  timezoneId: 'America/Sao_Paulo',
  reducedMotion: 'reduce',
})
await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: f.base })
page.setDefaultTimeout(6000)
const errors: string[] = []
const external: string[] = []
page.on('pageerror', (e) => {
  errors.push(e.message)
  console.error('Página', e.message)
})
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.type() === 'warning')
    console.log('Console', msg.type(), msg.text().slice(0, 300))
})
page.on('request', (req) => {
  if (!req.url().startsWith(f.base + '/')) external.push(req.url())
})
const button = (name: string) => page.getByRole('button', { name, exact: true })
const link = (name: string) => page.getByRole('link', { name, exact: true })
const text = (name: string) => page.getByText(name, { exact: true })
const view = async (name: string) => {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  await page.screenshot({ path: resolve(path, name + '.png'), fullPage: true, animations: 'disabled' })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(overflow <= 1, name + ' apresenta rolagem lateral de ' + overflow + 'px')
}
const download = async (element: Locator) => {
  const done = page.waitForEvent('download')
  await element.click()
  const file = await done
  return readFileSync(await file.path(), 'utf8')
}
const screen = async (width: number, height = 850) => page.setViewportSize({ width, height })
try {
  // First use in a separate, empty profile. Only loopback is permitted.
  const temp = temporary()
  const clean = await startMonitor({ dir: temp.dir, port: 0, web: resolve('web') })
  const onboarding = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'pt-BR' })
  const local = 'http://127.0.0.1:' + clean.port
  onboarding.setDefaultTimeout(6000)
  onboarding.on('pageerror', (e) => errors.push(e.message))
  onboarding.on('request', (req) => {
    if (!req.url().startsWith(local + '/')) external.push(req.url())
  })
  try {
    await onboarding.goto(local)
    await onboarding.getByText('IP não configurado', { exact: true }).waitFor()
    await onboarding.getByRole('link', { name: 'Configurar PS5' }).click()
    assert.equal(await onboarding.getByLabel('Endereço IP').inputValue(), '')
    assert.ok(await onboarding.getByRole('button', { name: 'Testar conexão' }).isDisabled())
    await onboarding.getByRole('link', { name: 'Visão geral' }).click()
    await onboarding.getByRole('link', { name: 'Importar arquivo' }).click()
    await onboarding.getByLabel('Arquivo de registros').setInputFiles({
      name: 'coleta.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('registro local\n'),
    })
    await onboarding.getByRole('button', { name: 'Importar registros' }).click()
    await onboarding.getByRole('heading', { name: 'Sessão #0001' }).waitFor()
    assert.equal(clean.runtime.store.session(1)?.timing, 'order')
    assert.equal(clean.runtime.snapshot().link.phase, 'offline')
    assert.equal(clean.runtime.snapshot().session, null)
    await onboarding.getByRole('link', { name: 'Configurações' }).click()
    await onboarding.getByRole('switch', { name: 'Conectar ao iniciar' }).click()
    await onboarding.getByLabel('Endereço IP').fill('10.0.0.2')
    await onboarding.getByRole('button', { name: 'Salvar alterações' }).first().click()
    await onboarding.getByText('Configurações salvas no computador.').waitFor()
    assert.equal(clean.runtime.settings.autoConnect, false)
    assert.equal(clean.runtime.settings.ip, '10.0.0.2')
    assert.equal(clean.runtime.snapshot().link.phase, 'offline')
  } finally {
    await onboarding.close()
    await clean.close()
    temp.remove()
  }
  await page.goto(f.base)
  await text('Desconectado').waitFor()
  await view('overview-offline')
  await button('Testar conexão').click()
  await page.getByText(/Porta TCP acessível/).waitFor()
  await until(() => f.sim.clients.size === 0, 'fim do teste de porta')
  await button('Fechar aviso').click()
  await button('Conectar').click()
  await text('Conectado aguardando registros').waitFor()
  await f.sim.send(
    'kernel: inicialização concluída\nGTA VI eboot.bin\nCPU temp=54 °C\n[teste] <img src=x onerror=alert(1)>\n',
  )
  await text('Recebendo registros').waitFor()
  await page.locator('.recent-line').first().waitFor()
  await button('Telemetria de hardware Ver métricas').click()
  await text('54 °C').waitFor()
  assert.equal(await text('Telemetria indisponível').count(), 8)
  await view('hardware')
  await button('Telemetria de hardware').click()
  await link('Logs em tempo real').click()
  await page.locator('.log-row').first().waitFor()
  assert.equal(await page.locator('.log-row img').count(), 0)
  assert.ok((await page.locator('.log-scroll').textContent())?.includes('<img src=x'))
  await button('Pausar').click()
  await f.sim.send('ERROR I/O error\nGTA VI eboot.bin SIGSEGV module=game.sprx\nCE-108255-1\n')
  await until(() => f.app.runtime.store.latest()?.total === 7, 'coleta durante a pausa')
  await page.getByText(/3 novos registros/).waitFor()
  assert.equal(await page.locator('.log-row').count(), 4)
  await button('Retomar').click()
  await button('Selecionar linha 6').click()
  await button('Selecionar linha 7').click()
  await button('Copiar (2)').click()
  assert.equal(
    (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'),
    'GTA VI eboot.bin SIGSEGV module=game.sprx\nCE-108255-1',
  )
  await button('Desmarcar registros').click()
  await button('Só GTA VI').click()
  await until(async () => (await page.locator('.log-row').count()) === 2, 'filtro GTA')
  await button('Só GTA VI').click()
  const search = page.getByRole('textbox', { name: 'Pesquisar registros' })
  await search.fill('SIGSEGV')
  await until(async () => (await page.locator('.log-row').count()) === 1, 'filtro textual')
  await button('Expressão regular').click()
  await search.fill('CE-\\d+')
  await button('Selecionar linha 7').waitFor()
  await search.fill('[')
  await page.getByText(/Expressão regular inválida/).waitFor()
  await button('Limpar pesquisa').click()
  await button('Expressão regular').click()
  await page.getByRole('combobox', { name: 'Severidade' }).click()
  await page.getByRole('option', { name: 'ERROR', exact: true }).click()
  await button('Selecionar linha 5').waitFor()
  await page.getByRole('combobox', { name: 'Severidade' }).click()
  await page.getByRole('option', { name: 'Todas as severidades' }).click()
  await button('Selecionar linha 6').waitFor()
  await button('Tela cheia').click()
  await button('Aumentar fonte').click()
  await button('Quebra de linha').click()
  await view('logs-full')
  await page.keyboard.press('Escape')
  await button('Tela cheia').waitFor()
  await button('Limpar visualização').click()
  await text('Visualização limpa').waitFor()
  await button('Restaurar histórico').click()
  await button('Selecionar linha 6').waitFor()
  assert.equal(f.app.runtime.store.latest()?.total, 7)
  await view('logs')
  await button('Marcar crash manualmente').click()
  await text('Ver incidente').click()
  await page.getByRole('heading', { name: 'SIGSEGV', exact: true }).waitFor()
  await text('Marcação após a linha 7').waitFor()
  await page.getByLabel('Observações do incidente').fill('texto privado')
  await button('Salvar observações').click()
  await text('Observações salvas.').waitFor()
  await button('Fechar aviso').click()
  const md = await download(link('Exportar diagnóstico para IA'))
  assert.ok(md.includes('SIGSEGV') && md.includes('após a linha 7') && !md.includes('texto privado'))
  await view('incident')
  await link('Visão geral').click()
  await f.sim.send(
    'DEBUG teste\nWARNING aguardando tarefa\n[sys] SUCCESS monitor ativo\n[app] fluxo de teste\n',
  )
  await page.locator('.recent-line').first().waitFor()
  await view('overview-live')
  await screen(390, 844)
  await view('overview-mobile')
  await button('Abrir menu').click()
  await link('Histórico de sessões').click()
  await button('TXT por dia').click()
  await page.getByRole('heading', { name: 'Registros por dia' }).waitFor()
  await page
    .getByRole('link', { name: /Baixar .*\.txt/ })
    .first()
    .waitFor()
  await view('daily-mobile')
  const daily = await download(page.getByRole('link', { name: /Baixar .*\.txt/ }).first())
  assert.ok(daily.includes('inicialização concluída') && daily.includes('CE-108255-1'))
  await page.keyboard.press('Escape')
  await button('Importar arquivo').click()
  await page.getByLabel('Arquivo de registros').setInputFiles({
    name: 'local.log',
    mimeType: 'text/plain',
    buffer: Buffer.from('início\nSIGBUS app.bin\nfim\n'),
  })
  await button('Importar registros').click()
  await page.getByRole('heading', { name: 'Sessão #0002' }).waitFor()
  await page.getByText(/Sem horários verificáveis/).waitFor()
  await view('session-mobile')
  await button('Marcar crash manualmente').click()
  await page.getByRole('spinbutton', { name: /Linha de referência/ }).fill('2')
  await button('Marcar nesta linha').click()
  await page.getByRole('heading', { name: 'SIGBUS', exact: true }).waitFor()
  await page.getByText(/Contexto em linhas/).waitFor()
  await view('imported-incident-mobile')
  await screen(1366, 850)
  await link('Histórico de sessões').first().click()
  await page.getByLabel('Comparar sessão 1', { exact: true }).check()
  await page.getByLabel('Comparar sessão 2', { exact: true }).check()
  await button('Comparar (2)').click()
  await text('Comparação de sessões').waitFor()
  await view('compare')
  await link('Configurações').click()
  await page.getByRole('tab', { name: 'Regras' }).click()
  await button('Adicionar regra').click()
  await page.getByLabel('Nome da regra').fill('Aviso local')
  await page.getByLabel('Padrão', { exact: true }).fill('EVENTO_DEV')
  await button('Aplicar regra').click()
  await button('Salvar alterações').first().click()
  await text('Configurações salvas no computador.').waitFor()
  assert.ok((await f.api<Settings>('settings')).rules.find((r) => r.name === 'Aviso local'))
  await view('rules')
  await page.getByRole('tab', { name: 'Conexão' }).click()
  await button('Testar FTP').click()
  await page.getByText(/FTP conectado. A pasta/).waitFor()
  assert.equal(
    await page
      .getByRole('switch', { name: 'Capturar relatórios automaticamente' })
      .getAttribute('aria-checked'),
    'true',
  )
  await view('settings')
  await screen(390)
  await view('settings-mobile')
  await screen(1366)
  await link('Logs em tempo real').click()
  await page.locator('.log-row').first().waitFor()
  await f.sim.send('EVENTO_DEV\n')
  await button('Selecionar linha 12').waitFor()
  await f.sim.burst(30000)
  await until(() => f.app.runtime.store.latest()?.total === 30012, 'carga via navegador', 20000)
  await button('Selecionar linha 30012').waitFor()
  const visible = await page.locator('.log-row').count()
  assert.ok(visible > 0 && visible < 100, 'A lista deve virtualizar as linhas')
  await button('Registros anteriores').click()
  await button('Selecionar linha 27013').waitFor()
  await button('Ir ao fim').click()
  await button('Selecionar linha 30012').waitFor()
  await search.fill('carga 1000 ')
  await button('Selecionar linha 1012').waitFor()
  await search.fill('')
  await button('Selecionar linha 30012').waitFor()
  await screen(390)
  await view('logs-mobile')
  ftp.files.set(dump, Buffer.from('dados binários de teste'))
  ftp.files.set('report.log', Buffer.from('relatório sintético do teste'))
  await f.sim.send(prepare + start + ready)
  await until(
    () => f.app.runtime.store.get("SELECT id FROM ftp_captures WHERE state='saved'"),
    'cópia completa',
  )
  const item = f.app.runtime.store.get<{ incidentId: number }>('SELECT incidentId FROM ftp_captures')!
  await page.goto(f.base + '/#/incidentes/' + item.incidentId)
  await text('Salvo no PC').waitFor()
  assert.equal(await download(page.getByRole('link', { name: /Binário ·/ })), 'dados binários de teste')
  assert.equal(
    await download(page.getByRole('link', { name: /report\.log ·/ })),
    'relatório sintético do teste',
  )
  await view('ftp-mobile')
  await screen(1366)
  await view('ftp-incident')
  await link('Visão geral').click()
  await button('Desconectar').click()
  await text('Desconectado').waitFor()
  assert.equal(f.app.runtime.store.latest()?.total, 30015)
  assert.equal(f.sim.received, 0)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log(
    'E2E concluído ·',
    browser.version(),
    '·',
    visible,
    'linhas no DOM para 30.012 recebidas · comprovados TXT e anexos FTP · 0 solicitações externas',
  )
} catch (e) {
  await page.screenshot({ path: resolve(path, 'failure.png'), fullPage: true })
  console.log(page.url(), (await page.locator('body').innerText()).slice(0, 1800))
  throw e
} finally {
  await browser.close()
  await f.close()
  await ftp.close()
}
