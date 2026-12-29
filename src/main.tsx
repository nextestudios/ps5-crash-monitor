// SPDX-License-Identifier: GPL-3.0-only
import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  Bell,
  BellRing,
  Check,
  CircleAlert,
  Clock3,
  Database,
  Flag,
  History,
  LayoutDashboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  SquareTerminal,
  TriangleAlert,
  X,
} from 'lucide-react'
import { type Incident, type Page, type Snapshot } from '../shared/model'
import { api, Monitor, socket, type Toast, useHash, useMonitor, useQuery } from './lib/data'
import { bytes, cn, go, idLabel, message, time } from './lib/utils'
import { Button } from './components/ui/button'
import { Dialog, DialogContent, DialogTitle } from './components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from './components/ui/dropdown-menu'
import { IconButton, Loading } from './components/common'
import { Overview } from './pages/Overview'
import { MarkDialog } from './components/MarkDialog'
import './styles.css'

const Logs = lazy(() => import('./pages/Logs'))
const Incidents = lazy(() => import('./pages/Incidents'))
const Sessions = lazy(() => import('./pages/Sessions'))
const Preferences = lazy(() => import('./pages/Preferences'))
const pages = [
  { key: '', name: 'Visão geral', icon: LayoutDashboard },
  { key: 'logs', name: 'Logs em tempo real', icon: SquareTerminal },
  { key: 'incidentes', name: 'Incidentes', icon: TriangleAlert },
  { key: 'sessoes', name: 'Histórico de sessões', icon: History },
  { key: 'configuracoes', name: 'Configurações', icon: Settings2 },
]
type Notice = { text: string; kind: 'good' | 'error' | 'event'; href?: string }
function Sidebar({ route, close }: { route: string; close?: () => void }) {
  const { status, online } = useMonitor()
  const pct = Math.min(100, (status.usedBytes / status.limitBytes) * 100)
  return (
    <div className="sidebar">
      <a className="brand" href="#/" onClick={close}>
        <img src="/monitor.svg" alt="" />
        <span>
          PS5 <b>Crash Monitor</b>
        </span>
      </a>
      <nav aria-label="Principal">
        <div className="nav-title">Monitoramento</div>
        {pages.map(({ key, name, icon: Icon }) => (
          <a
            key={key}
            href={'#/' + key}
            onClick={close}
            className={cn('nav-link', key === route && 'active')}
            aria-current={key === route ? 'page' : undefined}
            title={name}
          >
            <Icon size={18} />
            <span>{name}</span>
            {key === 'incidentes' && status.capturing > 0 && <i>{status.capturing}</i>}
          </a>
        ))}
      </nav>
      <div className="side-bottom">
        <a className="storage-block" href="#/configuracoes" onClick={close} title="Armazenamento local">
          <div>
            <Database size={16} />
            <span>Armazenamento local</span>
          </div>
          <div className="meter">
            <i style={{ width: pct + '%', backgroundColor: pct > 90 ? 'var(--amber)' : undefined }} />
          </div>
          <small>
            {bytes(status.usedBytes)} de {bytes(status.limitBytes)}
          </small>
        </a>
        <div className="server-info">
          <span className={cn('dot', online ? 'green' : 'red')} />
          <span>{online ? 'Servidor local' : 'Servidor offline'}</span>
          <small>v1.1.0</small>
        </div>
      </div>
    </div>
  )
}

function Notifications() {
  const { revision, notifyEnabled, notifications } = useMonitor()
  const [open, setOpen] = useState(false)
  const { value } = useQuery<Page<Incident>>(open ? 'incidents?size=5' : null, revision)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <IconButton label="Notificações" variant="outline" size="icon" className="bell">
          {notifyEnabled ? <BellRing /> : <Bell />}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(340px,92vw)] p-2" sideOffset={8}>
        <div className="flex justify-between items-center p-2">
          <strong>Notificações</strong>
          <span className="muted text-xs">Incidentes recentes</span>
        </div>
        {!value?.items.length && <p className="muted text-sm p-4">Nenhum incidente registrado.</p>}
        {value?.items.map((i) => (
          <DropdownMenuItem key={i.id} onSelect={() => go('incidentes/' + i.id)}>
            <TriangleAlert className="purple" />
            {idLabel(i.id)} · {i.signal || i.code || i.process || 'Marcação manual'}{' '}
            <small className="ml-auto muted">{time(i.ts)}</small>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={notifications}>
          <Bell />
          {notifyEnabled ? 'Desativar avisos do Windows' : 'Ativar avisos do Windows'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Shell() {
  const { route, id } = useHash()
  const { status, online, toast, markArchive } = useMonitor()
  const [collapsed, setCollapsed] = useState(localStorage.getItem('sidebar') === 'small')
  const [drawer, setDrawer] = useState(false)
  const [marking, setMarking] = useState(false)
  const title = pages.find((p) => p.key === route)?.name || 'Visão geral'
  useEffect(() => {
    document.title = title + ' · PS5 Crash Monitor'
  }, [title])
  async function mark() {
    if (
      id &&
      (route === 'sessoes' || route === 'logs') &&
      (id !== status.session?.id || status.session.end !== null)
    ) {
      markArchive(id)
      return
    }
    setMarking(true)
    try {
      const i = await api<Incident>('mark', {})
      toast('Crash marcado · Incidente ' + idLabel(i.id), 'event', 'incidentes/' + i.id)
    } catch (e) {
      toast(message(e), 'error')
    } finally {
      setMarking(false)
    }
  }
  return (
    <div className={cn('shell', collapsed && 'collapsed')}>
      <aside>
        <Sidebar route={route} />
      </aside>
      <Dialog open={drawer} onOpenChange={setDrawer}>
        <DialogContent className="drawer translate-x-0 translate-y-0" aria-describedby={undefined}>
          <DialogTitle className="sr-only">Menu principal</DialogTitle>
          <Sidebar route={route} close={() => setDrawer(false)} />
        </DialogContent>
      </Dialog>
      <main>
        <header className="topbar">
          <div className="head-title">
            <IconButton
              label={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
              className="desktop-toggle"
              onClick={() => {
                localStorage.setItem('sidebar', collapsed ? 'normal' : 'small')
                setCollapsed(!collapsed)
              }}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </IconButton>
            <IconButton label="Abrir menu" className="mobile-toggle" onClick={() => setDrawer(true)}>
              <Menu />
            </IconButton>
            <h1>{title}</h1>
          </div>
          <div className="head-actions">
            {status.lab && <span className="lab">Simulação</span>}
            <Notifications />
            <Button
              className="mark"
              onClick={mark}
              disabled={!online || marking}
              aria-label="Marcar crash manualmente"
            >
              <Flag />
              <span>
                Marcar crash<span className="long-label"> manualmente</span>
              </span>
            </Button>
          </div>
        </header>
        {!online && (
          <div className="notice danger">
            <CircleAlert />
            Painel desconectado do servidor local. Tentando restabelecer a comunicação…
          </div>
        )}
        {status.storageWarning && (
          <div className="notice danger">
            <Database />
            {status.storageWarning}
          </div>
        )}
        {status.lab && <div className="mobile-lab">Simulação local · Dados de teste</div>}
        <Suspense fallback={<Loading />}>
          {route === 'logs' ? (
            <Logs key={id ?? 'live'} id={id} />
          ) : route === 'incidentes' ? (
            <Incidents key={id ?? 'all'} id={id} />
          ) : route === 'sessoes' ? (
            <Sessions key={id ?? 'all'} id={id} />
          ) : route === 'configuracoes' ? (
            <Preferences />
          ) : (
            <Overview />
          )}
        </Suspense>
      </main>
    </div>
  )
}

function App() {
  const [status, set] = useState<Snapshot>()
  const [online, setOnline] = useState(false)
  const [revision, bump] = useState(0)
  const [notice, show] = useState<Notice>()
  const [target, mark] = useState<{ sessionId: number; seq?: number }>()
  const [notifyEnabled, enable] = useState(
    () =>
      localStorage.getItem('notifications') !== 'off' &&
      'Notification' in window &&
      Notification.permission === 'granted',
  )
  const enabled = useRef(notifyEnabled)
  const timer = useRef<number>(undefined)
  const toast = useCallback<Toast>((text, kind = 'good', href) => {
    show({ text, kind, href })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => show(undefined), kind === 'event' ? 8500 : 4500)
  }, [])
  useEffect(() => {
    const changed = () => bump((n) => n + 1)
    const event = (item: Incident) => {
      const title = 'Possível crash · Incidente ' + idLabel(item.id)
      const href = 'incidentes/' + item.id
      toast(title, 'event', href)
      if (enabled.current && 'Notification' in window && Notification.permission === 'granted') {
        try {
          const n = new Notification('PS5 Crash Monitor', {
            body: title,
            tag: 'ps5-' + item.id,
            icon: '/monitor.svg',
          })
          n.onclick = () => {
            window.focus()
            go(href)
            n.close()
          }
        } catch {
          /* In-app notification remains visible. */
        }
      }
    }
    socket.on('connect', () => {
      setOnline(true)
      changed()
    })
    socket.on('disconnect', () => setOnline(false))
    socket.on('connect_error', () => setOnline(false))
    socket.on('snapshot', set)
    socket.on('changed', changed)
    socket.on('incident', event)
    socket.connect()
    void api<Snapshot>('snapshot')
      .then((v) => set((old) => old ?? v))
      .catch(() => {})
    return () => {
      socket.removeAllListeners()
      socket.disconnect()
      clearTimeout(timer.current)
    }
  }, [toast])
  async function notifications() {
    try {
      if (!('Notification' in window))
        throw new Error('Este navegador não oferece notificações do sistema.')
      if (!notifyEnabled && (await Notification.requestPermission()) !== 'granted')
        throw new Error('Permita notificações para este site nas configurações do navegador.')
      const next = !notifyEnabled
      enabled.current = next
      localStorage.setItem('notifications', next ? 'on' : 'off')
      enable(next)
      toast(next ? 'Avisos do Windows ativados.' : 'Avisos do Windows desativados.')
    } catch (e) {
      toast(message(e), 'error')
    }
  }
  if (!status)
    return (
      <div className="boot">
        <img src="/monitor.svg" alt="" />
        <strong>PS5 Crash Monitor</strong>
        <span>
          <Activity size={16} />
          Conectando ao servidor local…
        </span>
      </div>
    )
  return (
    <Monitor.Provider
      value={{
        status,
        online,
        revision,
        toast,
        notifyEnabled,
        notifications,
        markArchive: (sessionId, seq) => mark({ sessionId, seq }),
      }}
    >
      <Shell />
      {target && <MarkDialog {...target} close={() => mark(undefined)} />}
      {notice && (
        <div className={cn('toast', notice.kind)} role="status">
          {notice.kind === 'error' ? <CircleAlert /> : notice.kind === 'event' ? <Clock3 /> : <Check />}
          <span>{notice.text}</span>
          {notice.href && (
            <a href={'#/' + notice.href} onClick={() => show(undefined)}>
              Ver incidente
            </a>
          )}
          <IconButton label="Fechar aviso" onClick={() => show(undefined)}>
            <X />
          </IconButton>
        </div>
      )}
    </Monitor.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
