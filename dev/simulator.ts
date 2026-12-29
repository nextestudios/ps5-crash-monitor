import { createServer, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'

// Development-only transport. Nothing under server/ imports this directory.
export async function simulator(port = 0) {
  const clients = new Set<Socket>()
  let received = 0
  const server = createServer((socket) => {
    socket.setNoDelay(true)
    clients.add(socket)
    socket.on('data', (chunk) => {
      received += chunk.length
    })
    socket.on('error', () => {})
    socket.once('close', () => clients.delete(socket))
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const send = async (data: string | Buffer) => {
    await Promise.all(
      [...clients].map(async (socket) => {
        if (!socket.destroyed && socket.writable && !socket.write(data)) await once(socket, 'drain')
      }),
    )
  }
  const drop = (reset = false) => {
    for (const socket of clients) {
      if (reset) socket.resetAndDestroy()
      else socket.end()
    }
  }
  return {
    clients,
    port: (server.address() as AddressInfo).port,
    send,
    drop,
    get received() {
      return received
    },
    async burst(n: number) {
      for (let start = 1; start <= n; start += 1000) {
        const rows = []
        for (let j = start; j <= Math.min(start + 999, n); j++)
          rows.push('[LAB] kernel: registro de carga ' + j + ' — observação UTF-8\n')
        await send(rows.join(''))
      }
    },
    async close() {
      for (const socket of clients) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
