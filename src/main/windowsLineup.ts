import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { agendaFromText, type ProducerAgenda } from '../shared/liveProducer'
import { cleanPlan, newShowId, PLANS_MAX, type PlannedStream } from '../shared/liveShow'
import {
  validateLineup,
  validateLineupShow,
  type LineupRequest,
  type LineupResult,
  type LineupSegment,
  type LineupShow,
} from '../shared/windowsLineup'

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
  const draftShow = data.show === undefined ? undefined : validateLineupShow(data.show)
  if (draftShow && (!draftShow.ok || draftShow.show.at !== undefined)) throw Error()
  return { segments: parsed.segments, curated: data.curated === true, show: draftShow?.show }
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

function writeFile(file: string, text: string) {
  const folder = path.dirname(file)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!fs.lstatSync(folder).isDirectory()) throw Error()
  const temp = path.join(folder, randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

// Undated drafts live only in this private file. A dated show's title,
// description and start time always come from the Planner's own record.
function write(file: string, playlist: string, segments: LineupSegment[], curated: boolean, show?: LineupShow) {
  writeFile(file, JSON.stringify({ seed: digest(playlist), segments, curated, show }))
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
  write(file, playlist, parsed.segments, !!saved?.curated, saved?.show)
}

type LocalPlanner = {
  plans: () => readonly PlannedStream[]
  // Synchronous local commit. Throw on storage failure before publishing
  // any change to the editor. Scheduling is a separate, reviewed action.
  save: (plan: PlannedStream) => void
}

export function configureWindowsLineup(
  dir: string,
  projectId: string,
  planner: LocalPlanner,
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
    try {
      const plans = planner.plans()
      const plan = plans.find((p) => p.id === request.planId)
      if (request.planId !== undefined && !plan)
        return { ok: false, error: 'This planned stream is no longer available. Choose another show.' }
      const file = filename(dir, projectId, plan?.id)
      const playlist = plan?.playlist ?? ''
      const saved = read(file, playlist)
      const result = (segments: LineupSegment[], row?: PlannedStream, draft?: LineupShow) => {
        const show = row
          ? { title: row.title, description: row.description, at: row.at }
          : (draft ?? { title: '', description: '' })
        // Include plan membership for an unplanned draft so a repeated
        // first save cannot create another dated plan after a lost reply.
        const version = row ?? plans.map((p) => p.id).sort()
        return {
          ok: true as const,
          segments,
          show,
          ...(row && { plan: row, planId: row.id }),
          revision: digest(JSON.stringify([projectId, version, show, segments])),
        }
      }
      const current = result(saved?.segments ?? rows(agendaFromText(playlist)), plan, saved?.show)
      if (request.op === 'load') return current
      if (request.revision !== current.revision)
        return { ok: false, error: 'This lineup or plan changed. Reload it before saving.' }
      const parsed = validateLineup(request.segments)
      if (!parsed.ok) return parsed
      const { segments } = parsed
      if (request.show === undefined) {
        write(file, playlist, segments, true, saved?.show)
        return result(segments, plan, saved?.show)
      }
      const checked = validateLineupShow(request.show, !!plan)
      if (!checked.ok) return checked
      const { show } = checked
      if (show.at === undefined) {
        write(file, playlist, segments, true, show)
        return result(segments, undefined, show)
      }
      if (!plan && plans.length >= PLANS_MAX)
        return { ok: false, error: 'The Planner is full. Remove an old plan before creating another.' }
      if (!plan && plans.some((row) => row.at === show.at && row.title === show.title))
        return { ok: false, error: 'That stream already exists. Open its lineup in the Planner.' }
      const id =
        plan?.id ??
        newShowId(
          plans.map((p) => p.id),
          'plan',
        )
      // Only the three checked fields can update an existing plan. Its
      // YouTube link, sent snapshot, artwork and other settings are kept.
      const next = cleanPlan({ ...plan, id, ...show })
      if (!next) return { ok: false, error: 'Check the title, date and time.' }
      const target = filename(dir, projectId, id)
      if (!plan && fs.lstatSync(target, { throwIfNoEntry: false })) throw Error()
      const changed = !plan || plan.title !== next.title || plan.description !== next.description || plan.at !== next.at
      const before = changed && plan && fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined
      write(target, next.playlist, segments, true)
      if (changed) {
        try {
          planner.save(next)
        } catch (error) {
          if (before === undefined) fs.rmSync(target, { force: true })
          else writeFile(target, before)
          throw error
        }
      }
      return result(segments, next)
    } catch {
      return { ok: false, error: 'Could not open or save this private lineup. Check local storage.' }
    }
  }
}
