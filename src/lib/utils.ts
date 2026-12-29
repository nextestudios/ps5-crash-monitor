import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import type { LogFilter, Level } from '../../shared/model'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
export const number = (n: number) => n.toLocaleString('pt-BR')
export const date = (ts: number) => new Date(ts).toLocaleDateString('pt-BR')
export const time = (ts: number, ms = false) => {
  if (!ts) return ms ? '--:--:--.---' : '--:--:--'
  const d = new Date(ts)
  return (
    d.toLocaleTimeString('pt-BR', { hour12: false }) +
    (ms ? '.' + String(d.getMilliseconds()).padStart(3, '0') : '')
  )
}
export const moment = (ts: number) => (ts ? date(ts) + ' · ' + time(ts) : 'Horário indisponível')
export function duration(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function bytes(value: number) {
  const unit = value >= 2 ** 30 ? 3 : value >= 2 ** 20 ? 2 : value >= 1024 ? 1 : 0
  return (
    (value / 1024 ** unit).toLocaleString('pt-BR', { maximumFractionDigits: unit === 3 ? 2 : 1 }) +
    ' ' +
    ['B', 'KB', 'MB', 'GB'][unit]
  )
}
export const idLabel = (id: number) => '#' + String(id).padStart(4, '0')
export const params = (filter: LogFilter | Record<string, unknown>) => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(filter))
    if (v !== undefined && v !== null && v !== '' && v !== false) q.set(k, String(v))
  return q.toString()
}
export const levelClass = (level: Level) => 'sev-' + level.toLowerCase().split(' ')[0]
export const go = (path: string) => {
  window.location.hash = '/' + path
}
export const incidentMode = { auto: 'Automático', manual: 'Manual', both: 'Manual e automático' }
export const incidentState = {
  collecting: 'Em coleta',
  complete: 'Concluído',
  interrupted: 'Coleta interrompida',
}
export const message = (e: unknown) => (e instanceof Error ? e.message : 'Ocorreu um erro inesperado.')
