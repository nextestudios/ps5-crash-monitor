import { isIPv4 } from 'node:net'
import type { LogRecord, Report, Evidence } from '../shared/model.js'

export const formats = ['txt', 'log', 'json', 'csv'] as const
export type Format = (typeof formats)[number]

const csv = (value: unknown) => {
  let v = String(value ?? '')
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(v) || /^[\t\r\n]/.test(v)) v = "'" + v
  return '"' + v.replaceAll('"', '""') + '"'
}
export function* serialize(rows: Iterable<LogRecord>, format: Format) {
  if (format === 'json') yield '[\n'
  if (format === 'csv') yield '\ufeffsessao,linha,horario_utc,severidade,processo,parcial,registro\r\n'
  let first = true
  for (const r of rows) {
    const ts = r.ts ? new Date(r.ts).toISOString() : ''
    if (format === 'log') yield r.text + '\n'
    if (format === 'txt') yield ts + '  #' + r.seq + '  [' + r.level + ']  ' + r.text + '\r\n'
    if (format === 'csv')
      yield (
        [r.sessionId, r.seq, ts, r.level, r.process, r.partial ? 'sim' : 'não', r.text].map(csv).join(',') +
        '\r\n'
      )
    if (format === 'json') yield (first ? '' : ',\n') + JSON.stringify(r)
    first = false
  }
  if (format === 'json') yield '\n]\n'
}

// Shared reports are built from a closed vocabulary. Never forward arbitrary
// log text, user notes, IPs, filenames, custom rule names or plugin names.
const indicators = [
  'SIGSEGV',
  'SIGBUS',
  'SIGABRT',
  'SIGILL',
  'SIGFPE',
  'SIGTRAP',
  'SIGKILL',
  'SIGTERM',
  'SIGSYS',
  'segmentation fault',
  'general protection fault',
  'page fault',
  'out of memory',
  'allocation failed',
  'GPU fault',
  'GPU hang',
  'GPU timeout',
  'I/O error',
  'kernel panic',
  'fatal error',
  'unhandled exception',
  'process terminated',
  'application crash',
  'CE-108255-1',
  'eboot.bin',
  'GTA VI',
  'GTA 6',
  'Grand Theft Auto VI',
  'PPSA01547',
  'PPSA29660',
  'PPSA38500',
  'thermal throttling',
  'thermal warning',
  'overheating',
  'ENOMEM',
  'network unreachable',
  'ECONNRESET',
  'ECONNREFUSED',
  'plugin',
  'storage error',
  'disk error',
]
const safeVersion = (s: string) =>
  !isIPv4(s.trim().replace(/^v/i, '')) && /^v?\d{1,3}(?:\.\d{1,4}){1,3}$/i.test(s.trim())
    ? s.trim()
    : s
      ? 'omitida'
      : 'não informada'
const safeCode = (s?: string | null) =>
  s && /^(?:CE|NP|WS|SU|NW|E|WV)-\d{4,8}-\d{1,3}$/i.test(s)
    ? s.toUpperCase()
    : s
      ? 'omitido'
      : 'não identificado'
const safeSignal = (s?: string | null) => (s && indicators.includes(s) ? s : 'não identificado')
const safeProcess = (s: string | null) =>
  s?.toLowerCase() === 'eboot.bin' ? 'eboot.bin' : s ? 'nome omitido' : 'não identificado'
const date = (ts: number) => (ts ? new Date(ts).toISOString() : 'horário indisponível')
function project(row: Evidence) {
  const text = row.text.toLowerCase()
  const hits = indicators.filter((token) => text.includes(token.toLowerCase()))
  const code = safeCode(row.findings.code)
  if (code.includes('-') && !hits.includes(code)) hits.push(code)
  return hits.length ? hits.join(' · ') : 'conteúdo omitido'
}
export function markdown(report: Report) {
  const { session: s, incident: i, hypotheses, evidence, missing } = report
  const pluginCount = s.plugins.split(/[,;\n]+/).filter((p) => p.trim()).length
  const state = { interrupted: 'interrompida', complete: 'concluída', collecting: 'em andamento' }[i.state]
  const mode = { auto: 'automática', manual: 'manual', both: 'manual e automática' }[i.mode]
  const summary = [
    '# PS5 Crash Monitor — diagnóstico do incidente ' + i.id,
    '',
    '## Console e sessão',
    '',
    '- PlayStation 5 Fat · firmware ' +
      (s.firmware === 'Não informado' ? 'não informado' : safeVersion(s.firmware)) +
      ' · compatibilidade sem validação independente.',
    s.timing === 'order'
      ? '- Sessão importada ' + s.id + ' sem horário verificável.'
      : '- Sessão local ' +
        s.id +
        ' iniciada em ' +
        date(s.start) +
        '. Tempo até o evento de ' +
        Math.max(0, Math.floor((i.ts - s.start) / 1000)) +
        ' s.',
    '- Versão do jogo ' +
      safeVersion(s.game) +
      '. ' +
      (pluginCount
        ? String(pluginCount) +
          (pluginCount === 1 ? ' plugin informado, nome omitido.' : ' plugins informados, nomes omitidos.')
        : 'Plugins não informados.'),
    s.timing === 'tcp'
      ? '- Fonte klogsrv via TCP. Os horários são de recebimento no PC, em UTC.'
      : '- Fonte de dados local importada. Só os horários explícitos e ordenados são apresentados em UTC.',
    '',
    '## Resumo',
    '',
    '- Possível crash em ' + date(i.ts) + ' · identificação ' + mode + ' · coleta ' + state + '.',
    ...(report.mark
      ? [
          '- Primeira marcação manual em ' +
            date(report.mark.ts) +
            ' · ' +
            (report.mark.source === 'archive'
              ? 'linha escolhida ' + report.mark.seq
              : report.mark.seq
                ? 'após a linha ' + report.mark.seq
                : 'antes do primeiro registro') +
            '.',
        ]
      : []),
    '- Processo ' +
      safeProcess(i.process) +
      ' · sinal ' +
      safeSignal(i.signal) +
      ' · código ' +
      safeCode(i.code) +
      '.',
    '- Módulo ' + (i.module ? 'presente, nome omitido.' : 'não identificado.'),
    (s.timing === 'order' ? '- Contexto por ordem de linhas. ' : '- Janela de −120 s a +60 s. ') +
      'Total de registros — ' +
      report.total +
      '. Registros anteriores — ' +
      report.before +
      '. Posteriores — ' +
      report.after +
      '. Interrupções registradas — ' +
      report.gaps.length +
      '.',
    '',
    '## Erros e evidências',
    '',
    '- Registros de erro ou de maior severidade na janela — ' +
      report.errors +
      '. Sinais de possível crash agrupados — ' +
      i.matches +
      '.',
    '- A seleção abaixo contém indicadores reconhecidos. O conteúdo livre foi suprimido para proteger dados pessoais e credenciais.',
    '',
    '## Sequência temporal e registros relevantes',
    '',
    '| Horário UTC | Linha | Nível | Indicadores |',
    '|---|---:|---|---|',
    ...evidence.map(
      (row) => '| ' + date(row.ts) + ' | ' + row.seq + ' | ' + row.level + ' | ' + project(row) + ' |',
    ),
    ...(evidence.length ? [] : ['| ' + date(i.ts) + ' | — | Marcação | Sem registros |']),
    '',
    '## Possíveis causas',
    '',
    ...hypotheses.flatMap((h) => [
      '### ' + h.category,
      '',
      h.why + ' Confiança na associação à categoria — ' + h.confidence.toLowerCase() + '.',
      '',
      'Evidências — ' +
        (h.lines.length
          ? (h.lines.length === 1 ? 'linha ' : 'linhas ') + h.lines.join(', ')
          : 'sem linha conclusiva') +
        '. ' +
        h.recommendation,
      '',
    ]),
    'Os indicadores não confirmam a causa do encerramento nem comprovam defeito físico.',
    '',
    '## Informações ausentes',
    '',
    ...missing.map((item) => '- ' + item),
    '- A fonte não garante telemetria, eventos do jogo ou o estado do console após o evento.',
    '- Endereço de rede, identificadores pessoais, anotações, nomes livres e segredos não são incluídos.',
    '',
    '## Perguntas para investigação',
    '',
    '1. Quais linhas sustentam cada hipótese e quais dados ainda faltam?',
    '2. A sequência é compatível com o fechamento apenas do jogo, com o console ainda responsivo?',
    '3. Que comparações entre versões, sessões e plugins podem separar coincidências de padrões repetidos?',
    '4. Que observações adicionais, sem alterar o console ou o jogo, ajudariam a confirmar a hipótese?',
    '',
  ]
  return summary.join('\n')
}
