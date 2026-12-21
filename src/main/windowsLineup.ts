import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { agendaFromText, type ProducerAgenda } from '../shared/liveProducer'
import { validateLineup, type LineupRequest, type LineupResult, type LineupSegment } from '../shared/windowsLineup'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const filename = (dir: string, projectId: string, planId?: string) =>
  path.join(dir, 'agendas', digest(JSON.stringify([projectId, planId])) + '.json')
const rows = ({ topics, links }: Pick<ProducerAgenda, 'topics' | 'links'>): LineupSegment[] =>
  topics.map((topic, i) => ({ topic, ...(links?.[i] && { link: links[i] }), target: '@keep' }))

// A new playlist replaces an agenda drafted only in Dynamic. After a
// deliberate off-air save, the dedicated lineup owns its order and scripts.
function read(file: string, playlist?: string) {
  const folder = fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })
  if (!folder) return
  if (!folder.isDirectory()) throw Error()
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw Error()
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!/^[a-f0-9]{64}$/.test(data?.seed)) throw Error()
  if (data.curated !== true && playlist !== undefined && data.seed !== digest(playlist)) return
  if (
    data.segments === undefined &&
    (!Array.isArray(data.topics) ||
      (data.links !== undefined && (!Array.isArray(data.links) || data.links.length !== data.topics.length)))
  )
    throw Error()
  const draft = data.segments === undefined ? rows(data) : data.segments
  const parsed = validateLineup(draft)
  if (!parsed.ok) throw Error()
  return { segments: parsed.segments, curated: data.curated === true }
}

export function loadWindowsLineup(dir: string, projectId: string, planId?: string, playlist?: string) {
  try {
    const saved = read(filename(dir, projectId, planId), playlist)
    return saved && { segments: saved.segments }
  } catch {
    // A bad or unreadable local file must never break the live controls.
    return undefined
  }
}

function write(file: string, playlist: string, segments: LineupSegment[], curated: boolean) {
  const folder = path.dirname(file)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!fs.lstatSync(folder).isDirectory()) throw Error()
  const temp = path.join(folder, randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temp, JSON.stringify({ seed: digest(playlist), segments, curated }), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

export function saveLiveAgenda(
  dir: string,
  projectId: string,
  planId: string | undefined,
  playlist: string,
  agenda: ProducerAgenda,
) {
  const file = filename(dir, projectId, planId)
  const saved = read(file, playlist)
  const prior = saved?.segments ?? []
  // A reordered duplicate is matched once, by both its topic and link. A
  // new topic must not inherit another topic's script or shot intention.
  const next = rows(agenda).map((row) => {
    const match = prior.findIndex((old) => old.topic === row.topic && old.link === row.link)
    return match < 0 ? row : prior.splice(match, 1)[0]
  })
  const parsed = validateLineup(next)
  if (!parsed.ok) throw Error()
  write(file, playlist, parsed.segments, !!saved?.curated)
}

export function configureWindowsLineup(
  dir: string,
  projectId: string,
  playlistFor: (id: string) => string | undefined,
  canPrepare: () => boolean,
) {
  return (raw: unknown): LineupResult => {
    if (!canPrepare()) return { ok: false, error: 'Edit your lineup in the Windows studio before streaming.' }
    const request = raw as LineupRequest
    if (
      (request?.op !== 'load' && request?.op !== 'save') ||
      (request.planId !== undefined && (typeof request.planId !== 'string' || !request.planId.trim()))
    )
      return { ok: false, error: 'Choose a lineup to edit.' }
    const id = request.planId
    const playlist = id === undefined ? '' : playlistFor(id)
    if (playlist === undefined)
      return { ok: false, error: 'This planned stream is no longer available. Choose another show.' }
    const file = filename(dir, projectId, id)
    const result = (segments: LineupSegment[]) => ({
      ok: true as const,
      segments,
      revision: digest(JSON.stringify([projectId, id, playlist, segments])),
    })
    try {
      const current = result(read(file, playlist)?.segments ?? rows(agendaFromText(playlist)))
      if (request.op === 'load') return current
      if (request.revision !== current.revision)
        return { ok: false, error: 'This lineup changed. Reload it before saving.' }
      const parsed = validateLineup(request.segments)
      if (!parsed.ok) return parsed
      write(file, playlist, parsed.segments, true)
      return result(parsed.segments)
    } catch {
      return { ok: false, error: 'Could not open or save this private lineup. Check local storage.' }
    }
  }
}
