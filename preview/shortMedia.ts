import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { extname, isAbsolute } from 'node:path'

const maxBytes = 256 * 1024 * 1024
const invalid = 'Choose a vertical MP4 up to 180 seconds long.'
const unreadable = 'Choose a readable MP4 on this Mac, up to 256 MiB. Select the actual file instead of a link.'

// Parse only known ISO BMFF containers. Never search arbitrary payloads for
// box names, or let a size field reach outside its immediate parent.
function boxes(data: Buffer) {
  const found = new Map<string, Buffer[]>()
  let offset = 0,
    count = 0
  while (offset < data.length) {
    if (++count > 4096 || data.length - offset < 8) throw Error()
    let size = data.readUInt32BE(offset)
    const type = data.toString('latin1', offset + 4, offset + 8)
    const header = size === 1 ? 16 : 8
    if (size === 1) size = Number(data.readBigUInt64BE(offset + 8))
    else if (size === 0) size = data.length - offset
    if (size < header || size > data.length - offset) throw Error()
    const group = found.get(type) ?? []
    group.push(data.subarray(offset + header, offset + size))
    found.set(type, group)
    offset += size
  }
  return found
}

function single(group: Map<string, Buffer[]>, key: string) {
  const items = group.get(key)
  if (items?.length !== 1) throw Error()
  return items[0]
}

function portrait(track: Buffer) {
  // Version 1 expands the creation, modification and duration fields.
  const dimensions = track[0] === 1 ? 88 : 76
  if (track[0] !== 0 && track[0] !== 1) return false
  const width = track.readUInt32BE(dimensions),
    height = track.readUInt32BE(dimensions + 4)
  if (!width || !height) return false
  // The track transform can rotate a phone recording by a quarter turn.
  const matrix = dimensions - 36
  const [a, b, c, d] = [0, 4, 12, 16].map((i) => track.readInt32BE(matrix + i))
  if (!b && !c && Math.abs(a) === 65536 && Math.abs(d) === 65536) return height > width
  return !a && !d && Math.abs(b) === 65536 && Math.abs(c) === 65536 && width > height
}

// This checks the container and presentation metadata, not codec decodability.
function validate(bytes: Buffer) {
  const top = boxes(bytes)
  if (single(top, 'ftyp').length < 8 || !top.get('mdat')?.some((box) => box.length > 0)) throw Error()
  const movie = boxes(single(top, 'moov'))
  const header = single(movie, 'mvhd')
  if (header[0] !== 0 && header[0] !== 1) throw Error()
  const long = header[0] === 1
  const scale = header.readUInt32BE(long ? 20 : 12)
  const duration = long ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16)
  if (!scale || !duration || duration > 180 * scale) throw Error()
  let video = false
  for (const raw of movie.get('trak') ?? []) {
    const track = boxes(raw)
    const handler = single(boxes(single(track, 'mdia')), 'hdlr')
    if (handler.toString('latin1', 8, 12) !== 'vide') continue
    if (video || !portrait(single(track, 'tkhd'))) throw Error()
    video = true
  }
  if (!video) throw Error()
}

export function readShort(path: string): Buffer {
  let bytes: Buffer
  try {
    if (typeof path !== 'string' || !isAbsolute(path) || extname(path).toLowerCase() !== '.mp4') throw Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const file = fstatSync(fd)
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        !process.getuid ||
        file.uid !== process.getuid() ||
        file.size <= 0 ||
        file.size > maxBytes
      )
        throw Error()
      // Cap the read even if another process is still writing the movie.
      bytes = Buffer.allocUnsafe(file.size)
      let offset = 0
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, null)
        if (!n) throw Error()
        offset += n
      }
      const after = fstatSync(fd)
      if (after.size !== file.size || after.ctimeMs !== file.ctimeMs || after.mtimeMs !== file.mtimeMs) throw Error()
    } finally {
      closeSync(fd)
    }
  } catch {
    throw Error(unreadable)
  }
  try {
    validate(bytes)
    return bytes
  } catch {
    throw Error(invalid)
  }
}
