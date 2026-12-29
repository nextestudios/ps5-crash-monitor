import type { ComponentProps, ReactNode } from 'react'
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Download,
  Inbox,
  LoaderCircle,
  type LucideIcon,
} from 'lucide-react'
import { levels, type Level, type LogFilter } from '../../shared/model'
import { Button } from './ui/button'
import { Switch } from './ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './ui/dropdown-menu'
import { cn, levelClass, number, params } from '@/lib/utils'

export function IconButton({
  label,
  children,
  variant = 'ghost',
  size = 'icon-sm',
  ...rest
}: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Button variant={variant} size={size} aria-label={label} title={label} {...rest}>
      {children}
    </Button>
  )
}
export function Empty({
  title,
  hint,
  icon: Icon = Inbox,
  action,
  className,
}: {
  title: string
  hint?: string
  icon?: LucideIcon
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('empty', className)}>
      <span>
        <Icon size={23} />
      </span>
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action}
    </div>
  )
}
export function Loading({ error }: { error?: string }) {
  return (
    <div role="status" className="loading">
      {error ? <AlertCircle size={18} /> : <LoaderCircle size={18} className="animate-spin" />}
      {error || 'Carregando…'}
    </div>
  )
}
export function Severity({ level }: { level: Level }) {
  return <span className={cn('severity', levelClass(level))}>{level}</span>
}
export function Choose({
  value,
  onChange,
  options,
  label,
  className,
  disabled,
}: {
  value: string
  onChange: (v: string) => void
  options: (string | [string, string])[]
  label: string
  className?: string
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className={cn('choose', className)}>
        <SelectValue />
        {(value === '@all' || value === 'all') && (
          <span aria-hidden className="short-choice">
            {label}
          </span>
        )}
      </SelectTrigger>
      <SelectContent position="popper" align="start" sideOffset={4}>
        {options.map((item) => {
          const [key, name] = typeof item === 'string' ? [item, item] : item
          return (
            <SelectItem key={key} value={key}>
              {name}
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}
export function LevelFilter({
  value,
  onChange,
}: {
  value: Level | undefined
  onChange: (v: Level | undefined) => void
}) {
  return (
    <Choose
      value={value ?? 'all'}
      label="Severidade"
      onChange={(v) => onChange(v === 'all' ? undefined : (v as Level))}
      options={[['all', 'Todas as severidades'], ...levels]}
    />
  )
}
export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
  disabled?: boolean
}) {
  return (
    <label className="toggle">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled} />
    </label>
  )
}
export function ExportMenu({
  filter,
  compact = false,
  disabled = false,
}: {
  filter: LogFilter
  compact?: boolean
  disabled?: boolean
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size={compact ? 'icon-sm' : 'sm'}
          title="Exportar registros"
          aria-label="Exportar registros"
          disabled={disabled}
        >
          <Download />
          {!compact && (
            <>
              Exportar <ChevronDown size={13} />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <div className="menu-hint">Registros sem anonimização</div>
        {['txt', 'log', 'json', 'csv'].map((fmt) => (
          <DropdownMenuItem key={fmt} asChild>
            <a download href={'/api/export?' + params(filter) + '&format=' + fmt}>
              <Download />
              {fmt.toUpperCase()}
            </a>
          </DropdownMenuItem>
        ))}
        {!filter.incidentId && (
          <DropdownMenuItem asChild>
            <a download href={'/api/sessions/' + filter.sessionId + '/raw'}>
              <Download />
              Original da sessão inteira
            </a>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
export function Pager({
  page,
  total,
  size,
  onChange,
}: {
  page: number
  total: number
  size: number
  onChange: (p: number) => void
}) {
  const last = Math.max(1, Math.ceil(total / size))
  return (
    <div className="pager">
      <span>
        {number(total)} {total === 1 ? 'item' : 'itens'}
      </span>
      <div>
        <IconButton
          label="Página anterior"
          disabled={page <= 1}
          variant="outline"
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft />
        </IconButton>
        <span>
          {page} de {last}
        </span>
        <IconButton
          label="Próxima página"
          disabled={page >= last}
          variant="outline"
          onClick={() => onChange(page + 1)}
        >
          <ChevronRight />
        </IconButton>
      </div>
    </div>
  )
}
