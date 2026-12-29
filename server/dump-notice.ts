// Only recognize messages emitted by the console's crash report service.
// No FTP command or arbitrary remote path ever comes from a log.
export const dumpRoots = ['/user/devlog/system/sce_coredumps.0', '/devlog/system/sce_coredumps.0']
export interface DumpPath {
  type: 'path'
  folder: string
  file: string
  title: string
  process: string
  pid: number
}
export type DumpNotice = DumpPath | { type: 'finished' } | { type: 'removed'; folder: string }
export type DumpEvent =
  (DumpPath & { sessionId: number; incidentId: number; ts: number }) | Exclude<DumpNotice, DumpPath>

const location =
  /^\/?(?:user\/)?devlog\/system\/sce_coredumps\.0\/(((?:PPSA|CUSA|NPXS)\d{5})_(\d{1,16}))\/(prosperocore-\3-0x([a-fA-F0-9]{1,8})-([a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}\.(?:bin|elf|self))\.prosperodmp)$/
const prefix =
  /^(?:\[CRS\]\[coredump_seq\]\s+(?:prepare\(\)\s+[^\/\r\n]*\bpath=|sceApplicationKickCoredump3\(\)\s*:\s*)|\[coredump\]\s+start:\s*)/
export function parseDumpNotice(text: string): DumpNotice | undefined {
  if (text.length > 1024 || (!text.includes('coredump') && !text.includes('CleanUpCore'))) return
  const line = text.replace(/^(?:<\d{1,3}>)?\s*/, '').trimEnd()
  if (/[\x00-\x1f\x7f]/.test(line)) return
  if (/^\[CRS\]\[coredump_seq\]\s+minidump\.stat\s*:\s*100\s*%\s*\(finished,\s*0x0+\)$/.test(line))
    return { type: 'finished' }
  const removed = line.match(
    /^\[CRS\]\s+CleanUpCore:DELETE\s+\[0+,\s*\/?(?:user\/)?devlog\/system\/sce_coredumps\.0\/((?:PPSA|CUSA|NPXS)\d{5}_\d{1,16})\/?\]$/,
  )
  if (removed) return { type: 'removed', folder: removed[1] }
  const header = prefix.exec(line)
  if (!header) return
  const match = location.exec(line.slice(header[0].length))
  if (!match || match[6].includes('..')) return
  const [, folder, title, , file, pid, process] = match
  return { type: 'path', folder, title, file, process, pid: parseInt(pid, 16) }
}
