import { useState } from 'react'
import { Flag } from 'lucide-react'
import type { Incident, LogPage, Session } from '../../shared/model'
import { useDebounced, useQuery, useMonitor, api } from '@/lib/data'
import { go, idLabel, message, number } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog'
import { Button } from './ui/button'

export function MarkDialog({
  sessionId,
  seq,
  close,
}: {
  sessionId: number
  seq?: number
  close: () => void
}) {
  const { toast } = useMonitor()
  const [input, set] = useState(seq ? String(seq) : '')
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const { value: session } = useQuery<Session>('sessions/' + sessionId)
  const chosen = useDebounced(Number(input), 150)
  const valid = Number.isInteger(chosen) && chosen > 0 && chosen <= (session?.total ?? 0)
  const { value } = useQuery<LogPage>(
    valid ? 'logs?sessionId=' + sessionId + '&minSeq=' + chosen + '&maxSeq=' + chosen : null,
  )
  const line = value?.rows[0]
  async function save() {
    if (!line) return
    working(true)
    try {
      const item = await api<Incident>('sessions/' + sessionId + '/mark', { seq: line.seq })
      close()
      go('incidentes/' + item.id)
      toast('Marcação preservada no incidente ' + idLabel(item.id) + '.')
    } catch (e) {
      fail(message(e))
      working(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Marcar crash na sessão {idLabel(sessionId)}</DialogTitle>
          <DialogDescription>
            Escolha a linha mais próxima do fechamento. A marcação usa o histórico desta sessão e mantém a
            coleta ao vivo independente.
          </DialogDescription>
        </DialogHeader>
        <div className="fields inline-fields">
          <label className="both">
            Linha de referência (1 a {number(session?.total ?? 0)})
            <input
              type="number"
              min={1}
              max={session?.total ?? 1}
              value={input}
              onChange={(e) => set(e.target.value)}
              placeholder="Número da linha"
            />
          </label>
          {session?.total === 0 && <div className="both hint">Esta sessão não contém registros.</div>}
          {line && (
            <code className="both max-h-36 overflow-auto rounded-md bg-black/20 p-3 text-xs whitespace-pre-wrap">
              {line.text || 'Linha vazia'}
            </code>
          )}
          {error && <span className="both red">{error}</span>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancelar
          </Button>
          <Button disabled={!line || Number(input) !== chosen || busy} onClick={save}>
            <Flag />
            Marcar nesta linha
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
