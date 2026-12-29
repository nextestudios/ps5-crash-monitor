import { useState } from 'react'
import {
  Bell,
  Cable,
  Database,
  DownloadCloud,
  HardDrive,
  Info,
  ListFilter,
  Pencil,
  Plus,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { categories, levels, type Settings, type Rule } from '../../shared/model'
import { api, useMonitor, useQuery } from '@/lib/data'
import { bytes, cn, message } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Choose, IconButton, Loading, Severity, Toggle } from '@/components/common'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Probe } from './Overview'

const tabs = ['Conexão', 'Sessão', 'Regras', 'Armazenamento', 'Notificações']
function FtpOptions({ s, set }: { s: Settings; set: (next: Settings) => void }) {
  const { status } = useMonitor()
  const [result, update] = useState<{ ok: boolean; message: string }>()
  const [checking, check] = useState(false)
  const labWithoutFtp = status.lab && !status.ftpAvailable
  async function probe() {
    check(true)
    update(undefined)
    try {
      update(await api<{ ok: boolean; message: string }>('ftp/probe', { ip: s.ip, port: s.ftpPort }))
    } catch (e) {
      update({ ok: false, message: message(e) })
    } finally {
      check(false)
    }
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>
          <DownloadCloud /> Relatórios via FTP
        </h2>
        <Button
          size="sm"
          variant="outline"
          disabled={checking || !s.ip || !s.ftpPort || labWithoutFtp}
          onClick={probe}
        >
          {checking ? 'Testando…' : 'Testar FTP'}
        </Button>
      </div>
      <div className="setting-list">
        <Toggle
          label="Capturar relatórios automaticamente"
          hint={
            labWithoutFtp
              ? 'FTP externo indisponível na simulação.'
              : 'Quando o klogsrv anunciar um arquivo, o PC tentará copiá-lo antes da limpeza do PS5.'
          }
          checked={s.ftpEnabled}
          disabled={labWithoutFtp}
          onChange={(v) => set({ ...s, ftpEnabled: v })}
        />
      </div>
      <div className="fields">
        <label>
          Porta FTP
          <input
            type="number"
            min={1}
            max={65535}
            disabled={status.lab || checking}
            value={s.ftpPort || ''}
            onChange={(e) => {
              update(undefined)
              set({ ...s, ftpPort: +e.target.value })
            }}
          />
        </label>
        <label>
          Limite por binário (MB)
          <input
            type="number"
            min={1}
            max={4096}
            value={s.ftpMaxMB || ''}
            onChange={(e) => set({ ...s, ftpMaxMB: +e.target.value })}
          />
        </label>
        {result && (
          <p className={cn('both notice', !result.ok && 'danger')} role="status">
            <Info />
            {result.message}
          </p>
        )}
        <p className="both hint">
          Acesso anônimo, somente leitura, no mesmo IP do PS5. Use uma rede de confiança. Os arquivos ficam
          em <code>data/ftp</code> e podem conter dados privados.
        </p>
      </div>
    </section>
  )
}
function Editor({
  rule,
  close,
  save,
  remove,
  isNew,
}: {
  rule: Rule
  close: () => void
  save: (r: Rule) => void
  remove: () => void
  isNew: boolean
}) {
  const [draft, update] = useState(rule)
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isNew ? 'Adicionar regra' : 'Editar regra'}</DialogTitle>
          <DialogDescription>
            O monitor procura padrões sem diferenciar maiúsculas de minúsculas.
          </DialogDescription>
        </DialogHeader>
        <div className="fields inline-fields">
          <label className="both">
            Nome da regra
            <input
              maxLength={100}
              value={draft.name}
              onChange={(e) => update({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="both">
            Padrão
            <textarea
              rows={3}
              maxLength={256}
              spellCheck={false}
              className="font-mono"
              value={draft.pattern}
              onChange={(e) => update({ ...draft, pattern: e.target.value })}
            />
          </label>
          <div className="both">
            <Toggle
              checked={draft.regex}
              onChange={(v) => update({ ...draft, regex: v })}
              label="Expressão regular"
              hint="Sintaxe RE2. Desative para usar texto literal."
            />
          </div>
          <label className="both">
            Severidade
            <Choose
              label="Severidade da regra"
              value={draft.level}
              onChange={(v) => update({ ...draft, level: v as Rule['level'] })}
              options={[...levels]}
            />
          </label>
          <label className="both">
            Categoria de investigação
            <Choose
              label="Categoria de investigação"
              value={draft.category}
              onChange={(v) => update({ ...draft, category: v as Rule['category'] })}
              options={[...categories]}
            />
          </label>
          {draft.level === 'POSSIBLE CRASH' && (
            <p className="hint both">Uma correspondência poderá abrir um incidente automaticamente.</p>
          )}
        </div>
        <DialogFooter>
          {!isNew && (
            <Button variant="ghost" className="mr-auto red" onClick={remove}>
              <Trash2 />
              Remover
            </Button>
          )}
          <Button variant="outline" onClick={close}>
            Cancelar
          </Button>
          <Button onClick={() => save(draft)} disabled={!draft.name.trim() || !draft.pattern.trim()}>
            Aplicar regra
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SettingsForm({ initial }: { initial: Settings }) {
  const { status, toast, notifications, notifyEnabled } = useMonitor()
  const [tab, setTab] = useState(0)
  const [s, set] = useState(initial)
  const [saved, commit] = useState(initial)
  const [busy, working] = useState(false)
  const [editing, edit] = useState<Rule>()
  const [error, fail] = useState('')
  const dirty = JSON.stringify(s) !== JSON.stringify(saved)
  function apply(r: Rule) {
    const rules = s.rules.some((v) => v.id === r.id)
      ? s.rules.map((v) => (v.id === r.id ? r : v))
      : [...s.rules, r]
    set({ ...s, rules })
    edit(undefined)
  }
  async function save() {
    working(true)
    fail('')
    try {
      const value = await api<Settings>('settings', s, 'PUT')
      set(value)
      commit(value)
      toast('Configurações salvas no computador.')
    } catch (e) {
      fail(message(e))
      toast(message(e), 'error')
    } finally {
      working(false)
    }
  }
  const controls = (
    <div className="flex gap-2 flex-wrap">
      {dirty && (
        <Button
          variant="outline"
          onClick={() => {
            set(saved)
            fail('')
          }}
        >
          Descartar
        </Button>
      )}
      <Button disabled={busy || !dirty} onClick={save}>
        <Save />
        {busy ? 'Salvando…' : 'Salvar alterações'}
      </Button>
    </div>
  )
  return (
    <div className="page settings">
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Seções de configuração">
          {tabs.map((name, i) => (
            <button
              key={name}
              role="tab"
              aria-selected={tab === i}
              className={cn(tab === i && 'active')}
              onClick={() => setTab(i)}
            >
              {name}
            </button>
          ))}
        </div>
        {controls}
      </div>
      {error && (
        <div className="notice danger" role="alert">
          <Info />
          {error}
        </div>
      )}
      {tab === 0 && (
        <>
          <section className="panel">
            <div className="panel-heading">
              <h2>
                <Cable />
                Conexão com o PS5
              </h2>
              <Probe ip={s.ip} port={s.port} />
            </div>
            <div className="fields">
              <label>
                Endereço IP
                <input
                  disabled={status.lab}
                  value={s.ip}
                  placeholder="IPv4 do PS5 na rede local"
                  onChange={(e) => set({ ...s, ip: e.target.value.trim() })}
                />
              </label>
              <label>
                Porta TCP
                <input
                  disabled={status.lab}
                  type="number"
                  min={1}
                  max={65535}
                  value={s.port || ''}
                  onChange={(e) => set({ ...s, port: +e.target.value })}
                />
              </label>
              <label>
                Firmware informado
                <input
                  maxLength={48}
                  placeholder="Não informado"
                  value={s.firmware === 'Não informado' ? '' : s.firmware}
                  onChange={(e) => set({ ...s, firmware: e.target.value || 'Não informado' })}
                />
              </label>
              <label>
                Tempo limite de conexão (s)
                <input
                  type="number"
                  min={1}
                  max={60}
                  step={1}
                  value={s.timeoutMs / 1000 || ''}
                  onChange={(e) => set({ ...s, timeoutMs: +e.target.value * 1000 })}
                />
              </label>
              {status.lab && (
                <p className="both hint">
                  Simulação local. O endereço e a porta ficam restritos ao servidor de testes.
                </p>
              )}
            </div>
            <div className="setting-list">
              <Toggle
                checked={s.autoConnect}
                onChange={(v) => set({ ...s, autoConnect: v })}
                label="Conectar ao iniciar"
                hint="Inicia a coleta ao salvar o primeiro IP e nas próximas inicializações."
              />
              <Toggle
                checked={s.reconnect}
                onChange={(v) => set({ ...s, reconnect: v })}
                label="Reconexão automática"
                hint="Intervalos crescentes entre as tentativas, até 30 segundos."
              />
            </div>
          </section>
          <div className="notice">
            <ShieldCheck />O teste verifica o acesso TCP. A versão de firmware é informativa e a
            compatibilidade com o klogsrv não foi validada. Alterar o destino encerra a sessão atual.
          </div>
          <FtpOptions s={s} set={set} key={s.ip} />
        </>
      )}
      {tab === 1 && (
        <section className="panel">
          <div className="panel-heading">
            <h2>
              <SlidersHorizontal />
              Dados das próximas sessões
            </h2>
          </div>
          <div className="fields">
            <label>
              Versão do jogo
              <input
                value={s.game}
                maxLength={120}
                onChange={(e) => set({ ...s, game: e.target.value })}
                placeholder="Não informada"
              />
            </label>
            <label>
              Firmware informado
              <input
                maxLength={48}
                value={s.firmware}
                onChange={(e) => set({ ...s, firmware: e.target.value })}
              />
            </label>
            <label className="both">
              Plugins ativos
              <input
                value={s.plugins}
                maxLength={1000}
                onChange={(e) => set({ ...s, plugins: e.target.value })}
                placeholder="Separe por vírgula"
              />
            </label>
            <label className="both">
              Observações
              <textarea
                value={s.notes}
                maxLength={8000}
                rows={5}
                onChange={(e) => set({ ...s, notes: e.target.value })}
              />
            </label>
            <p className="hint both">
              As sessões anteriores preservam suas configurações. Para editar a sessão atual, abra o
              histórico.
            </p>
          </div>
        </section>
      )}
      {tab === 2 && (
        <>
          <section className="panel rules">
            <div className="panel-heading">
              <h2>
                <ListFilter />
                Regras de classificação
              </h2>
              <Button
                variant="outline"
                size="sm"
                disabled={s.rules.length >= 100}
                onClick={() =>
                  edit({
                    id: crypto.randomUUID(),
                    name: '',
                    pattern: '',
                    regex: false,
                    enabled: true,
                    category: 'Causa desconhecida',
                    level: 'WARNING',
                  })
                }
              >
                <Plus />
                Adicionar regra
              </Button>
            </div>
            <p className="hint">
              Prevalece a maior severidade encontrada. POSSIBLE CRASH e avisos válidos de geração de
              relatório iniciam incidentes. As alterações se aplicam aos próximos registros.
            </p>
            {s.rules.map((r) => (
              <div key={r.id} className={cn('rule', !r.enabled && 'inactive')}>
                <Switch
                  aria-label={'Ativar ' + r.name}
                  checked={r.enabled}
                  onCheckedChange={(v) => apply({ ...r, enabled: v })}
                />
                <div>
                  <strong>{r.name}</strong>
                  <code title={r.pattern}>{r.pattern}</code>
                </div>
                <Severity level={r.level} />
                <IconButton label={'Editar ' + r.name} onClick={() => edit(r)}>
                  <Pencil />
                </IconButton>
              </div>
            ))}
          </section>
          {editing && (
            <Editor
              rule={editing}
              isNew={!s.rules.some((v) => v.id === editing.id)}
              close={() => edit(undefined)}
              save={apply}
              remove={() => {
                set({ ...s, rules: s.rules.filter((v) => v.id !== editing.id) })
                edit(undefined)
              }}
            />
          )}
          {dirty && <div className="flex justify-end">{controls}</div>}
        </>
      )}
      {tab === 3 && (
        <section className="panel">
          <div className="panel-heading">
            <h2>
              <Database />
              Armazenamento local
            </h2>
            <span className="tag gray">
              <HardDrive />
              {bytes(status.usedBytes)} usados
            </span>
          </div>
          <div className="fields">
            <label>
              Limite de armazenamento (MB)
              <input
                type="number"
                min="64"
                max="1048576"
                value={s.storageMB || ''}
                onChange={(e) => set({ ...s, storageMB: +e.target.value })}
              />
            </label>
            <label>
              Retenção (dias)
              <input
                type="number"
                min="1"
                max="3650"
                value={s.retentionDays || ''}
                onChange={(e) => set({ ...s, retentionDays: +e.target.value })}
              />
            </label>
            <label>
              Rotação dos arquivos brutos (MB)
              <input
                type="number"
                min="1"
                max="512"
                value={s.rotationMB || ''}
                onChange={(e) => set({ ...s, rotationMB: +e.target.value })}
              />
            </label>
            <p className="both hint">
              Ao salvar, o monitor pode apagar sessões encerradas e sem proteção, começando pelas mais
              antigas. O limite pode ser excedido para preservar sessões ativas e incidentes protegidos. As
              cópias FTP acompanham a sessão. Os TXT diários ficam fora do limite e da limpeza automática.
              Consulte o espaço usado em Histórico de sessões → TXT por dia.
            </p>
          </div>
        </section>
      )}
      {tab === 4 && (
        <section className="panel">
          <div className="panel-heading">
            <h2>
              <Bell />
              Notificações de incidentes
            </h2>
          </div>
          <div className="setting-list">
            <Toggle
              label="Avisos do Windows"
              hint="Usa a permissão deste navegador enquanto a página estiver aberta. Os avisos no painel estão sempre ativos."
              checked={notifyEnabled}
              onChange={notifications}
            />
          </div>
        </section>
      )}
    </div>
  )
}
export default function Preferences() {
  const { value, error } = useQuery<Settings>('settings')
  return value ? <SettingsForm initial={value} /> : <Loading error={error} />
}
