import { createServer, type Server, type Socket, type AddressInfo } from 'node:net'
import { once } from 'node:events'

// Synthetic names and bytes. No code in the production monitor starts this fixture.
export const folder = 'PPSA01547_1700000001'
export const dump = 'prosperocore-1700000001-0x000000ab-eboot.bin.prosperodmp'
export const root = '/user/devlog/system/sce_coredumps.0'
export const path = 'devlog/system/sce_coredumps.0/' + folder + '/' + dump
export const prepare =
  '<118>[CRS][coredump_seq] prepare() pid=0x000000ab, appId=0x00004000, localPid=0x14000, path=' +
  path +
  '\n'
export const kick = '<118>[CRS][coredump_seq] sceApplicationKickCoredump3() : ' + path + '\n'
export const start = '<118>[coredump] start: ' + path + '\n'
export const ready = '<118>[CRS][coredump_seq] minidump.stat : 100 % (finished, 0x00000000)\n'
export const deleted =
  '<118>[CRS] CleanUpCore:DELETE [00000000, devlog/system/sce_coredumps.0/' + folder + '/]\n'
export const signal =
  '# A user thread receives a fatal signal\n# signal: 10 (SIGBUS)\n# proc name: eboot.bin\n# reason: general protection fault\n# /common/lib/libkernel.sprx\n'
export async function ftpServer() {
  const sockets = new Set<Socket>()
  const listeners = new Set<Server>()
  const commands: string[] = []
  const files = new Map<string, Buffer>()
  const opts = {
    present: true,
    root,
    truncate: false,
    unexpectedHost: false,
    hold: false,
    epsv: false,
    deny: false,
    grow: false,
  }
  function track(sock: Socket) {
    sockets.add(sock)
    sock.on('error', () => {})
    sock.once('close', () => sockets.delete(sock))
    return sock
  }
  const server = createServer((socket) => {
    track(socket)
    let buffer = ''
    let data: Promise<Socket> | undefined
    let directory = ''
    const reply = (message: string) => socket.write(message + '\r\n')
    reply('220 FTP simulado, somente testes')
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      buffer += chunk
      let i
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i)
        buffer = buffer.slice(i + 2)
        commands.push(line)
        const [cmd, arg] = line.split(' ')
        switch (cmd) {
          case 'USER':
            reply('331 Login')
            break
          case 'PASS':
            reply(opts.deny ? '530 Anonymous disabled' : '230 Logged in')
            break
          case 'TYPE':
            reply('200 OK')
            break
          case 'CWD':
            if (arg === opts.root || (arg === opts.root + '/' + folder && opts.present)) {
              directory = arg
              reply('250 OK')
            } else reply('550 No such file or directory')
            break
          case 'SIZE':
            if (opts.hold) break
            reply(
              opts.present && directory === opts.root + '/' + folder && files.has(arg)
                ? '213 ' + files.get(arg)!.length
                : '550 File unavailable',
            )
            break
          case 'EPSV':
          case 'PASV': {
            if (cmd === 'EPSV' && !opts.epsv) {
              reply('502 Not implemented')
              break
            }
            const listener = createServer()
            listeners.add(listener)
            listener.on('close', () => listeners.delete(listener))
            listener.listen(0, '127.0.0.1', () => {
              const p = (listener.address() as AddressInfo).port
              const host = opts.unexpectedHost ? '192,0,2,10' : '127,0,0,1'
              if (cmd === 'EPSV') reply('229 Entering Extended Passive Mode (|||' + p + '|)')
              else
                reply(
                  '227 Entering Passive Mode (' + host + ',' + Math.floor(p / 256) + ',' + (p % 256) + ')',
                )
            })
            data = new Promise((resolve) =>
              listener.once('connection', (s) => {
                listener.close()
                resolve(track(s))
              }),
            )
            break
          }
          case 'RETR': {
            if (opts.grow && arg === dump) {
              files.set(dump, Buffer.alloc(70000, 0x4a))
              opts.grow = false
            }
            const bytes = files.get(arg)
            if (!bytes || !data || !opts.present) {
              reply('550 No file')
              break
            }
            reply('150 Opening data connection')
            void data.then((s) =>
              s.end(opts.truncate ? bytes.subarray(0, Math.floor(bytes.length / 2)) : bytes, () =>
                reply('226 Transfer complete'),
              ),
            )
            break
          }
          case 'QUIT':
            socket.end('221 Goodbye\r\n')
            break
          default:
            reply('500 Unknown command')
        }
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    commands,
    opts,
    files,
    async close() {
      for (const s of sockets) s.destroy()
      for (const l of listeners) l.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
