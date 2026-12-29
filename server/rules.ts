import { isIPv4 } from 'node:net'
import { RE2JS } from 're2js'
import { z } from 'zod'
import {
  categories,
  levels,
  type Category,
  type Findings,
  type Level,
  type Measurement,
  type Rule,
  type Settings,
} from '../shared/model.js'

const rule = (id: string, name: string, pattern: string, level: Level, category: Category): Rule => ({
  id,
  name,
  pattern,
  level,
  category,
  regex: true,
  enabled: true,
})
const [app, access, memory, gpu, disk, os, plugins, network, unknown] = categories

export const defaults: Settings = {
  ip: '',
  port: 3232,
  ftpEnabled: false,
  ftpPort: 2121,
  ftpMaxMB: 512,
  firmware: 'Não informado',
  game: '',
  plugins: '',
  notes: '',
  autoConnect: true,
  reconnect: true,
  timeoutMs: 6000,
  storageMB: 2048,
  rotationMB: 16,
  retentionDays: 30,
  rules: [
    rule(
      'invalid',
      'Falha de acesso',
      String.raw`\b(SIGSEGV|SIGBUS|segmentation fault|general protection fault|page fault)\b`,
      'POSSIBLE CRASH',
      access,
    ),
    rule(
      'exception',
      'Exceção de aplicação',
      String.raw`\b(SIGABRT|SIGILL|SIGFPE|unhandled exception|application crash|CE-108255-1)\b`,
      'POSSIBLE CRASH',
      app,
    ),
    rule(
      'terminated',
      'Encerramento de processo',
      String.raw`\bprocess terminated\b`,
      'POSSIBLE CRASH',
      app,
    ),
    rule('fatal', 'Erro fatal', String.raw`\bfatal error\b`, 'POSSIBLE CRASH', app),
    rule('panic', 'Pânico do kernel', String.raw`\bkernel panic\b`, 'POSSIBLE CRASH', os),
    rule(
      'memory',
      'Falha de alocação',
      String.raw`\b(out of memory|allocation failed|ENOMEM)\b`,
      'CRITICAL',
      memory,
    ),
    rule('gpu', 'Falha gráfica', String.raw`\bGPU[ :_-]+(fault|hang|timeout)\b`, 'CRITICAL', gpu),
    rule(
      'disk',
      'Erro de leitura ou escrita',
      String.raw`\b(I/O error|storage error|disk error|NVMe error)\b`,
      'ERROR',
      disk,
    ),
    rule(
      'plugin',
      'Erro em componente',
      String.raw`\b(plugin|sprx|prx)\b.{0,50}\b(error|failed|fault)\b`,
      'ERROR',
      plugins,
    ),
    rule(
      'network',
      'Erro de rede registrado',
      String.raw`\b(ECONNRESET|ECONNREFUSED|network unreachable|connection lost)\b`,
      'WARNING',
      network,
    ),
    rule(
      'gta',
      'GTA VI e identificadores em investigação',
      String.raw`\b(GTA[ _-]?(VI|6)|Grand Theft Auto (VI|6)|PPSA01547|PPSA29660|PPSA38500)\b`,
      'INFO',
      unknown,
    ),
    rule('eboot', 'Executável principal', String.raw`\beboot\.bin\b`, 'INFO', unknown),
    rule('critical', 'Crítico', String.raw`\b(critical|fatal|panic)\b`, 'CRITICAL', unknown),
    rule(
      'error',
      'Erro',
      String.raw`\b(error|err|failed|failure|exception|CE-\d{5,7}-\d)\b`,
      'ERROR',
      unknown,
    ),
    rule(
      'warning',
      'Alerta',
      String.raw`\b(warn|warning|alert|overheat|thermal throttling)\b`,
      'WARNING',
      unknown,
    ),
    rule('success', 'Sucesso', String.raw`\b(success|succeeded|successful|ok)\b`, 'SUCCESS', unknown),
    rule('debug', 'Depuração', String.raw`\b(debug|trace|verbose)\b`, 'DEBUG', unknown),
  ],
}

export const endpointSchema = z.object({
  ip: z
    .string()
    .refine(
      (v) => isIPv4(v) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.)/.test(v),
      'Use um IPv4 de rede local.',
    ),
  port: z.number().int().min(1).max(65535),
})
export const notesSchema = z.string().max(8000)
export const sessionSchema = z.object({
  firmware: z.string().trim().min(1).max(48),
  game: z.string().trim().max(120),
  plugins: z.string().trim().max(1000),
  notes: notesSchema,
})
export const settingsSchema = endpointSchema
  .extend(sessionSchema.shape)
  .extend({
    // Empty settings let a fresh install import local files before configuring TCP.
    // The probe endpoint always requires a valid, non-empty LAN address.
    ip: z.union([z.literal(''), endpointSchema.shape.ip]),
    ftpEnabled: z.boolean().default(defaults.ftpEnabled),
    ftpPort: endpointSchema.shape.port.default(defaults.ftpPort),
    ftpMaxMB: z.number().int().min(1).max(4096).default(defaults.ftpMaxMB),
    autoConnect: z.boolean(),
    reconnect: z.boolean(),
    timeoutMs: z.number().int().min(1000).max(60000),
    storageMB: z.number().int().min(64).max(1048576),
    retentionDays: z.number().int().min(1).max(3650),
    rotationMB: z.number().int().min(1).max(512),
    rules: z
      .array(
        z.object({
          id: z.string().regex(/^[\w-]{1,64}$/),
          name: z.string().trim().min(1).max(100),
          pattern: z.string().min(1).max(256),
          regex: z.boolean(),
          level: z.enum(levels),
          category: z.enum(categories),
          enabled: z.boolean(),
        }),
      )
      .max(100),
  })
  .strict()
  .refine((s) => !s.ftpEnabled || s.ftpPort !== s.port, 'Use portas diferentes para o FTP e o klogsrv.')
  .refine((s) => new Set(s.rules.map((r) => r.id)).size === s.rules.length, 'Regras com ID duplicado.')

export class InputError extends Error {}
export function compileSearch(pattern: string) {
  try {
    const re = RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE)
    if (re.programSize() > 4000) throw new InputError('Expressão muito complexa.')
    return (s: string) => re.test(s)
  } catch {
    throw new InputError('Expressão regular inválida ou complexa demais. Use a sintaxe RE2.')
  }
}

function compileRule(r: Rule) {
  if (!r.regex) {
    const lower = r.pattern.toLowerCase()
    return (s: string) => s.toLowerCase().includes(lower)
  }
  // Only immutable, known expressions take the JS fast path.
  if (defaults.rules.some((d) => d.pattern === r.pattern)) {
    const re = new RegExp(r.pattern, 'i')
    return (s: string) => re.test(s)
  }
  try {
    return compileSearch(r.pattern)
  } catch {
    throw new InputError('Verifique a expressão regular em “' + r.name + '” (sintaxe RE2).')
  }
}

export function createClassifier(rules: Rule[]) {
  const tests = rules.map((r) => ({ ...r, test: compileRule(r) })).filter((r) => r.enabled)
  return (text: string) => {
    let level: Level | undefined
    const findings: Findings = {}
    // Runtime startup lists signal handlers, not fatal exceptions.
    const normalHandler = /^(?:<\d+>)?\s*SIG(?:SEGV|BUS|ILL|FPE|ABRT):\s*normal\s*$/i.test(text)
    const dumpFile = /\bprosperocore-[\w.-]+/i.test(text)
    const process =
      text.match(/\b(?:proc(?:ess)?(?:[ _]?name)?|executable|comm)\s*[:=]\s*["']?([\w.$-]{1,96})/i)?.[1] ??
      (!dumpFile ? text.match(/\b([\w$.-]{1,90}\.(?:bin|elf|self|exe))\b/i)?.[1] : undefined) ??
      text.match(/\b([A-Za-z_][\w.-]{1,80})\[\d+\]:/)?.[1] ??
      null
    const signal = !normalHandler && text.match(/\bSIG(?:SEGV|BUS|ABRT|ILL|FPE|TRAP|KILL|TERM|SYS)\b/i)?.[0]
    const code =
      text.match(/\b(?:CE|NP|WS|SU|NW|E|WV)-\d{4,8}-\d{1,3}\b/i)?.[0] ??
      text.match(/^(?:<\d+>)?\s*#\s*exception:\s*(0x[a-f0-9]{4,16})\b/i)?.[1] ??
      text.match(
        /\b(?:error(?:[ _]?code)?|errno|code|result)\s*[:=]\s*(-?0x[a-f\d]{4,16}|-?\d{2,10})\b/i,
      )?.[1]
    const module =
      text.match(/\b(?:module|mod|library)\s*[:=]\s*["']?([\w.$-]{1,100})/i)?.[1] ??
      (!/^(?:<\d+>)?\s*#\s*\//.test(text)
        ? text.match(/\b([\w.-]{1,92}\.(?:sprx|prx|so|dll))\b/i)?.[1]
        : undefined)
    const title = text.match(
      /\b(?:(?:PPSA|CUSA|NPXS)\d{5}|GTA[ _-]?(?:VI|6)|Grand Theft Auto (?:VI|6))\b/i,
    )?.[0]
    if (signal) findings.signal = signal.toUpperCase()
    if (code && !/^-?(?:0x)?0+$/i.test(code)) findings.code = code
    if (module) findings.module = module
    if (title) findings.title = title.toUpperCase()
    let gta = false
    for (const r of tests) {
      if (normalHandler && (r.id === 'invalid' || r.id === 'exception')) continue
      if (!r.test(text)) continue
      if (r.id === 'gta') gta = true
      if (!level || levels.indexOf(r.level) > levels.indexOf(level)) level = r.level
      if (r.category !== unknown && !findings.categories?.includes(r.category))
        (findings.categories ??= []).push(r.category)
      if (levels.indexOf(r.level) >= 3) (findings.rules ??= []).push(r.name)
    }
    return { level: level ?? ('INFO' as Level), process, gta, findings }
  }
}

// Strict labels and units, no inference from unrelated numbers.
export function telemetry(text: string): Measurement[] {
  const data: Measurement[] = []
  const re = /\b(CPU|GPU|SoC)[ _.-]*(?:temp(?:erature)?)\s*[:=]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*°?C\b/gi
  for (const m of text.matchAll(re))
    data.push({
      metric: m[1].toLowerCase() as 'cpu' | 'gpu' | 'soc',
      value: Number(m[2].replace(',', '.')),
      unit: '°C',
    })
  for (const m of text.matchAll(
    /\b(?:mem(?:ory)?|RAM)[ _.-]*(used|free|available|usage)\s*[:=]\s*(\d+(?:[.,]\d+)?)\s*(%|[KMG]i?B\b)/gi,
  )) {
    data.push({
      metric: /used|usage/i.test(m[1]) ? 'used' : 'free',
      value: Number(m[2].replace(',', '.')),
      unit: m[3].toUpperCase().replace('I', 'i'),
    })
  }
  const freq = text.match(/\b(?:frequency|freq|clock)\s*[:=]\s*(\d+(?:[.,]\d+)?)\s*([GMK]Hz)\b/i)
  if (freq)
    data.push({
      metric: 'frequency',
      value: Number(freq[1].replace(',', '.')),
      unit: freq[2][0].toUpperCase() + 'Hz',
    })
  const fps = text.match(/\bfps\s*[:=]\s*(\d+(?:[.,]\d+)?)\b/i)
  if (fps) data.push({ metric: 'fps', value: Number(fps[1].replace(',', '.')), unit: 'FPS' })
  if (/\b(?:thermal (?:event|throttling|warning|shutdown)|overheat(?:ing)?)\b/i.test(text))
    data.push({ metric: 'thermal', value: 1, unit: 'evento' })
  if (/\b(?:I\/O error|storage error|disk error|NVMe error)\b/i.test(text))
    data.push({ metric: 'storage', value: 1, unit: 'evento' })
  return data.filter((d) => Number.isFinite(d.value))
}
