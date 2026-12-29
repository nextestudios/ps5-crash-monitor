import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDownToLine,
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  Copy,
  Eraser,
  Flag,
  Maximize,
  Minimize,
  Pause,
  Play,
  Regex,
  Search,
  SquareTerminal,
  WrapText,
  X,
} from 'lucide-react'
import type { Level, LogFilter, LogRecord } from '../../shared/model'
import { useDebounced, useMonitor, useQuery } from '@/lib/data'
import { useLogPage } from '@/lib/terminal'
import { cn, levelClass, number, time } from '@/lib/utils'
import { Choose, Empty, ExportMenu, IconButton, LevelFilter, Loading, Severity } from './common'
import { Button } from './ui/button'

interface ViewerProps {
  sessionId: number
  total: number
  label: string
  live: boolean
  incidentId?: number
  triggerId?: number | null
  refresh?: number
}
type Cursor = Pick<LogFilter, 'before' | 'after' | 'forward'>
export function LogViewer({
  sessionId,
  total,
  label,
  live,
  incidentId,
  triggerId,
  refresh = 0,
}: ViewerProps) {
  const { toast, markArchive } = useMonitor()
  const [query, type] = useState('')
  const [regex, toggleRegex] = useState(false)
  const [level, filterLevel] = useState<Level>()
  const [process, filterProcess] = useState<string>()
  const [gta, toggleGta] = useState(false)
  const [wrap, toggleWrap] = useState(
    () =>
      localStorage.getItem('wrap') === 'on' ||
      (localStorage.getItem('wrap') === null && matchMedia('(max-width: 780px)').matches),
  )
  useEffect(() => {
    const device = matchMedia('(max-width: 780px)')
    const adapt = () => {
      if (localStorage.getItem('wrap') === null) toggleWrap(device.matches)
    }
    device.addEventListener('change', adapt)
    return () => device.removeEventListener('change', adapt)
  }, [])
  const [follow, toggleFollow] = useState(true)
  const [maxSeq, freeze] = useState<number>()
  const [minSeq, clear] = useState<number>()
  const [font, resize] = useState(() =>
    Math.max(10, Math.min(24, Number(localStorage.getItem('font')) || 13)),
  )
  const [full, fullscreen] = useState(false)
  const [selection, select] = useState(new Map<number, LogRecord>())
  const [cursor, move] = useState<Cursor>({})
  const anchor = useRef<number>(undefined)
  const paused = maxSeq !== undefined
  const parent = useRef<HTMLDivElement>(null)
  const q = useDebounced(query)
  const tail = !cursor.before && !cursor.after
  const receiving = live && !paused && tail && !incidentId
  const base: LogFilter = { sessionId, incidentId, q, level, regex, gta, process, maxSeq, minSeq }
  const { value: processes } = useQuery<string[]>(
    sessionId ? 'processes?sessionId=' + sessionId : null,
    0,
    live ? 5000 : 0,
  )
  const { page, busy, error } = useLogPage({ ...base, ...cursor }, receiving, total, refresh)
  const { rows, more } = page
  const first = rows[0],
    last = rows.at(-1)
  const height = font + 16
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => height,
    getItemKey: (index) => rows[index].id,
    overscan: 10,
  })
  const options = useMemo(
    () => [...new Set([...(process ? [process] : []), ...(processes ?? [])])],
    [process, processes],
  )
  useLayoutEffect(() => {
    v.measure()
  }, [wrap, font, full, v])
  useLayoutEffect(() => {
    if (follow && tail && rows.length) {
      const frame = requestAnimationFrame(() => v.scrollToIndex(rows.length - 1, { align: 'end' }))
      return () => cancelAnimationFrame(frame)
    }
  }, [rows, follow, tail, wrap, font, full, v])
  useEffect(() => {
    if (!full) return
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fullscreen(false)
    }
    window.addEventListener('keydown', escape)
    document.body.classList.add('no-scroll')
    return () => {
      window.removeEventListener('keydown', escape)
      document.body.classList.remove('no-scroll')
    }
  }, [full])
  function reset() {
    move({})
    select(new Map())
    anchor.current = undefined
  }
  function goPage(c: Cursor) {
    move(c)
    if (parent.current) parent.current.scrollTop = 0
  }
  function changeFont(n: number) {
    resize(n)
    localStorage.setItem('font', String(n))
  }
  function choose(r: LogRecord, range: boolean) {
    const next = new Map(selection)
    const prev = anchor.current
    if (range && prev !== undefined) {
      for (const item of rows)
        if (item.id >= Math.min(prev, r.id) && item.id <= Math.max(prev, r.id)) next.set(item.id, item)
    } else if (next.has(r.id)) next.delete(r.id)
    else next.set(r.id, r)
    anchor.current = r.id
    select(next)
  }
  async function copy(values: LogRecord[]) {
    try {
      await navigator.clipboard.writeText(
        values
          .sort((a, b) => a.id - b.id)
          .map((r) => r.text)
          .join('\n'),
      )
      toast(values.length === 1 ? 'Registro copiado.' : number(values.length) + ' registros copiados.')
    } catch {
      toast('Permita acesso à área de transferência no navegador.', 'error')
    }
  }
  function pause() {
    if (paused) {
      freeze(undefined)
      move({})
      toggleFollow(true)
    } else freeze(Math.max(total, last?.seq ?? 0))
  }
  function clean() {
    clear(Math.max(total, last?.seq ?? 0) + 1)
    reset()
    toast('Visualização limpa. O histórico foi preservado.')
  }
  const filtered = !!(level || process || q || gta)
  return (
    <section className={cn('panel terminal', full && 'full', incidentId && 'embedded')}>
      <div className="terminal-heading">
        <div>
          <SquareTerminal />
          <h2 title={label}>{label}</h2>
          {live && (
            <span className={cn('tiny-state', paused ? 'amber' : 'green')}>
              <i className="dot" />
              {paused ? 'Pausado' : 'Ao vivo'}
            </span>
          )}
        </div>
        <div>
          {live && (
            <Button variant="outline" size="sm" onClick={pause}>
              {paused ? (
                <>
                  <Play />
                  Retomar
                </>
              ) : (
                <>
                  <Pause />
                  Pausar
                </>
              )}
            </Button>
          )}
          <ExportMenu filter={base} disabled={!sessionId || !!error} />
          <IconButton label={full ? 'Sair da tela cheia' : 'Tela cheia'} onClick={() => fullscreen(!full)}>
            {full ? <Minimize /> : <Maximize />}
          </IconButton>
        </div>
      </div>
      <div className="search-bar">
        <div className="search">
          <Search />
          <input
            aria-label="Pesquisar registros"
            value={query}
            maxLength={256}
            onChange={(e) => {
              type(e.target.value)
              reset()
            }}
            placeholder={regex ? 'Expressão regular (RE2)' : 'Pesquisar nos registros…'}
          />
          {query && (
            <IconButton
              label="Limpar pesquisa"
              onClick={() => {
                type('')
                reset()
              }}
            >
              <X />
            </IconButton>
          )}
          <IconButton
            label="Expressão regular"
            aria-pressed={regex}
            onClick={() => {
              toggleRegex(!regex)
              reset()
            }}
          >
            <Regex />
          </IconButton>
        </div>
        <LevelFilter
          value={level}
          onChange={(v) => {
            filterLevel(v)
            reset()
          }}
        />
        <Choose
          label="Processo"
          value={process ?? '@all'}
          options={[['@all', 'Todos os processos'], ...options]}
          onChange={(p) => {
            filterProcess(p === '@all' ? undefined : p)
            reset()
          }}
        />
        <Button
          variant="outline"
          aria-pressed={gta}
          onClick={() => {
            toggleGta(!gta)
            reset()
          }}
          title="Menções explícitas ou identificadores configurados na regra GTA VI"
        >
          Só GTA VI
        </Button>
      </div>
      <div className="terminal-tools">
        <div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              toggleFollow(!follow)
              if (!follow) move({})
            }}
            aria-pressed={follow}
            title="Rolagem automática"
          >
            <ArrowDownToLine />
            <span>Rolagem automática</span>
          </Button>
          <IconButton
            label="Quebra de linha"
            onClick={() => {
              toggleWrap(!wrap)
              localStorage.setItem('wrap', wrap ? 'off' : 'on')
            }}
            aria-pressed={wrap}
          >
            <WrapText />
          </IconButton>
          <i className="v-sep" />
          <IconButton label="Diminuir fonte" onClick={() => changeFont(font - 1)} disabled={font <= 10}>
            A−
          </IconButton>
          <span className="text-xs tabular-nums">{font}px</span>
          <IconButton label="Aumentar fonte" onClick={() => changeFont(font + 1)} disabled={font >= 24}>
            A+
          </IconButton>
        </div>
        <div>
          {selection.size > 0 && (
            <>
              <Button variant="ghost" size="sm" onClick={() => copy([...selection.values()])}>
                <Copy />
                Copiar ({selection.size})
              </Button>
              <IconButton label="Desmarcar registros" onClick={() => select(new Map())}>
                <X />
              </IconButton>
            </>
          )}
          {!incidentId && !live && sessionId > 0 && selection.size === 1 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => markArchive(sessionId, [...selection.values()][0].seq)}
            >
              <Flag />
              Marcar nesta linha
            </Button>
          )}
          {minSeq && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                clear(undefined)
                reset()
              }}
            >
              Restaurar histórico
            </Button>
          )}
          {!incidentId && (
            <IconButton label="Limpar visualização" onClick={clean}>
              <Eraser />
            </IconButton>
          )}
        </div>
      </div>
      {paused && (
        <div className="paused">
          Visualização pausada. A coleta continua. {number(Math.max(0, total - maxSeq))} novos registros.
        </div>
      )}
      <div
        className={cn('log-scroll', wrap && 'wrap-lines')}
        ref={parent}
        tabIndex={0}
        role="region"
        aria-label="Linhas do terminal"
        onWheel={(e) => {
          if (e.deltaY < 0 && follow) toggleFollow(false)
        }}
        onTouchMove={() => toggleFollow(false)}
        onKeyDown={(e) => {
          if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) toggleFollow(false)
        }}
      >
        {error ? (
          <Loading error={error} />
        ) : rows.length === 0 ? (
          busy ? (
            <Loading />
          ) : (
            <Empty
              icon={SquareTerminal}
              title={
                filtered
                  ? 'Nenhum registro corresponde aos filtros'
                  : minSeq
                    ? 'Visualização limpa'
                    : 'Sem registros para exibir'
              }
              hint={
                filtered
                  ? 'Ajuste a pesquisa ou os filtros.'
                  : minSeq
                    ? 'Os registros anteriores continuam no histórico.'
                    : live
                      ? 'Aguardando novas linhas do klogsrv.'
                      : 'Conecte o PS5 ou importe um arquivo no histórico de sessões.'
              }
            />
          )
        ) : (
          <div className="log-space" style={{ height: v.getTotalSize(), fontSize: font }}>
            {v.getVirtualItems().map((item) => {
              const r = rows[item.index]
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={wrap ? v.measureElement : undefined}
                  className={cn(
                    'log-row',
                    levelClass(r.level),
                    selection.has(r.id) && 'selected',
                    r.id === triggerId && 'trigger',
                  )}
                  style={{ minHeight: height, transform: 'translateY(' + item.start + 'px)' }}
                >
                  <button
                    className="line-n"
                    aria-label={'Selecionar linha ' + r.seq}
                    aria-pressed={selection.has(r.id)}
                    onClick={(e) => choose(r, e.shiftKey)}
                  >
                    {r.seq}
                  </button>
                  <time>{time(r.ts, true)}</time>
                  <Severity level={r.level} />
                  <code dir="auto">
                    {r.partial && (
                      <span className="partial" title="Fragmento de linha">
                        [parcial]{' '}
                      </span>
                    )}
                    {r.text}
                  </code>
                  <IconButton label={'Copiar linha ' + r.seq} size="icon-xs" onClick={() => copy([r])}>
                    <Copy />
                  </IconButton>
                </div>
              )
            })}
          </div>
        )}
      </div>
      <div className="terminal-footer">
        <span>
          {busy
            ? 'Lendo histórico…'
            : first && last
              ? rows.length === 1
                ? 'Linha ' + number(first.seq)
                : 'Linhas ' +
                  number(first.seq) +
                  '–' +
                  number(last.seq) +
                  ' · ' +
                  number(rows.length) +
                  ' exibidas'
              : 'Nenhuma linha'}
        </span>
        <div>
          <IconButton
            label="Registros anteriores"
            disabled={!first || (!cursor.forward && !more)}
            onClick={() => goPage({ before: first.id })}
          >
            <ChevronUp />
          </IconButton>
          <IconButton
            label="Registros seguintes"
            disabled={!last || tail || (cursor.forward && !more)}
            onClick={() => goPage({ after: last!.id, forward: true })}
          >
            <ChevronDown />
          </IconButton>
          <IconButton
            label="Ir ao fim"
            onClick={() => {
              move({})
              toggleFollow(true)
              if (rows.length) v.scrollToIndex(rows.length - 1, { align: 'end' })
            }}
          >
            <ChevronsDown />
          </IconButton>
        </div>
      </div>
    </section>
  )
}
