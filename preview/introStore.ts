import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { type FileHandle, open, statfs } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { duplicateTemplate, templateLabel, TEMPLATE_LIMIT, type IntroTemplate } from '../src/shared/introTemplates'

export type IntroClip = {
  id: string
  name: string
  duration: number
  enabled: boolean
  size: number
  unavailable?: true
}

// The public revision changes on every playback edit. Templates share the private file.
// Never treat the user's original filename or any request value as a path.
type Entry = Omit<IntroClip, 'unavailable'> & { asset: string; type: string }
type StoredTemplate = IntroTemplate & { entry: Entry }
const revision = () => randomBytes(16).toString('hex')
const validId = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const validName = (name: unknown) =>
  typeof name === 'string' && !!name.trim() && name.length <= 255 && !/[/\\\u0000-\u001f\u007f]/.test(name)
const validDuration = (n: number) => Number.isFinite(n) && n > 0
const types = ['video/mp4', 'video/x-m4v', 'video/quicktime', 'video/webm']
const maxMetadata = 4096

class IntroProblem extends Error {
  constructor(readonly status: number) {
    super()
  }
}

function fileDescriptor(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) throw Error()
    return { fd, size: stat.size }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function checkedEntry(value: Entry): Entry {
  if (
    !validId(value.id) ||
    !validId(value.asset) ||
    !validName(value.name) ||
    !types.includes(value.type) ||
    !validDuration(value.duration) ||
    typeof value.enabled !== 'boolean' ||
    !Number.isSafeInteger(value.size) ||
    value.size < 12
  )
    throw Error()
  const { id, asset, name, type, duration, enabled, size } = value
  return { id, asset, name, type, duration, enabled, size }
}

function readManifest(path: string): { clip: Entry | null; templates: StoredTemplate[] } {
  if (!lstatSync(path, { throwIfNoEntry: false })) return { clip: null, templates: [] }
  const { fd, size } = fileDescriptor(path)
  try {
    if (size > maxMetadata * (TEMPLATE_LIMIT + 1)) throw Error()
    const value = JSON.parse(readFileSync(fd, 'utf8'))
    // An existing single-clip store needs no migration until a template is saved.
    if (value?.version !== 2) return { clip: value === null ? null : checkedEntry(value), templates: [] }
    if (!Array.isArray(value.templates) || value.templates.length > TEMPLATE_LIMIT) throw Error()
    const templates: StoredTemplate[] = []
    for (const t of value.templates) {
      const label = templateLabel(t.label)
      if (!label || !validId(t.id) || duplicateTemplate(templates, label) || templates.some(x => x.id === t.id))
        throw Error()
      templates.push({ id: t.id, label, entry: checkedEntry(t.entry) })
    }
    return { clip: value.clip === null ? null : checkedEntry(value.clip), templates }
  } finally {
    closeSync(fd)
  }
}

function cleanup(path: string) {
  try {
    unlinkSync(path)
  } catch {
    // A previous file may already be missing or held open by another
    // window. Retry orphan cleanup on the next launch.
  }
}

function rangeOf(range: string | undefined, size: number) {
  if (range === undefined) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end ? { start, end } : null
}

async function serveMedia(req: IncomingMessage, res: ServerResponse, entry: Entry, path: string) {
  const range = rangeOf(req.headers.range, entry.size)
  res.setHeader('Accept-Ranges', 'bytes')
  if (!range) return res.writeHead(416, { 'Content-Range': 'bytes */' + entry.size }).end()
  const { start, end } = range
  const { fd, size } = fileDescriptor(path)
  let stream
  try {
    if (size !== entry.size) throw new IntroProblem(404)
    res.setHeader('Content-Length', end - start + 1)
    res.setHeader('Content-Type', entry.type)
    if (req.headers.range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    res.writeHead(req.headers.range ? 206 : 200)
    if (req.method === 'HEAD') return res.end()
    stream = createReadStream(path, { fd, start, end })
    await pipeline(stream, res)
  } finally {
    // The stream owns its descriptor, even if a seek closed the request.
    if (!stream) closeSync(fd)
  }
}

async function readEdit(req: IncomingMessage) {
  let length = 0
  const buffers: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((length += chunk.length) > maxMetadata) throw new IntroProblem(413)
    buffers.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(buffers).toString('utf8'))
    if (!validId(value?.id) && !(req.url === '/intro/template' && value?.id === 'none')) throw Error()
    return value
  } catch {
    throw new IntroProblem(400)
  }
}

function uploadMetadata(req: IncomingMessage): Entry {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
  if (!types.includes(type)) throw new IntroProblem(415)
  const duration = Number(req.headers['x-evani-duration'])
  const size = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(size) || size < 12) throw new IntroProblem(400)
  let name
  try {
    name = decodeURIComponent(String(req.headers['x-evani-name'] ?? ''))
  } catch {
    throw new IntroProblem(400)
  }
  if (!validName(name) || !validDuration(duration)) throw new IntroProblem(400)
  return { id: revision(), asset: revision(), type, name, size, duration, enabled: true }
}

// The browser has already decoded the first frame. Also check the container
// here so this media endpoint cannot serve arbitrary files under a video MIME.
async function receive(req: IncomingMessage, file: FileHandle, entry: Entry) {
  const header = Buffer.alloc(12)
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (length < header.length) {
      chunk.copy(header, length)
      if (length + chunk.length >= header.length) {
        const valid =
          entry.type === 'video/webm'
            ? header.readUInt32BE() === 0x1a45dfa3
            : /^(ftyp|moov|wide|free|skip|mdat)$/.test(header.toString('latin1', 4, 8))
        if (!valid) throw new IntroProblem(415)
      }
    }
    length += chunk.length
    if (length > entry.size) throw new IntroProblem(400)
    // Await disk backpressure instead of building a multi-gigabyte Buffer.
    await file.writeFile(chunk)
  }
  if (!req.complete || length !== entry.size) throw new IntroProblem(400)
  await file.sync()
}

export function createIntroStore({
  root = join(homedir(), 'Library', 'Application Support', 'Evani Live', 'Intro'),
  isBroadcasting,
}: {
  root?: string
  isBroadcasting: () => boolean
}) {
  const manifest = join(root, 'intro.json')
  const media = (entry: Entry) => join(root, entry.asset + '.media')
  let saved: Entry | null | undefined
  let templates: StoredTemplate[] = []
  let editing = false

  function load() {
    if (saved !== undefined) return saved
    mkdirSync(root, { mode: 0o700, recursive: true })
    const dir = lstatSync(root)
    if (!dir.isDirectory() || (process.getuid && (dir.uid !== process.getuid() || dir.mode & 0o077))) throw Error()
    const store = readManifest(manifest)
    saved = store.clip
    templates = store.templates
    const referenced = new Set(templates.map(t => t.entry.asset + '.media'))
    if (saved) referenced.add(saved.asset + '.media')
    // Only delete our own staged or superseded files, never a user path.
    for (const name of readdirSync(root)) {
      if (/^[a-f0-9]{32}\.(media|tmp)$/.test(name) && !referenced.has(name))
        cleanup(join(root, name))
    }
    return saved
  }

  function current(entry = load()): IntroClip | null {
    if (!entry) return null
    const { id, name, duration, enabled, size } = entry
    const clip = { id, name, duration, enabled, size }
    try {
      const file = fileDescriptor(media(entry))
      closeSync(file.fd)
      if (file.size === size) return clip
    } catch {}
    // Keep the identity so the user can replace, disable or forget a missing
    // video. Never silently start a show without an enabled intro.
    return { ...clip, unavailable: true }
  }

  function commit(next: Entry | null, library = templates) {
    const previous = load()
    const before = templates
    const temporary = join(root, revision() + '.tmp')
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      try {
        writeFileSync(fd, JSON.stringify(library.length ? { version: 2, clip: next, templates: library } : next))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      // An upload may have started before another window went live. There is
      // no await between this check and the atomic publication of the change.
      if (isBroadcasting()) throw new IntroProblem(423)
      renameSync(temporary, manifest)
    } catch (error) {
      cleanup(temporary)
      throw error
    }
    saved = next
    templates = library
    // Do not unlink a clip still in use by another name or the active intro.
    const retained = new Set(library.map(t => t.entry.asset))
    if (next) retained.add(next.asset)
    for (const entry of [previous, ...before.map(t => t.entry)]) {
      if (entry && !retained.has(entry.asset)) cleanup(media(entry))
    }
  }

  async function edit(req: IncomingMessage) {
    const previous = load()
    if (req.url === '/intro/save') {
      if (req.headers['x-evani-previous'] !== (previous?.id ?? 'none')) throw new IntroProblem(409)
      const next = uploadMetadata(req)
      const disk = await statfs(root)
      if (next.size > disk.bavail * disk.bsize) throw new IntroProblem(507)
      const path = media(next)
      const file = await open(path, 'wx', 0o600)
      try {
        try {
          await receive(req, file, next)
        } finally {
          await file.close()
        }
        commit(next)
      } catch (error) {
        cleanup(path)
        throw error
      }
      return
    }
    const change = await readEdit(req)
    if (req.url === '/intro/template') {
      if (change.id !== (previous?.id ?? 'none')) throw new IntroProblem(409)
      if (change.kind === 'saveTemplate') {
        const label = templateLabel(change.label)
        if (!label || templates.length >= TEMPLATE_LIMIT || duplicateTemplate(templates, label))
          throw new IntroProblem(400)
        if (!previous || current(previous)?.unavailable) throw new IntroProblem(404)
        return commit(previous, [...templates, { id: revision(), label, entry: previous }])
      }
      const selected = templates.find(t => t.id === change.templateId)
      if (!selected) throw new IntroProblem(409)
      if (change.kind === 'removeTemplate') return commit(previous, templates.filter(t => t !== selected))
      if (change.kind !== 'useTemplate') throw new IntroProblem(400)
      if (current(selected.entry)?.unavailable) throw new IntroProblem(404)
      // A template changes the video only, never the start-with-intro setting.
      return commit({ ...selected.entry, id: revision(), enabled: previous?.enabled ?? false })
    }
    if (!previous || change.id !== previous.id) throw new IntroProblem(409)
    if (req.url === '/intro/remove') return commit(null)
    if (typeof change.enabled !== 'boolean') throw new IntroProblem(400)
    if (previous.enabled !== change.enabled) commit({ ...previous, enabled: change.enabled, id: revision() })
  }

  async function request(req: IncomingMessage, res: ServerResponse) {
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        // Video elements cannot set the studio POST header. Check Fetch
        // Metadata and the exact random revision instead. Host is checked upstream.
        if (
          req.headers['sec-fetch-site'] !== 'same-origin' ||
          (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
        )
          throw new IntroProblem(403)
        const entry = load()
        if (!entry || req.url !== '/intro/media/' + entry.id) throw new IntroProblem(404)
        return await serveMedia(req, res, entry, media(entry))
      }
      if (req.method !== 'POST') throw new IntroProblem(405)
      if (req.url === '/intro/state') req.resume()
      else {
        if (!['/intro/save', '/intro/remove', '/intro/config', '/intro/template'].includes(req.url ?? '')) throw new IntroProblem(404)
        if (editing || isBroadcasting()) throw new IntroProblem(423)
        editing = true
        try {
          await edit(req)
        } finally {
          editing = false
        }
      }
      const clip = current()
      const list = templates.map(({ id, label, entry }) => ({ id, label, current: entry.asset === saved?.asset }))
      const response = JSON.stringify({ clip, ...(list.length && { templates: list }) })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(response)
    } catch (error) {
      req.resume()
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      const code = (error as NodeJS.ErrnoException)?.code
      const status =
        error instanceof IntroProblem ? error.status : code === 'ENOSPC' ? 507 : code === 'ENOENT' ? 404 : 503
      res.writeHead(status).end()
    }
  }

  return { request, current }
}
