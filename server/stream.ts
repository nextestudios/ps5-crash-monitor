import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import { PRE_MS } from '../shared/model.js'

export const MiB = 1024 * 1024
export const maxLine = 256 * 1024
export interface Frame {
  text: string
  partial: boolean
  end: number
  ts: number
}

// Byte offsets refer to the concatenation of the original files. UTF-8 is decoded
// only after assembling a full frame, including across file or packet boundaries.
export class Framer {
  private parts: Buffer[] = []
  private length = 0
  private continued = false
  private cursor: number
  private last = 0
  constructor(cursor = 0) {
    this.cursor = cursor
  }

  push(chunk: Buffer, ts: number, emit: (frame: Frame) => void) {
    this.last = ts
    let pos = 0
    while (pos < chunk.length) {
      const lf = chunk.indexOf(10, pos)
      const end = lf < 0 ? chunk.length : lf
      const count = Math.min(end - pos, maxLine - this.length)
      if (count) {
        this.parts.push(chunk.subarray(pos, pos + count))
        this.length += count
        pos += count
      }
      if (pos === lf) {
        this.finish(true, false, emit)
        pos++
      } else if (this.length === maxLine && pos < chunk.length) {
        this.finish(false, true, emit)
      }
    }
  }

  private finish(lf: boolean, split: boolean, emit: (frame: Frame) => void) {
    const bytes = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.length)
    let stop = bytes.length
    if (split) {
      let k = stop - 1
      while (k > stop - 4 && (bytes[k] & 0xc0) === 0x80) k--
      const need = bytes[k] >= 240 ? 4 : bytes[k] >= 224 ? 3 : bytes[k] >= 192 ? 2 : 1
      if (stop - k < need) stop = k
    }
    const len = lf && bytes[stop - 1] === 13 ? stop - 1 : stop
    this.cursor += stop + Number(lf)
    const frame = {
      text: bytes.toString('utf8', 0, len),
      partial: !lf || this.continued,
      end: this.cursor,
      ts: this.last,
    }
    this.continued = split
    this.length = bytes.length - stop
    this.parts = this.length ? [bytes.subarray(stop)] : []
    emit(frame)
  }
  flush(emit: (frame: Frame) => void) {
    if (this.length) this.finish(false, false, emit)
    this.continued = false
  }
}

// 122 buckets cover both partial edge seconds. Each slot references durable
// SQLite records, so even a burst cannot evict the preceding two minutes.
export class RecentWindow {
  private slots: { second: number; first: number; last: number }[] = new Array(PRE_MS / 1000 + 2)
  add(id: number, ts: number) {
    const second = Math.floor(ts / 1000)
    const index = second % this.slots.length
    const slot = this.slots[index]
    if (slot?.second === second) slot.last = id
    else this.slots[index] = { second, first: id, last: id }
  }
  lowerBound(ts: number) {
    const cutoff = Math.floor((ts - PRE_MS) / 1000)
    let first: number | undefined
    for (const slot of this.slots) {
      if (slot && slot.second >= cutoff && (first === undefined || slot.first < first)) first = slot.first
    }
    return first
  }
}

export class RawFiles {
  private fd: number | undefined
  private index = 0
  private size = 0
  private dirty = false
  total = 0
  constructor(
    readonly dir: string,
    public limit: number,
  ) {
    mkdirSync(dir, { recursive: true })
  }
  append(data: Buffer) {
    let off = 0
    while (off < data.length) {
      if (this.fd === undefined || this.size >= this.limit) {
        this.close()
        const name = String(++this.index).padStart(8, '0') + '.log'
        this.fd = openSync(join(this.dir, name), 'wx')
        this.size = 0
      }
      const written = writeSync(this.fd, data, off, Math.min(this.limit - this.size, data.length - off))
      if (!written) throw new Error('Falha de escrita no arquivo bruto.')
      this.dirty = true
      off += written
      this.size += written
      this.total += written
    }
  }
  sync() {
    if (this.fd !== undefined && this.dirty) {
      fsyncSync(this.fd)
      this.dirty = false
    }
  }
  close() {
    if (this.fd !== undefined) {
      try {
        this.sync()
      } finally {
        closeSync(this.fd)
        this.fd = undefined
      }
    }
  }
  static *tail(dir: string, cursor: number) {
    if (!existsSync(dir)) return
    for (const part of readdirSync(dir)
      .filter((f) => /^\d{8}\.log$/.test(f))
      .sort()) {
      const path = join(dir, part)
      const stat = statSync(path)
      if (cursor >= stat.size) {
        cursor -= stat.size
        continue
      }
      const fd = openSync(path, 'r')
      try {
        while (cursor < stat.size) {
          const b = Buffer.allocUnsafe(Math.min(65536, stat.size - cursor))
          const read = readSync(fd, b, 0, b.length, cursor)
          if (!read) throw new Error('Arquivo bruto incompleto.')
          yield { bytes: b.subarray(0, read), modified: Math.floor(stat.mtimeMs) }
          cursor += read
        }
      } finally {
        closeSync(fd)
      }
      cursor = 0
    }
    if (cursor > 0) throw new Error('Faltam bytes no arquivo bruto da sessão.')
  }
}
