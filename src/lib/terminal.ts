import { useEffect, useRef, useState } from 'react'
import { RE2JS } from 're2js'
import type { LogFilter, LogPage, LogRecord } from '../../shared/model'
import { api, socket } from './data'
import { message, params } from './utils'

const cap = 1500
function matches(f: LogFilter) {
  const re = f.q && f.regex ? RE2JS.compile(f.q, RE2JS.CASE_INSENSITIVE) : null
  const query = f.q?.toLowerCase()
  return (r: LogRecord) =>
    (!f.level || r.level === f.level) &&
    (!f.gta || r.gta) &&
    (!f.process || r.process === f.process) &&
    (!f.minSeq || r.seq >= f.minSeq) &&
    (re ? re.test(r.text) : !query || r.text.toLowerCase().includes(query))
}

// A single bounded live page. SQLite remains authoritative across reconnects,
// page changes and slow WebSocket consumers.
export function useLogPage(filter: LogFilter, live: boolean, total: number, refresh = 0) {
  const [page, set] = useState<LogPage>({ rows: [], more: false })
  const [busy, loading] = useState(false)
  const [error, fail] = useState('')
  const currentTotal = useRef(total)
  const check = useRef<() => void>(undefined)
  const key = params({ ...filter, limit: cap })
  currentTotal.current = total
  useEffect(() => {
    const ctrl = new AbortController()
    let seen = 0
    let fetching = false
    let again = false
    let accept: ReturnType<typeof matches>
    set({ rows: [], more: false })
    fail('')
    if (!filter.sessionId) {
      loading(false)
      return
    }
    try {
      accept = matches(filter)
    } catch {
      loading(false)
      fail('Expressão regular inválida. Use a sintaxe RE2.')
      return
    }
    async function restore() {
      if (ctrl.signal.aborted) return
      if (fetching) {
        again = true
        return
      }
      fetching = true
      loading(true)
      const initial = currentTotal.current
      try {
        const data = await api<LogPage>('logs?' + key, undefined, 'GET', ctrl.signal)
        if (ctrl.signal.aborted) return
        seen = Math.max(initial, data.rows.at(-1)?.seq ?? 0)
        set(data)
        fail('')
      } catch (e) {
        if (!ctrl.signal.aborted) fail(message(e))
      } finally {
        fetching = false
        if (!ctrl.signal.aborted) {
          loading(false)
          if (again) {
            again = false
            void restore()
          }
        }
      }
    }
    function receive(rows: LogRecord[]) {
      const batch = rows.filter((r) => r.sessionId === filter.sessionId && r.seq > seen)
      if (!batch.length) return
      if (fetching || batch[0].seq > seen + 1) {
        void restore()
        return
      }
      seen = batch.at(-1)!.seq
      const incoming = batch.filter(accept)
      if (!incoming.length) return
      set((prev) => {
        const all = prev.rows.concat(incoming)
        let length = 0,
          start = all.length
        while (start > 0 && all.length - start < cap && length < 2 * 1024 * 1024)
          length += all[--start].text.length
        return { rows: all.slice(start), more: prev.more || start > 0 }
      })
    }
    void restore()
    if (live) {
      socket.on('logs', receive)
      socket.on('connect', restore)
      check.current = () => {
        if (!fetching && currentTotal.current > seen) void restore()
      }
    }
    return () => {
      ctrl.abort()
      socket.off('logs', receive)
      socket.off('connect', restore)
      check.current = undefined
    }
  }, [key, live, refresh])
  useEffect(() => {
    if (!live) return
    const timer = setTimeout(() => check.current?.(), 250)
    return () => clearTimeout(timer)
  }, [live, total])
  return { page, busy, error }
}
