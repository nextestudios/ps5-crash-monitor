import { useState } from 'react'
import {
  ArrowLeft,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  Clock3,
  CalendarDays,
  Download,
  FileArchive,
  FileInput,
  FileText,
  GitCompareArrows,
  History,
  Import,
  LoaderCircle,
  Radio,
  Save,
  SquareTerminal,
  Upload,
  X,
} from 'lucide-react'
import type { Comparison, DailyList, Page, Session } from '../../shared/model'
import { api, useMonitor, useQuery } from '@/lib/data'
import { bytes, cn, duration, go, idLabel, message, moment, number } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Empty, ExportMenu, IconButton, Loading, Pager } from '@/components/common'
import { IncidentList } from './Incidents'
import { Hardware } from './Overview'

function ImportDialog() {
  const { toast } = useMonitor()
  const [open, toggle] = useState(() => location.hash === '#/sessoes/importar')
  const [file, pick] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function submit() {
    if (!file) return
    setBusy(true)
    fail('')
    try {
      const res = await fetch('/api/import?file=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'X-PS5-Monitor': 'local', 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Não foi possível importar o arquivo.')
      toggle(false)
      go('sessoes/' + data.id)
      toast(number(data.total) + ' registros importados na sessão ' + idLabel(data.id) + '.')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          toggle(v)
          if (!v && location.hash === '#/sessoes/importar') history.replaceState(null, '', '#/sessoes')
          fail('')
          pick(undefined)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <FileInput />
          Importar arquivo
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Importar registros</DialogTitle>
          <DialogDescription>
            Crie uma sessão local sem interromper a conexão com o PS5. O arquivo original será preservado no
            computador.
          </DialogDescription>
        </DialogHeader>
        <label className="file-drop">
          <Upload />
          <strong>{file ? file.name : 'Escolher arquivo de logs'}</strong>
          <small>{file ? bytes(file.size) : 'LOG, TXT e CSV até 128 MB · JSON até 16 MB'}</small>
          <input
            type="file"
            aria-label="Arquivo de registros"
            accept=".txt,.log,.json,.csv"
            disabled={busy}
            onChange={(e) => {
              pick(e.target.files?.[0])
              fail('')
            }}
          />
        </label>
        <p className="hint">
          Use texto UTF-8 ou exportações do monitor. Sem horários ISO completos e em ordem, a análise usa o
          número das linhas.
        </p>
        {error && (
          <p className="red text-sm" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button disabled={!file || busy} onClick={submit}>
            {busy ? (
              <>
                <LoaderCircle className="animate-spin" />
                Importando…
              </>
            ) : (
              <>
                <Import />
                Importar registros
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const elapsed = (s: Session, now: number) =>
  s.timing === 'order' ? 'Indisponível' : duration((s.end ?? now) - s.start)
const source = (s: Session) =>
  s.timing === 'tcp' ? (s.ip ? s.ip + ':' + s.port : 'Sem conexão TCP') : (s.fileName ?? 'Arquivo local')
function ComparePanel({ ids, close }: { ids: number[]; close: () => void }) {
  const { status, revision } = useMonitor()
  const { value, error } = useQuery<Comparison[]>('compare?ids=' + ids.join(','), revision, 5000)
  if (!value) return <Loading error={error} />
  const repeated = [...new Set(value.flatMap((v) => v.signatures.map((a) => a.name)))].filter(
    (name) =>
      name !== 'Marcação manual' &&
      name !== 'Sem assinatura' &&
      value.filter((v) => v.signatures.some((item) => item.name === name)).length > 1,
  )
  const fields: [string, (s: Session) => string][] = [
    ['Início', (s) => moment(s.start)],
    ['Origem', source],
    ['Firmware', (s) => s.firmware],
    ['Versão do jogo', (s) => s.game || 'Não informada'],
    ['Plugins', (s) => s.plugins || 'Não informados'],
    ['Duração', (s) => elapsed(s, status.now)],
    ['Registros', (s) => number(s.total)],
    ['Erros', (s) => number(s.errors)],
    ['Alertas', (s) => number(s.warnings)],
    ['Incidentes', (s) => number(s.incidents)],
    ['Interrupções', (s) => (s.timing === 'tcp' ? number(s.gaps) : 'Indisponível')],
    ['Observações', (s) => s.notes || '—'],
  ]
  return (
    <section className="panel comparison">
      <div className="panel-heading">
        <h2>
          <ChartNoAxesCombined />
          Comparação de sessões
        </h2>
        <IconButton label="Fechar comparação" onClick={close}>
          <X />
        </IconButton>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Indicador</th>
              {value.map((v) => (
                <th key={v.session.id}>Sessão {idLabel(v.session.id)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {fields.map(([label, read]) => (
              <tr
                key={label}
                className={cn(new Set(value.map((v) => read(v.session))).size > 1 && 'different')}
              >
                <th>{label}</th>
                {value.map((v) => (
                  <td key={v.session.id}>{read(v.session)}</td>
                ))}
              </tr>
            ))}
            <tr>
              <th>Indícios agrupados</th>
              {value.map((v) => (
                <td key={v.session.id}>
                  {v.signatures.map((s) => s.name + ' × ' + s.count).join(' · ') || '—'}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="compare-summary">
        {repeated.length
          ? 'Indícios presentes em mais de uma sessão — ' + repeated.join(', ') + '.'
          : 'Sem indícios repetidos entre as sessões selecionadas.'}{' '}
        A repetição não estabelece uma relação de causa.
      </p>
    </section>
  )
}

function DailyDialog() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const size = 7
  const { value, error } = useQuery<DailyList>(
    open ? 'daily?page=' + page + '&size=' + size : null,
    0,
    2500,
  )
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (v) setPage(1)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <CalendarDays /> TXT por dia
        </Button>
      </DialogTrigger>
      <DialogContent className="daily-dialog">
        <DialogHeader>
          <DialogTitle>Registros por dia</DialogTitle>
          <DialogDescription>
            Todos os registros, sem filtros, pela data local do PC. As importações ficam em arquivos
            separados.
          </DialogDescription>
        </DialogHeader>
        {!value ? (
          <Loading error={error} />
        ) : (
          <>
            {value.warning && (
              <div role="alert" className="notice danger">
                {value.warning}
              </div>
            )}
            <div className="daily-list">
              {!value.items.length && (
                <p className="hint">O primeiro TXT será salvo assim que houver registros.</p>
              )}
              {value.items.map((file) => (
                <a
                  key={file.name}
                  download
                  href={'/api/daily/' + file.name}
                  aria-label={'Baixar ' + file.name}
                >
                  <FileText size={17} />
                  <div>
                    <strong>{file.day.split('-').reverse().join('/')}</strong>
                    {file.imported > 0 && <span> · Importação {idLabel(file.imported)}</span>}
                    <small>
                      {number(file.records)} {file.records === 1 ? 'registro' : 'registros'} ·{' '}
                      {bytes(file.bytes)}
                    </small>
                  </div>
                  <Download size={16} />
                </a>
              ))}
            </div>
            {value.total > size && <Pager page={page} size={size} total={value.total} onChange={setPage} />}
            <p className="hint">
              <code>data/diarios</code> · {bytes(value.bytes)}. Os TXT contêm dados originais e permanecem
              no PC depois da limpeza do histórico.
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SessionList() {
  const { revision, status } = useMonitor()
  const [page, set] = useState(1)
  const [ids, choose] = useState<number[]>([])
  const [compare, toggle] = useState(false)
  const size = 12
  const { value, error } = useQuery<Page<Session>>('sessions?page=' + page + '&size=' + size, revision)
  function select(id: number) {
    choose((old) => (old.includes(id) ? old.filter((v) => v !== id) : [...old, id]))
    toggle(false)
  }
  return (
    <div className="page">
      <div className="toolbar">
        <p className="muted text-sm">Selecione de duas a quatro sessões para comparar.</p>
        <div>
          <DailyDialog />
          <ImportDialog />
          <Button variant="secondary" disabled={ids.length < 2} onClick={() => toggle(!compare)}>
            <GitCompareArrows />
            {compare ? 'Ocultar comparação' : 'Comparar'}
            {ids.length ? ' (' + ids.length + ')' : ''}
          </Button>
        </div>
      </div>
      {compare && <ComparePanel ids={ids} close={() => toggle(false)} />}
      {!value ? (
        <Loading error={error} />
      ) : (
        <section className="panel">
          <div className="panel-heading">
            <h2>
              <History />
              Sessões registradas <span className="count">{number(value.total)}</span>
            </h2>
            {ids.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  choose([])
                  toggle(false)
                }}
              >
                Limpar seleção
              </Button>
            )}
          </div>
          {!value.items.length ? (
            <Empty
              icon={History}
              title="Nenhuma sessão registrada"
              hint="Conecte o console ou importe um arquivo para iniciar a análise."
            />
          ) : (
            <div className="list-table">
              {value.items.map((item) => {
                const s = status.session?.id === item.id ? status.session : item
                return (
                  <div className="session-item" key={s.id}>
                    <label className="check-cell">
                      <input
                        type="checkbox"
                        aria-label={'Comparar sessão ' + s.id}
                        checked={ids.includes(s.id)}
                        disabled={ids.length >= 4 && !ids.includes(s.id)}
                        onChange={() => select(s.id)}
                      />
                      <Check />
                    </label>
                    <a href={'#/sessoes/' + s.id}>
                      <div className="item-main">
                        <div>
                          <strong>
                            {idLabel(s.id)} · {s.fileName || moment(s.start)}
                          </strong>
                          <small>
                            {s.timing === 'tcp'
                              ? 'Firmware ' +
                                s.firmware +
                                ' · ' +
                                (s.game ? 'Jogo ' + s.game : 'Versão não informada')
                              : 'Arquivo · ' + moment(s.importedAt!)}
                          </small>
                        </div>
                      </div>
                      <div>
                        <b>{elapsed(s, status.now)}</b>
                        <small>Duração</small>
                      </div>
                      <div>
                        <b>{number(s.total)}</b>
                        <small>Registros</small>
                      </div>
                      <div>
                        <b className={s.errors ? 'red' : ''}>{number(s.errors)}</b>
                        <small>Erros</small>
                      </div>
                      <div>
                        <b className={s.incidents ? 'purple' : ''}>{number(s.incidents)}</b>
                        <small>Incidentes</small>
                      </div>
                      <div className="item-end">
                        <span
                          className={cn('tag', s.end === null ? 'green' : s.fileName ? 'blue' : 'gray')}
                        >
                          {s.end === null ? 'Em andamento' : s.fileName ? 'Importada' : 'Encerrada'}
                        </span>
                        <ChevronRight size={17} />
                      </div>
                    </a>
                  </div>
                )
              })}
            </div>
          )}
          {value.total > size && <Pager page={page} size={size} total={value.total} onChange={set} />}
        </section>
      )}
    </div>
  )
}

function SessionEdit({ s }: { s: Session }) {
  const { toast } = useMonitor()
  const [values, update] = useState({
    firmware: s.firmware,
    game: s.game,
    plugins: s.plugins,
    notes: s.notes,
  })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      await api('sessions/' + s.id, values, 'PATCH')
      toast('Dados da sessão salvos.')
    } catch (e) {
      toast(message(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <FileText />
          Informações da sessão
        </h2>
      </div>
      <div className="fields">
        <label>
          Firmware informado
          <input
            value={values.firmware}
            maxLength={48}
            onChange={(e) => update({ ...values, firmware: e.target.value })}
          />
        </label>
        <label>
          Versão do jogo
          <input
            value={values.game}
            maxLength={120}
            onChange={(e) => update({ ...values, game: e.target.value })}
            placeholder="Não informada"
          />
        </label>
        <label className="both">
          Plugins ativos
          <input
            value={values.plugins}
            maxLength={1000}
            onChange={(e) => update({ ...values, plugins: e.target.value })}
            placeholder="Separe os nomes por vírgula"
          />
        </label>
        <label className="both">
          Observações
          <textarea
            rows={3}
            value={values.notes}
            maxLength={8000}
            onChange={(e) => update({ ...values, notes: e.target.value })}
          />
        </label>
        <div className="both flex justify-end">
          <Button size="sm" onClick={save} disabled={busy || !values.firmware.trim()}>
            <Save />
            Salvar sessão
          </Button>
        </div>
      </div>
    </section>
  )
}
function SessionDetail({ id }: { id: number }) {
  const { status, revision } = useMonitor()
  const { value, error } = useQuery<Session>('sessions/' + id, revision)
  const s = status.session?.id === id ? status.session : value
  if (!s)
    return (
      <div className="page">
        <a className="back" href="#/sessoes">
          <ArrowLeft />
          Histórico
        </a>
        <Loading error={error} />
      </div>
    )
  return (
    <div className="page">
      <div className="toolbar">
        <a className="back" href="#/sessoes">
          <ArrowLeft />
          Histórico de sessões
        </a>
        <div>
          <ExportMenu filter={{ sessionId: id }} />
          <Button asChild size="sm">
            <a href={'#/logs/' + id}>
              <SquareTerminal />
              Abrir registros
            </a>
          </Button>
        </div>
      </div>
      <section className="panel detail-summary">
        <div className="detail-heading">
          <div>
            <span className="eyebrow">{s.timing === 'tcp' ? 'Conexão TCP' : 'Arquivo importado'}</span>
            <h2>Sessão {idLabel(id)}</h2>
            <p>{source(s)}</p>
          </div>
          <span className="tag blue">
            {s.timing === 'tcp' ? <Radio /> : <FileArchive />}
            {bytes(s.rawBytes)} brutos
          </span>
        </div>
        <dl className="details">
          <div>
            <dt>Início</dt>
            <dd>{moment(s.start)}</dd>
          </div>
          <div>
            <dt>Fim</dt>
            <dd>{s.end === null ? 'Em andamento' : moment(s.end)}</dd>
          </div>
          <div>
            <dt>Duração</dt>
            <dd>{elapsed(s, status.now)}</dd>
          </div>
          <div>
            <dt>Interrupções</dt>
            <dd>{s.timing === 'tcp' ? s.gaps : 'Indisponível'}</dd>
          </div>
          <div>
            <dt>Registros</dt>
            <dd>{number(s.total)}</dd>
          </div>
          <div>
            <dt>Erros</dt>
            <dd>{number(s.errors)}</dd>
          </div>
          <div>
            <dt>Alertas</dt>
            <dd>{number(s.warnings)}</dd>
          </div>
          <div>
            <dt>Incidentes</dt>
            <dd>{number(s.incidents)}</dd>
          </div>
        </dl>
        <div className="context-bar">
          <Clock3 />
          {s.timing === 'order'
            ? 'Sem horários verificáveis. A análise usa a ordem das linhas.'
            : s.reason || 'Coleta em andamento'}
          {s.importedAt && <span>Importação em {moment(s.importedAt)}</span>}
        </div>
      </section>
      <IncidentList sessionId={s.id} />
      <Hardware sessionId={id} active={s.end === null} />
      <SessionEdit s={s} />
    </div>
  )
}
export default function Sessions({ id }: { id?: number }) {
  return id ? <SessionDetail id={id} /> : <SessionList />
}
