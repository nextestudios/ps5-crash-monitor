import { createContext, useContext, useEffect, useState } from 'react'
import { io } from 'socket.io-client'
import type { Snapshot } from '../../shared/model'
import { message } from './utils'

export const socket = io({ transports: ['websocket'], autoConnect: false, reconnectionDelayMax: 5000 })
export async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch('/api/' + path, {
    method,
    signal,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-PS5-Monitor': 'local' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let text = 'Não foi possível acessar o monitor local.'
    try {
      text = (await res.json()).error ?? text
    } catch {
      /* backend unavailable */
    }
    throw new Error(text)
  }
  return (await res.json()) as T
}
export type Toast = (text: string, kind?: 'good' | 'error' | 'event', href?: string) => void
export const Monitor = createContext<{
  status: Snapshot
  online: boolean
  revision: number
  toast: Toast
  notifyEnabled: boolean
  notifications: () => void
  markArchive: (sessionId: number, seq?: number) => void
} | null>(null)
export function useMonitor() {
  return useContext(Monitor)!
}
export function useQuery<T>(path: string | null, revision = 0, interval = 0) {
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>({ key: '' })
  useEffect(() => {
    if (!path) return
    const ctrl = new AbortController()
    let timer: number
    async function load() {
      try {
        const value = await api<T>(path!, undefined, 'GET', ctrl.signal)
        if (!ctrl.signal.aborted) setResult({ key: path!, value })
      } catch (e) {
        if (!ctrl.signal.aborted) setResult({ key: path!, error: message(e) })
      }
      if (interval && !ctrl.signal.aborted) timer = window.setTimeout(load, interval)
    }
    void load()
    return () => {
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [path, revision, interval])
  return result.key === path ? result : { key: path ?? '', value: undefined, error: undefined }
}
export function useDebounced<T>(value: T, ms = 240) {
  const [state, set] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => set(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return state
}
export function useHash() {
  const [hash, setHash] = useState(() => location.hash)
  useEffect(() => {
    function change() {
      setHash(location.hash)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const [route, id] = hash.replace(/^#\/?/, '').split('/')
  return { route, id: Number(id) || undefined }
}
