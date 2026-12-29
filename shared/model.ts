export const levels = [
  'DEBUG',
  'INFO',
  'SUCCESS',
  'WARNING',
  'ERROR',
  'CRITICAL',
  'POSSIBLE CRASH',
] as const
export type Level = (typeof levels)[number]
export const categories = [
  'Aplicação ou jogo',
  'Acesso inválido à memória',
  'Esgotamento de memória',
  'GPU',
  'Armazenamento',
  'Sistema operacional',
  'Plugins ou componentes adicionais',
  'Conectividade',
  'Causa desconhecida',
] as const
export type Category = (typeof categories)[number]

export interface Rule {
  id: string
  name: string
  pattern: string
  regex: boolean
  level: Level
  category: Category
  enabled: boolean
}

export interface Settings {
  ip: string
  port: number
  ftpEnabled: boolean
  ftpPort: number
  ftpMaxMB: number
  firmware: string
  game: string
  plugins: string
  notes: string
  autoConnect: boolean
  reconnect: boolean
  timeoutMs: number
  storageMB: number
  rotationMB: number
  retentionDays: number
  rules: Rule[]
}

export interface LogRecord {
  id: number
  sessionId: number
  seq: number
  ts: number
  level: Level
  text: string
  process: string | null
  gta: boolean
  partial: boolean
}
export interface Findings {
  signal?: string
  code?: string
  module?: string
  title?: string
  categories?: Category[]
  rules?: string[]
}
export interface Evidence extends LogRecord {
  findings: Findings
}
export type LinkPhase = 'offline' | 'connecting' | 'waiting' | 'receiving' | 'retrying' | 'error'
export const phases: Record<LinkPhase, string> = {
  offline: 'Desconectado',
  connecting: 'Conectando',
  waiting: 'Conectado aguardando registros',
  receiving: 'Recebendo registros',
  retrying: 'Reconectando',
  error: 'Erro de conexão',
}
export interface LinkState {
  phase: LinkPhase
  since: number | null
  lastData: number | null
  error: string | null
  retryAt: number | null
  attempt: number
}
export interface Session {
  timing: 'tcp' | 'timed' | 'order'
  fileName: string | null
  importedAt: number | null
  id: number
  start: number
  end: number | null
  lastSeen: number
  reason: string | null
  ip: string
  port: number
  firmware: string
  game: string
  plugins: string
  notes: string
  total: number
  errors: number
  warnings: number
  incidents: number
  gaps: number
  rawBytes: number
}
export interface Incident {
  id: number
  sessionId: number
  ts: number
  until: number
  triggerId: number | null
  triggerSeq: number | null
  firstId: number | null
  mode: 'manual' | 'auto' | 'both'
  state: 'collecting' | 'complete' | 'interrupted'
  process: string | null
  code: string | null
  module: string | null
  signal: string | null
  title: string | null
  level: Level
  matches: number
  notes: string
  pinned: number
}
export interface Hypothesis {
  category: Category
  confidence: 'Baixa' | 'Moderada' | 'Alta'
  why: string
  recommendation: string
  lines: number[]
}
export interface FtpCapture {
  id: number
  incidentId: number
  sessionId: number
  title: string
  started: number
  finished: number | null
  state: 'waiting' | 'transferring' | 'saved' | 'unverified' | 'failed' | 'interrupted'
  message: string
  dumpBytes: number
  reportBytes: number
}
export interface DailyFile {
  name: string
  day: string
  imported: number
  bytes: number
  records: number
}
export interface DailyList extends Page<DailyFile> {
  bytes: number
  warning: string | null
}
export interface Report {
  ftp: FtpCapture[]
  mark: { ts: number; seq: number; source: 'live' | 'archive' } | null
  incident: Incident
  session: Session
  evidence: Evidence[]
  before: number
  after: number
  errors: number
  total: number
  hypotheses: Hypothesis[]
  missing: string[]
  gaps: { ts: number; until: number | null; message: string }[]
}
export const metricLabels = {
  cpu: 'Temperatura da CPU',
  gpu: 'Temperatura da GPU',
  soc: 'Temperatura do SoC',
  used: 'Memória em uso',
  free: 'Memória disponível',
  thermal: 'Eventos térmicos',
  storage: 'Erros de armazenamento',
  frequency: 'Frequência de operação',
  fps: 'FPS',
}
export type Metric = keyof typeof metricLabels
export interface Measurement {
  metric: Metric
  value: number
  unit: string
}
export interface Sample extends Measurement {
  ts: number
  seq: number
}
export interface Bucket {
  ts: number
  total: number
  errors: number
  warnings: number
  incidents: number
}
export interface Snapshot {
  lab: boolean
  ftpAvailable: boolean
  link: LinkState
  ip: string
  port: number
  firmware: string
  session: Session | null
  lastCritical: LogRecord | null
  rate: number
  usedBytes: number
  limitBytes: number
  storageWarning: string | null
  capturing: number
  now: number
}
export interface Page<T> {
  items: T[]
  total: number
}
export interface LogFilter {
  sessionId: number
  incidentId?: number
  before?: number
  after?: number
  through?: number
  minSeq?: number
  maxSeq?: number
  level?: Level
  process?: string
  gta?: boolean
  q?: string
  regex?: boolean
  limit?: number
  forward?: boolean
}
export interface LogPage {
  rows: LogRecord[]
  more: boolean
}
export interface Comparison {
  session: Session
  signatures: { name: string; count: number }[]
}
export const PRE_MS = 120_000
export const POST_MS = 60_000
export const isError = (level: Level) =>
  level === 'ERROR' || level === 'CRITICAL' || level === 'POSSIBLE CRASH'
