import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clock3,
  Download,
  DownloadCloud,
  FileText,
  Flag,
  Lightbulb,
  ListTree,
  LockKeyhole,
  LockKeyholeOpen,
  Save,
  ScanLine,
  Shield,
  TriangleAlert,
} from 'lucide-react'
import type { Incident, Page, Report } from '../../shared/model'
import { api, useMonitor, useQuery } from '@/lib/data'
import {
  cn,
  bytes,
  duration,
  idLabel,
  incidentMode,
  incidentState,
  message,
  moment,
  number,
  time,
} from '@/lib/utils'
import { Empty, Loading, Pager, Severity } from '@/components/common'
import { Button } from '@/components/ui/button'
import { LogViewer } from '@/components/LogViewer'

const name = (i: Incident) =>
  i.signal || i.code || i.process || (i.mode === 'manual' ? 'Marcação manual' : 'Possível crash')
export function IncidentList({ sessionId }: { sessionId?: number }) {
  const { revision, status } = useMonitor()
  const [page, set] = useState(1)
  const size = 12
  const { value, error } = useQuery<Page<Incident>>(
    'incidents?page=' + page + '&size=' + size + (sessionId ? '&sessionId=' + sessionId : ''),
    revision,
    status.capturing ? 2500 : 0,
  )
  if (!value) return <Loading error={error} />
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <TriangleAlert />
          {sessionId ? 'Incidentes da sessão' : 'Incidentes registrados'}
          <span className="count">{number(value.total)}</span>
        </h2>
      </div>
      {!value.items.length ? (
        <Empty
          icon={Shield}
          title="Nenhum incidente registrado"
          hint="Sinais de possível crash e marcações manuais aparecerão aqui."
        />
      ) : (
        <div className="list-table">
          {value.items.map((i) => (
            <a className="incident-item" key={i.id} href={'#/incidentes/' + i.id}>
              <div className="item-main">
                <span className="tile purple">{i.mode === 'manual' ? <Flag /> : <Activity />}</span>
                <div>
                  <strong>
                    {idLabel(i.id)} · {name(i)}
                  </strong>
                  <small>{i.ts ? moment(i.ts) : 'Arquivo · linha ' + i.triggerSeq}</small>
                </div>
              </div>
              <div>
                <b>{i.process || 'Processo não identificado'}</b>
                <small>Sessão {idLabel(i.sessionId)}</small>
              </div>
              <div>
                <b>{incidentMode[i.mode]}</b>
                <small>
                  {number(i.matches)} {i.matches === 1 ? 'sinal' : 'sinais'}
                </small>
              </div>
              <div className="item-end">
                <span
                  className={cn(
                    'tag',
                    i.state === 'collecting' ? 'blue' : i.state === 'interrupted' ? 'amber' : 'gray',
                  )}
                >
                  {incidentState[i.state]}
                </span>
                {i.pinned === 1 && <LockKeyhole size={14} aria-label="Protegido" />}
                <ChevronRight size={17} />
              </div>
            </a>
          ))}
        </div>
      )}
      {value.total > size && <Pager page={page} total={value.total} size={size} onChange={set} />}
    </section>
  )
}

function IncidentNotes({ incident: i }: { incident: Incident }) {
  const { toast } = useMonitor()
  const [notes, write] = useState(i.notes)
  const [saved, commit] = useState(i.notes)
  const [busy, working] = useState(false)
  async function save() {
    working(true)
    try {
      await api('incidents/' + i.id, { notes }, 'PATCH')
      commit(notes)
      toast('Observações salvas.')
    } catch (e) {
      toast(message(e), 'error')
    } finally {
      working(false)
    }
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <FileText />
          Observações
        </h2>
      </div>
      <div className="notes-block">
        <textarea
          aria-label="Observações do incidente"
          rows={5}
          maxLength={8000}
          placeholder="O que acontecia no jogo? O console continuou respondendo?"
          value={notes}
          onChange={(e) => write(e.target.value)}
        />
        <div>
          <small>Uso local. O diagnóstico para IA omite este texto.</small>
          <Button size="sm" onClick={save} disabled={busy || notes === saved}>
            <Save />
            Salvar observações
          </Button>
        </div>
      </div>
    </section>
  )
}

function Timeline({ report: r }: { report: Report }) {
  const i = r.incident
  const ordered = r.session.timing === 'order'
  const mark = r.mark
  const entries = [
    ...r.evidence.map((row) => ({
      ts: row.ts,
      id: row.id,
      seq: row.seq,
      text: row.text,
      level: row.level,
      trigger: row.id === i.triggerId && i.triggerSeq !== null,
      manual: false,
    })),
    ...r.gaps.map((g) => ({
      ...g,
      id: 0,
      seq: 0,
      text:
        g.message +
        (g.until === g.ts
          ? ''
          : g.until === null
            ? ' · Sem retomada registrada'
            : g.until === r.session.end
              ? ' · Até o fim da sessão'
              : ' · Conexão retomada em ' + moment(g.until)),
      level: null,
      trigger: false,
      manual: false,
    })),
    ...(mark && (mark.source === 'live' || mark.seq !== i.triggerSeq)
      ? [
          {
            ts: mark.ts,
            id: 0,
            seq: mark.seq,
            text:
              mark.source === 'archive'
                ? 'Linha escolhida pelo usuário'
                : mark.seq
                  ? 'Marcação após a linha ' + number(mark.seq)
                  : 'Marcação antes do primeiro registro',
            level: null,
            trigger: i.triggerSeq === null,
            manual: true,
          },
        ]
      : !i.triggerId
        ? [
            {
              ts: i.ts,
              id: 0,
              seq: 0,
              text: 'Marcação manual do usuário',
              level: null,
              trigger: true,
              manual: true,
            },
          ]
        : []),
  ].sort((a, b) => a.ts - b.ts || a.seq - b.seq || Number(a.manual) - Number(b.manual) || a.id - b.id)
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <ListTree />
          Linha do tempo
        </h2>
        <span className="muted text-xs">Seleção de evidências</span>
      </div>
      <div className="timeline">
        {entries.map((row, k) => {
          const seconds = (row.ts - i.ts) / 1000
          const delta = ordered ? row.seq - (i.triggerSeq ?? 0) : seconds
          return (
            <div className={cn('event', row.trigger && 'highlighted')} key={k}>
              <div>
                <time>{ordered ? 'Linha ' + row.seq : time(row.ts, true)}</time>
                <small>
                  {row.trigger
                    ? 'Referência'
                    : (delta > 0 ? '+' : '') +
                      number(delta) +
                      (ordered ? (Math.abs(delta) === 1 ? ' linha' : ' linhas') : ' s')}
                </small>
              </div>
              <div>
                {row.level ? (
                  <Severity level={row.level} />
                ) : (
                  <span className="tag gray">{row.manual ? 'Manual' : 'Conexão'}</span>
                )}
                {row.seq > 0 && !ordered && row.level && (
                  <span className="muted text-xs">Linha {row.seq}</span>
                )}
                <code>{row.text}</code>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Transfers({ files }: { files: Report['ftp'] }) {
  const labels = {
    waiting: 'Aguardando',
    transferring: 'Copiando',
    saved: 'Salvo no PC',
    unverified: 'Sem confirmação',
    failed: 'Não capturado',
    interrupted: 'Interrompido',
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <DownloadCloud /> Captura FTP
        </h2>
      </div>
      {files.map((f) => {
        const url = '/api/incidents/' + f.incidentId + '/ftp/' + f.id + '/'
        const active = !f.finished
        return (
          <div className="transfer-row" key={f.id}>
            <div className="transfer-info" role="status">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={cn('tag', f.state === 'saved' ? 'green' : active ? 'blue' : 'amber')}>
                  {f.state === 'failed' && f.reportBytes ? 'Somente texto' : labels[f.state]}
                </span>
                <strong>{f.title}</strong>
                <time>{time(f.started, true)}</time>
              </div>
              <small>{f.message}</small>
            </div>
            {f.finished !== null && (
              <div className="flex gap-2 flex-wrap">
                {f.dumpBytes > 0 && (
                  <Button asChild size="sm" variant="outline">
                    <a href={url + 'dump'} download>
                      <Download /> Binário · {bytes(f.dumpBytes)}
                    </a>
                  </Button>
                )}
                {f.reportBytes > 0 && (
                  <Button asChild size="sm" variant="outline">
                    <a href={url + 'report'} download>
                      <FileText /> report.log · {bytes(f.reportBytes)}
                    </a>
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      })}
      <div className="context-bar">
        <Shield /> Os anexos ficam no PC e não são incluídos no diagnóstico para IA.
      </div>
    </section>
  )
}

function Detail({ id }: { id: number }) {
  const { status, revision, toast } = useMonitor()
  const [interval, setIntervalMs] = useState(0)
  const { value: r, error } = useQuery<Report>('incidents/' + id, revision, interval)
  useEffect(() => {
    setIntervalMs(r?.incident.state === 'collecting' ? 2500 : 0)
  }, [r?.incident.state])
  if (!r)
    return (
      <div className="page">
        <a className="back" href="#/incidentes">
          <ArrowLeft />
          Todos os incidentes
        </a>
        <Loading error={error} />
      </div>
    )
  const { incident: i, session: s } = r
  const ordered = s.timing === 'order'
  const live = i.state === 'collecting'
  async function pin() {
    try {
      await api('incidents/' + id, { pinned: !i.pinned }, 'PATCH')
      toast(
        i.pinned
          ? 'A sessão poderá ser removida pela retenção automática.'
          : 'Incidente e sessão protegidos.',
      )
    } catch (e) {
      toast(message(e), 'error')
    }
  }
  return (
    <div className="page">
      <div className="toolbar">
        <a className="back" href="#/incidentes">
          <ArrowLeft />
          Todos os incidentes
        </a>
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={pin}
            title={i.pinned ? 'Remover proteção contra retenção automática' : 'Proteger sessão e incidente'}
          >
            {i.pinned ? (
              <>
                <LockKeyhole />
                Protegido
              </>
            ) : (
              <>
                <LockKeyholeOpen />
                Proteger
              </>
            )}
          </Button>
          <Button size="sm" asChild>
            <a download href={'/api/incidents/' + id + '/diagnostic'}>
              <Download />
              Exportar diagnóstico para IA
            </a>
          </Button>
        </div>
      </div>
      <section className="panel detail-summary">
        <div className="detail-heading">
          <div>
            <span className="eyebrow">
              Incidente {idLabel(id)} · {incidentMode[i.mode]}
            </span>
            <h2>{name(i)}</h2>
            <p>{ordered ? 'Arquivo importado · Linha ' + i.triggerSeq : moment(i.ts)}</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Severity level={i.level} />
            <span className="tag gray">
              {live
                ? 'Coletando · ' + Math.max(0, Math.ceil((i.until - status.now) / 1000)) + 's'
                : incidentState[i.state]}
            </span>
          </div>
        </div>
        <dl className="details">
          <div>
            <dt>Processo</dt>
            <dd>{i.process || 'Não identificado'}</dd>
          </div>
          <div>
            <dt>Título ou referência</dt>
            <dd>{i.title || 'Não identificado'}</dd>
          </div>
          <div>
            <dt>Sinal de exceção</dt>
            <dd>{i.signal || 'Não identificado'}</dd>
          </div>
          <div>
            <dt>Código de erro</dt>
            <dd>{i.code || 'Não identificado'}</dd>
          </div>
          <div>
            <dt>Módulo</dt>
            <dd>{i.module || 'Não identificado'}</dd>
          </div>
          <div>
            <dt>Tempo até o evento</dt>
            <dd>{ordered ? 'Indisponível' : duration(i.ts - s.start)}</dd>
          </div>
          <div>
            <dt>Duração da sessão</dt>
            <dd>{ordered ? 'Indisponível' : duration((s.end ?? status.now) - s.start)}</dd>
          </div>
          <div>
            <dt>Sessão</dt>
            <dd>
              <a className="text-link" href={'#/sessoes/' + s.id}>
                {idLabel(s.id)}
                <ArrowRight />
              </a>
            </dd>
          </div>
        </dl>
        <div className="context-bar">
          <Clock3 />
          {ordered ? 'Contexto em linhas · −120 / +60' : 'Janela de captura · −120 s / +60 s'}
          <span>
            {number(r.before)} {r.before === 1 ? 'anterior' : 'anteriores'}
          </span>
          <span>
            {number(r.after)} {r.after === 1 ? 'posterior' : 'posteriores'}
          </span>
          <span>
            {number(r.errors)} {r.errors === 1 ? 'erro' : 'erros'}
          </span>
        </div>
      </section>
      {r.ftp?.length > 0 && <Transfers files={r.ftp} />}
      <div className="analysis-split">
        <Timeline report={r} />
        <section className="panel analysis">
          <div className="panel-heading">
            <h2>
              <ScanLine />
              Possíveis causas
            </h2>
          </div>
          {r.hypotheses.map((h) => (
            <article key={h.category}>
              <div>
                <strong>{h.category}</strong>
                <span className="tag blue">Confiança {h.confidence.toLowerCase()}</span>
              </div>
              <p>
                {h.why}
                {h.lines.length
                  ? (h.lines.length === 1 ? ' Linha ' : ' Linhas ') + h.lines.join(', ') + '.'
                  : ''}
              </p>
              <p className="recommend">
                <Lightbulb />
                {h.recommendation}
              </p>
            </article>
          ))}
          <p className="analysis-foot">
            A confiança indica a relação com a categoria. Palavras-chave não comprovam a causa nem um
            defeito físico.
          </p>
        </section>
      </div>
      {r.missing.length > 0 && (
        <section className="panel limitations">
          <div className="panel-heading">
            <h2>
              <BookOpen />
              Limites da análise
            </h2>
          </div>
          <ul>
            {r.missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      <LogViewer
        sessionId={s.id}
        total={s.total}
        label={'Registros originais · ' + number(r.total)}
        live={false}
        incidentId={id}
        triggerId={i.triggerId}
        refresh={r.total}
      />
      <IncidentNotes incident={i} />
    </div>
  )
}
export default function Incidents({ id }: { id?: number }) {
  return id ? (
    <Detail id={id} />
  ) : (
    <div className="page">
      <IncidentList />
    </div>
  )
}
