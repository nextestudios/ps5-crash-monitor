import { useState } from 'react'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Clock3,
  Cpu,
  Gauge,
  Layers3,
  Network,
  Plug,
  Radio,
  ScanLine,
  ShieldCheck,
  SquareTerminal,
  TriangleAlert,
  Unplug,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  phases,
  metricLabels,
  type Bucket,
  type LogPage,
  type Sample,
  type Metric,
  type Snapshot,
  type Page,
  type Incident,
} from '../../shared/model'
import { api, useMonitor, useQuery } from '@/lib/data'
import { cn, duration, number, levelClass, time, moment, idLabel, message } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Choose, Empty, Loading, Severity } from '@/components/common'

export function Probe({ ip, port }: { ip: string; port: number }) {
  const { toast, online } = useMonitor()
  const [busy, setBusy] = useState(false)
  const test = async () => {
    setBusy(true)
    try {
      const r = await api<{ ok: boolean; message: string; ms?: number }>('probe', { ip, port })
      toast(r.message + (r.ms === undefined ? '' : ' (' + r.ms + ' ms)'), r.ok ? 'good' : 'error')
    } catch (e) {
      toast(message(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button type="button" size="sm" variant="outline" disabled={busy || !online || !ip} onClick={test}>
      <Radio className={busy ? 'animate-pulse' : ''} />
      {busy ? 'Testando…' : 'Testar conexão'}
    </Button>
  )
}

function ConsoleCard() {
  const { status: s, online, toast } = useMonitor()
  const { link } = s
  const connected = !!link.since
  const trying = link.phase === 'connecting' || link.phase === 'retrying' || !!link.retryAt
  const [busy, setBusy] = useState(false)
  async function act(action: string) {
    setBusy(true)
    try {
      await api(action, {})
    } catch (e) {
      toast(message(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  const remaining = link.retryAt ? Math.ceil((link.retryAt - s.now) / 1000) : 0
  const variant = connected ? 'green' : trying ? 'amber' : link.error ? 'red' : 'gray'
  return (
    <section className="console-card">
      <div className="device-art" aria-hidden="true">
        <svg viewBox="0 0 800 200" preserveAspectRatio="none">
          {Array.from({ length: 29 }, (_, i) => (
            <path
              key={i}
              fill="none"
              stroke="currentColor"
              strokeWidth=".75"
              d={
                'M 0 ' +
                (195 + i * 1.35) +
                ' C 320 ' +
                (200 - i * 5.8) +
                ', 440 ' +
                (-80 + i * 9.5) +
                ', 865 ' +
                (42 - i * 6)
              }
            />
          ))}
        </svg>
        <img src="/console.png" alt="" fetchPriority="high" draggable={false} />
      </div>
      <div className="console-body">
        <div className="device-title">
          <h2>
            PlayStation 5 <span>Fat</span>
          </h2>
          <span className={cn('status-pill', variant)} title={link.error ?? phases[link.phase]}>
            <i className="dot" />
            {phases[link.phase]}
            {link.phase === 'retrying' && remaining > 0 && ' em ' + remaining + 's'}
          </span>
        </div>
        <div className="device-meta">
          <span title="Endereço do klogsrv">
            <Network />
            {s.ip ? s.ip + ':' + s.port : 'IP não configurado'}
          </span>
          <span title="Versão informada pelo usuário">
            <Cpu />
            Firmware {s.firmware === 'Não informado' ? 'não informado' : s.firmware}
          </span>
          <span title="Tempo de conexão">
            <Clock3 />
            {connected ? duration(s.now - link.since!) : '00:00:00'}
          </span>
        </div>
        <div className="device-actions">
          {!s.ip ? (
            <>
              <Button asChild size="sm">
                <a href="#/configuracoes">
                  <Plug />
                  Configurar PS5
                </a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href="#/sessoes/importar">Importar arquivo</a>
              </Button>
            </>
          ) : (
            <>
              <Button
                variant={connected || trying ? 'secondary' : 'default'}
                size="sm"
                onClick={() => act(connected || trying ? 'disconnect' : 'connect')}
                disabled={!online || busy}
              >
                {connected ? (
                  <>
                    <Unplug />
                    Desconectar
                  </>
                ) : trying ? (
                  <>
                    <CircleStop />
                    Cancelar
                  </>
                ) : (
                  <>
                    <Plug />
                    Conectar
                  </>
                )}
              </Button>
              {link.retryAt && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => act('connect')}
                  disabled={!online || busy}
                >
                  <Plug />
                  Conectar
                </Button>
              )}
              <Probe ip={s.ip} port={s.port} />
            </>
          )}
        </div>
        {link.error && (
          <p className="connection-error">
            <CircleAlert />
            {link.error}
            {link.phase === 'error' && remaining > 0 ? ' Nova tentativa em ' + remaining + 's.' : ''}
          </p>
        )}
      </div>
    </section>
  )
}

interface Series {
  step: number
  start: number
  end: number
  buckets: Bucket[]
}
const metricCards: [string, LucideIcon, string, keyof Bucket | 'rate'][] = [
  ['Total de registros', Layers3, 'blue', 'total'],
  ['Erros', CircleAlert, 'red', 'errors'],
  ['Alertas', TriangleAlert, 'amber', 'warnings'],
  ['Possíveis crashes', Zap, 'purple', 'incidents'],
  ['Registros/s', Gauge, 'green', 'rate'],
]
const chartColors = { total: '#438aff', errors: '#fa606f', warnings: '#f6b744', incidents: '#ae83ff' }
const chartLabels = {
  total: 'Registros',
  errors: 'Erros',
  warnings: 'Alertas',
  incidents: 'Possíveis crashes',
}
type Key = keyof typeof chartColors

function Stats({ s, data }: { s: Snapshot; data: Bucket[] }) {
  return (
    <div className="stats">
      {metricCards.map(([name, Icon, color, key]) => {
        const value = key === 'rate' ? s.rate : (s.session?.[key as Key] ?? 0)
        const metric = key === 'rate' ? 'total' : key
        const points = data
          .filter((v) => v.total !== undefined)
          .slice(-30)
          .map((v) => v[metric])
        const max = Math.max(0, ...points)
        return (
          <section
            key={name}
            className={cn('panel stat', color)}
            title={
              key === 'errors'
                ? 'Inclui ERROR, CRITICAL e POSSIBLE CRASH'
                : key === 'incidents'
                  ? 'Incidentes agrupados da sessão'
                  : name
            }
          >
            <div>
              <Icon />
              <span>{name}</span>
            </div>
            <div className="stat-value">
              <strong>{number(value)}</strong>
              {max > 0 && points.length > 1 && (
                <svg aria-hidden="true" viewBox="0 0 82 26" preserveAspectRatio="none">
                  <polyline
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    vectorEffect="non-scaling-stroke"
                    points={points
                      .map((p, j) => (j * 82) / (points.length - 1) + ',' + (24 - (21 * p) / max))
                      .join(' ')}
                  />
                </svg>
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function EventsChart({
  minutes,
  onChange,
  points,
  error,
  hasData,
}: {
  minutes: string
  onChange: (m: string) => void
  points: Bucket[]
  error?: string
  hasData: boolean
}) {
  const [hidden, hide] = useState<Key[]>([])
  return (
    <section className="panel event-chart">
      <div className="panel-heading">
        <h2>
          <Activity />
          Eventos ao longo do tempo
        </h2>
        <Choose
          label="Período do gráfico"
          value={minutes}
          onChange={onChange}
          className="period"
          options={[
            ['1', 'Último minuto'],
            ['5', 'Últimos 5 min'],
            ['15', 'Últimos 15 min'],
            ['60', 'Última hora'],
          ]}
        />
      </div>
      <div className="chart-legend">
        {(Object.keys(chartLabels) as Key[]).map((k) => (
          <button
            key={k}
            aria-pressed={!hidden.includes(k)}
            onClick={() =>
              hide((h) => (h.includes(k) ? h.filter((x) => x !== k) : h.length < 3 ? [...h, k] : h))
            }
          >
            <i style={{ backgroundColor: chartColors[k] }} />
            {chartLabels[k]}
          </button>
        ))}
      </div>
      <div className="chart-body">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart data={points} margin={{ right: 12, top: 9, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="event-area" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#2681ff" stopOpacity=".38" />
                <stop offset="100%" stopColor="#2681ff" stopOpacity=".015" />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#253044" strokeDasharray="3 4" vertical={false} />
            <XAxis
              dataKey="ts"
              tickFormatter={(n) => (Number(minutes) <= 5 ? time(n) : time(n).slice(0, 5))}
              tickLine={false}
              tickMargin={10}
              axisLine={false}
              minTickGap={38}
              tick={{ fill: '#8794ac', fontSize: 11 }}
              height={27}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fill: '#8794ac', fontSize: 11 }}
              width={36}
              tickMargin={8}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              domain={[0, (m: number) => Math.max(m, 4)]}
            />
            {hasData && (
              <Tooltip
                labelFormatter={(v) => time(Number(v))}
                contentStyle={{
                  background: '#121b29',
                  borderColor: '#2a3950',
                  borderRadius: 9,
                  fontSize: 12,
                }}
                cursor={{ stroke: '#536b90' }}
              />
            )}
            {(Object.keys(chartColors) as Key[]).map((k) => (
              <Area
                key={k}
                type="linear"
                dataKey={k}
                name={chartLabels[k]}
                hide={hidden.includes(k)}
                isAnimationActive={false}
                dot={
                  points.filter((p) => p.total > 0).length <= 3
                    ? { r: 2.8, strokeWidth: 1, fill: chartColors[k] }
                    : false
                }
                fill={k === 'total' ? 'url(#event-area)' : 'transparent'}
                stroke={chartColors[k]}
                strokeWidth={k === 'total' ? 2 : 1.7}
                activeDot={{ r: 3 }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
        {!hasData && <div className="chart-no-data">{error ?? 'Aguardando registros'}</div>}
      </div>
    </section>
  )
}

function CriticalCard() {
  const { status, revision } = useMonitor()
  const row = status.lastCritical
  const sid = status.session?.id
  const recent = useQuery<Page<Incident>>(
    sid && status.session?.incidents ? 'incidents?size=1&sessionId=' + sid : null,
    revision,
  )
  const incident = recent.value?.items[0]
  const manual = incident && (!row || incident.ts > row.ts)
  const hasIncident = incident && (manual || (row && row.ts >= incident.ts && row.ts <= incident.until))
  return (
    <section className="panel critical">
      <div className="panel-heading">
        <h2>
          <ScanLine />
          Último evento crítico
        </h2>
      </div>
      {!row && !incident ? (
        <Empty
          icon={ShieldCheck}
          title="Nenhum evento crítico"
          hint={
            status.session
              ? 'Nenhuma ocorrência crítica nesta sessão.'
              : 'Os eventos críticos aparecerão aqui.'
          }
          className="all-clear"
        />
      ) : (
        <div className="critical-content">
          <div className="flex flex-wrap items-center gap-2">
            <Severity level={manual ? 'POSSIBLE CRASH' : row!.level} />
            <time>{moment(manual ? incident.ts : row!.ts)}</time>
          </div>
          <h3>
            {manual
              ? 'Marcação manual'
              : hasIncident
                ? incident.signal || incident.code || row?.process || 'Possível crash'
                : row?.process || 'Evento crítico'}
          </h3>
          <p>{manual ? 'Incidente registrado pelo usuário.' : row?.text}</p>
          <a className="text-link" href={hasIncident ? '#/incidentes/' + incident.id : '#/logs'}>
            {hasIncident ? 'Ver incidente ' + idLabel(incident.id) : 'Abrir logs'} <ArrowRight />
          </a>
        </div>
      )}
    </section>
  )
}

function RecentLogs() {
  const { status: s, revision } = useMonitor()
  const { value, error } = useQuery<LogPage>(
    s.session ? 'logs?limit=5&sessionId=' + s.session.id : null,
    revision * 2 + Number(!!s.session?.total),
    s.session?.end == null ? 1500 : 0,
  )
  return (
    <section className="panel recent">
      <div className="panel-heading">
        <h2>
          <SquareTerminal />
          Registros recentes
        </h2>
        <a className="text-link" href="#/logs">
          Ver todos <ArrowRight />
        </a>
      </div>
      {error ? (
        <Loading error={error} />
      ) : !value?.rows.length ? (
        <Empty
          icon={SquareTerminal}
          title="Nenhum registro recebido"
          hint="As últimas cinco linhas do klogsrv aparecerão aqui."
        />
      ) : (
        <div className="recent-table">
          {value.rows
            .slice()
            .reverse()
            .map((row) => (
              <a className="recent-line" key={row.id} href="#/logs">
                <time>{time(row.ts, true)}</time>
                <Severity level={row.level} />
                <code title={row.text} className={levelClass(row.level)}>
                  {row.text}
                </code>
              </a>
            ))}
        </div>
      )}
    </section>
  )
}

export function Hardware({ sessionId, active }: { sessionId?: number; active: boolean }) {
  const [open, setOpen] = useState(false)
  const { value, error } = useQuery<Sample[]>(
    open && sessionId ? 'telemetry?sessionId=' + sessionId : null,
    0,
    active ? 4000 : 0,
  )
  return (
    <section className="panel hardware">
      <button type="button" className="panel-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h2>
          <Cpu />
          Telemetria de hardware
        </h2>
        <div>
          {!open && <span>Ver métricas</span>}
          <ChevronDown size={17} />
        </div>
      </button>
      {open &&
        (error ? (
          <Loading error={error} />
        ) : (
          <div className="metric-list">
            {(Object.keys(metricLabels) as Metric[]).map((k) => {
              const rows = value?.filter((r) => r.metric === k) ?? []
              const last = rows.at(-1)
              const data = rows.filter((r) => r.unit === last?.unit)
              return (
                <div key={k}>
                  <h3>{metricLabels[k]}</h3>
                  {last ? (
                    <>
                      <strong>
                        {last.unit === 'evento'
                          ? 'Último às ' + time(last.ts)
                          : number(last.value) + ' ' + last.unit}
                      </strong>
                      <small>
                        Linha {number(last.seq)} · {moment(last.ts)}
                      </small>
                      {data.length > 1 && last.unit !== 'evento' && (
                        <div className="telemetry-chart">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={data}>
                              <Line
                                dataKey="value"
                                type="linear"
                                stroke="#4589ff"
                                dot={false}
                                isAnimationActive={false}
                              />
                              <Tooltip
                                labelFormatter={(_, p) => time(p[0]?.payload?.ts)}
                                contentStyle={{ background: '#121b27', fontSize: 11 }}
                                formatter={(val) => [String(val) + ' ' + last.unit, metricLabels[k]]}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </>
                  ) : (
                    <p>Telemetria indisponível</p>
                  )}
                </div>
              )
            })}
          </div>
        ))}
    </section>
  )
}

export function Overview() {
  const { status: s, revision } = useMonitor()
  const [minutes, set] = useState('5')
  const sid = s.session?.id
  const { value, error } = useQuery<Series>(
    sid ? 'series?sessionId=' + sid + '&minutes=' + minutes : null,
    revision * 2 + Number(!!s.session?.total),
    s.session?.end == null ? 1000 : 0,
  )
  const step = value?.step ?? Number(minutes) * 1000
  const base = value?.start ?? Math.floor(s.now / step) * step - 59 * step
  const map = new Map(value?.buckets.map((b) => [b.ts, b]))
  const points = Array.from({ length: 60 }, (_, j) => {
    const ts = base + j * step
    const empty = s.session && ts + step > s.session.start && value ? 0 : undefined
    return map.get(ts) ?? ({ ts, total: empty, errors: empty, warnings: empty, incidents: empty } as Bucket)
  })
  return (
    <div className="page overview">
      <ConsoleCard />
      {s.session?.end != null && (
        <div className="last-session">
          <span>
            Dados da última sessão {idLabel(s.session.id)} · Encerrada em {moment(s.session.end)}
          </span>
          <a href={'#/sessoes/' + s.session.id} className="text-link">
            Ver sessão <ArrowRight />
          </a>
        </div>
      )}
      <Stats s={s} data={points} />
      <div className="overview-split">
        <EventsChart
          points={points}
          minutes={minutes}
          onChange={set}
          hasData={!!value?.buckets.length}
          error={error}
        />
        <CriticalCard />
      </div>
      <RecentLogs />
      <Hardware sessionId={sid} active={!!s.session && !s.session.end} />
    </div>
  )
}
