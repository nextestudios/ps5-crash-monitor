import { useMonitor, useQuery } from '@/lib/data'
import type { Session } from '../../shared/model'
import { Loading } from '@/components/common'
import { LogViewer } from '@/components/LogViewer'
import { idLabel, moment } from '@/lib/utils'
import { ArrowLeft } from 'lucide-react'

export default function Logs({ id }: { id?: number }) {
  const { status: s, revision } = useMonitor()
  const { value, error } = useQuery<Session>(id ? 'sessions/' + id : null, revision)
  if (id && !value) return <Loading error={error} />
  const session = value?.id === s.session?.id ? s.session : (value ?? s.session)
  return (
    <div className="page">
      {id && (
        <a className="back" href={'#/sessoes/' + id}>
          <ArrowLeft />
          Voltar à sessão {idLabel(id)}
        </a>
      )}
      <LogViewer
        key={session?.id}
        sessionId={session?.id ?? 0}
        total={session?.total ?? 0}
        live={!!session && session.end === null}
        label={
          session
            ? 'Sessão ' +
              idLabel(session.id) +
              (session.fileName
                ? ' · ' + session.fileName
                : session.end
                  ? ' · ' + moment(session.start)
                  : '')
            : 'Aguardando conexão'
        }
      />
    </div>
  )
}
