import { createHash, randomInt, randomUUID } from 'node:crypto'
import { mkdirSync, lstatSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { YT_API, listUpcomingCalendar, type YtClient } from '../src/main/youtubeLiveCore'
import { reviewedListing, type StreamListing } from '../src/shared/liveSeo'
import type { CalendarShort } from './calendarTypes'
import { shortHistory } from './shortHistory'
import { readShort } from './shortMedia'
import { uploadShort, ShortUploadError } from './youtubeShorts'

const minute = 60_000
const minGap = 18 * 60 * minute
const maxGap = 24 * 60 * minute
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export class ShortProblem extends Error {}
type Plan = CalendarShort & StreamListing & { path: string; videoId?: string }
type Command = {
  action: 'planShort' | 'scheduleShort' | 'removeShort'
  path?: string
  id?: string
  start?: string
  madeForKids?: boolean
  confirm?: string
  accountRevision: string
  fields?: StreamListing
}
const time = (e: { start: string }) => Date.parse(e.start)
const nearLive = (t: number, live: number[]) => live.some((start) => Math.abs(t - start) < 2 * 60 * minute)

// Draw once in elapsed minutes so the interval also holds across daylight saving.
// A new batch starts in the next local 18:00 slot when there is no recent release.
export function nextShortTime(now: number, releases: number[], live: number[], pick = (n: number) => randomInt(n)) {
  const earliest = now + 15 * minute
  const previous = Math.max(...releases.filter((t) => t >= earliest - maxGap))
  if (Number.isFinite(previous)) {
    const slots: number[] = []
    for (
      let t = Math.ceil(Math.max(previous + minGap, earliest) / minute) * minute;
      t <= previous + maxGap;
      t += minute
    ) {
      if (!nearLive(t, live)) slots.push(t)
    }
    if (!slots.length) throw new ShortProblem('No open time in the 18–24 hour window. Review nearby live events.')
    return slots[pick(slots.length)]
  }
  const first = new Date(earliest)
  first.setHours(18, 0, 0, 0)
  if (first.getTime() < earliest) first.setDate(first.getDate() + 1)
  for (let i = 0; i < 24; i++) {
    if (!nearLive(first.getTime(), live)) return first.getTime()
    first.setHours(first.getHours() + 1)
  }
  throw new ShortProblem('No open release time. Review nearby live events.')
}
const visible = (p: Plan): CalendarShort => ({
  id: p.id,
  start: p.start,
  title: p.title,
  status: p.status,
  ...(p.videoId && { watchUrl: 'https://www.youtube.com/shorts/' + p.videoId }),
})

export function createShortSchedule(root = join(homedir(), 'Library', 'Application Support', 'Evani Live', 'Shorts')) {
  const file = (channel: string) => join(root, hash(channel) + '.json')
  const active = new Set<string>()
  function read(channel: string): Plan[] {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const dir = lstatSync(root)
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077) throw Error()
    const stat = lstatSync(file(channel), { throwIfNoEntry: false })
    if (!stat) return []
    if (!stat.isFile() || stat.uid !== dir.uid || stat.mode & 0o077 || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
      throw Error()
    const data = JSON.parse(readFileSync(file(channel), 'utf8'))
    if (data?.v !== 1 || data.channel !== channel || !Array.isArray(data.plans)) throw Error()
    const ids = new Set()
    for (const p of data.plans as Plan[]) {
      if (
        !p ||
        !reviewedListing(p) ||
        typeof p.path !== 'string' ||
        !/^([a-f0-9]{64})$/.test(p.id) ||
        ids.has(p.id) ||
        !['planned', 'scheduled', 'uploading', 'review', 'published'].includes(p.status) ||
        new Date(p.start).toISOString() !== p.start ||
        (p.videoId !== undefined && !/^[\w-]{11}$/.test(p.videoId))
      )
        throw Error()
      if (p.status === 'uploading' && !active.has(p.id)) p.status = 'review'
      ids.add(p.id)
    }
    return data.plans
  }
  function save(channel: string, plans: Plan[]) {
    const temp = file(channel) + '.' + randomUUID()
    const bytes = JSON.stringify({ v: 1, channel, plans })
    if (Buffer.byteLength(bytes) > 8 * 1024 * 1024) throw Error()
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    try {
      renameSync(temp, file(channel))
    } catch (e) {
      unlinkSync(temp)
      throw e
    }
  }
  function media(path: string) {
    try {
      return readShort(path)
    } catch {
      throw new ShortProblem('Choose a local portrait MP4, up to 180 seconds and 256 MiB.')
    }
  }
  async function run(value: unknown, client: YtClient, channel: string, current: () => void) {
    const input = value as Command
    const plans = read(channel)
    current()
    const item = plans.find((p) => p.id === input.id)
    if (input.action === 'removeShort') {
      if (!item || item.status !== 'planned' || input.start !== item.start)
        throw new ShortProblem('Only a matching local plan can be removed.')
      save(
        channel,
        plans.filter((p) => p !== item),
      )
      return { removed: true }
    }
    const adding = input.action === 'planShort'
    const fields = reviewedListing(input.fields)
    if (adding) {
      if (!fields || typeof input.path !== 'string')
        throw new ShortProblem('Provide the Short file, title, description and tags.')
    } else if (
      input.action !== 'scheduleShort' ||
      input.confirm !== 'SCHEDULE_SHORT' ||
      typeof input.madeForKids !== 'boolean' ||
      !item ||
      input.start !== item.start ||
      item.status !== 'planned'
    ) {
      throw new ShortProblem('Review the saved Short, exact release time and audience before scheduling.')
    }
    const bytes = media(adding ? input.path! : item!.path)
    const digest = hash(bytes)
    if (adding) {
      const existing = plans.find((p) => p.id === digest)
      if (existing) return { short: visible(existing), existing: true }
    } else if (digest !== item!.id) throw new ShortProblem('The MP4 changed. Review it and make a new plan.')
    let history: Awaited<ReturnType<typeof shortHistory>>
    let live: number[]
    try {
      history = await shortHistory(client, channel, current)
      current()
      const broadcasts = await listUpcomingCalendar(client)
      current()
      live = broadcasts.map((b) => Date.parse(b.scheduledStart ?? '')).filter(Number.isFinite)
    } catch {
      throw new ShortProblem('Could not verify the connected channel’s release calendar. Nothing was uploaded.')
    }
    const others = plans.filter((p) => p.id !== digest)
    const releases = [...others, ...history]
    const title = (adding ? fields!.title : item!.title).toLowerCase()
    if (releases.some((p) => p.title.trim().toLowerCase() === title))
      throw new ShortProblem('A release with that title already exists. Review the calendar.')
    if (adding) {
      const start = new Date(nextShortTime(Date.now(), releases.map(time), live)).toISOString()
      const plan: Plan = { ...fields!, path: input.path!, start, id: digest, status: 'planned' }
      save(channel, [...plans, plan])
      return { short: visible(plan) }
    }
    const plan = item!
    const at = time(plan)
    if (at < Date.now() + 10 * minute || nearLive(at, live) || releases.some((p) => Math.abs(time(p) - at) < minGap)) {
      throw new ShortProblem(
        'The release time is too close to another upload, a live event or the current time. Replan this Short.',
      )
    }
    if (others.some((p) => time(p) < at && p.status === 'planned'))
      throw new ShortProblem('Schedule the earlier Short first so the release order stays intact.')
    current()
    plan.status = 'uploading'
    active.add(digest)
    try {
      save(channel, plans)
      const result = await uploadShort(
        client,
        channel,
        { ...plan, madeForKids: input.madeForKids! },
        bytes,
        current,
        (id) => {
          plan.videoId = id
          save(channel, plans)
        },
      )
      plan.videoId = result.id
      plan.status = 'scheduled'
      save(channel, plans)
      return { short: visible(plan) }
    } catch (e) {
      plan.status = e instanceof ShortUploadError && !e.uncertain && !plan.videoId ? 'planned' : 'review'
      save(channel, plans)
      throw new ShortProblem(e instanceof ShortUploadError ? e.message : 'Check YouTube Studio before trying again.')
    } finally {
      active.delete(digest)
    }
  }

  // Reconcile publication with YouTube when the calendar is opened. Re-read
  // before saving so a concurrent plan or upload is never overwritten.
  async function list(channel: string, client: YtClient, current: () => void) {
    if (!channel) return []
    const plans = read(channel)
    const ids = plans.filter((p) => p.status === 'scheduled' && p.videoId).map((p) => p.videoId!)
    if (!ids.length) return plans.map(visible)
    current()
    const token = await client.token?.()
    if (!token || client.apiKey) throw Error()
    const updates = new Map<string, Pick<Plan, 'start' | 'status'>>()
    for (let i = 0; i < ids.length; i += 50) {
      current()
      const batch = ids.slice(i, i + 50)
      const query = new URLSearchParams({
        part: 'snippet,status',
        id: batch.join(','),
        fields: 'items(id,snippet(channelId,publishedAt),status(privacyStatus,publishAt,uploadStatus))',
      })
      const response = await (client.fetch ?? fetch)(YT_API + '/videos?' + query, {
        headers: { Authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw Error()
      const { items } = await response.json()
      if (!Array.isArray(items)) throw Error()
      for (const v of items) {
        if (!batch.includes(v?.id) || v.snippet?.channelId !== channel) throw Error()
        const status = v.status
        if (!['uploaded', 'processed'].includes(status?.uploadStatus)) continue
        const published = status.privacyStatus === 'public'
        if (!published && status.privacyStatus !== 'private') continue
        const at = Date.parse(published ? v.snippet.publishedAt : status.publishAt)
        if (!Number.isFinite(at) || (!published && at < Date.now() - 5 * minute)) continue
        updates.set(v.id, { start: new Date(at).toISOString(), status: published ? 'published' : 'scheduled' })
      }
    }
    current()
    const latest = read(channel)
    let changed = false
    for (const p of latest) {
      if (p.status !== 'scheduled' || !p.videoId || !ids.includes(p.videoId)) continue
      const update = updates.get(p.videoId) ?? { status: 'review', start: p.start }
      if (update.status !== p.status || update.start !== p.start) {
        Object.assign(p, update)
        changed = true
      }
    }
    if (changed) save(channel, latest)
    return latest.map(visible)
  }
  return { run, list, local: (channel: string) => (channel ? read(channel).map(visible) : []) }
}
