import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { YtClient } from '../src/main/youtubeLiveCore'
import { exclusions, replayHistory, type ExcludeReplay } from './replayHistory'
import { fetchReplay } from './youtubeCaptions'
import { shortsIdeas } from './shortsIdeas'

type Context = { client?: YtClient; channelId: string; allowed: boolean; busy: boolean }
type Cue = { start: number; end: number; text: string }
export interface ReplayItem {
  videoId: string
  title: string
  createdAt: number
  status: 'processing' | 'ready' | 'permission' | 'quota' | 'unavailable' | 'retry'
  nextCheckAt: number | null
}
export interface ReplayDetail extends ReplayItem {
  cues: Cue[]
  ideas: (Cue & { title: string })[]
}
export type ReplayRequest =
  | { action: 'list' }
  | { action: 'importAll' }
  | { action: 'autoImport'; enabled: boolean }
  | { action: 'get' | 'retry' | 'import'; videoId: string }
export type ReplayResponse =
  | { items: ReplayItem[]; autoImport?: boolean }
  | { items: ReplayItem[]; autoImport: boolean; imported: number; existing: number; excluded: number }
  | { item: ReplayDetail }
  | { error: string }

type Job = ReplayItem & { attempts: number }
// Old indexes have plain timestamps. Count them as a full caption check.
type Reservation = number | [at: number, units: number]
type Index = { v: 1; channelId: string; jobs: Job[]; recent: Reservation[]; pauseUntil: number; syncAt?: number }
class Problem extends Error {}
const minute = 60_000
const day = 1440 * minute
const historyGap = 5000
const metadataCost = 51 // broadcast verification and captions.list
const downloadCost = 200
const fullCost = metadataCost + downloadCost
const historyBudget = 4000 // rolling 24 hours, leaving room for the rest of the studio
const reservedAt = (r: Reservation) => (typeof r === 'number' ? r : r[0])
function budgetOpens(index: Index) {
  // While backfilling, a pending track costs much less than a full download.
  // Reserve enough for another download before starting any automatic check.
  if (index.syncAt === undefined) return index.recent.length >= 12 ? reservedAt(index.recent.at(-12)!) + day : 0
  let used = fullCost
  for (let i = index.recent.length - 1; i >= 0; i--) {
    const r = index.recent[i]
    used += typeof r === 'number' ? fullCost : r[1]
    if (used > historyBudget) return reservedAt(r) + day
  }
  return 0
}
const waits = [10, 30, 60, 120, 240, 480, 720, 1440, 1440, 1440, 1440, 1440]
const indexBytes = 8 * 1024 * 1024
const replayBytes = 64 * 1024 * 1024
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
// YouTube IDs are case-sensitive even on a case-insensitive Mac volume.
const key = (id: string) => createHash('sha256').update(id).digest('hex')
const timestamp = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000 - day
const writes = new Map<string, Promise<unknown>>()
const checking = new Set<string>()
const changed = 'The connected channel changed. Open Replays again.'
const missing = 'Select a saved replay on the connected channel.'
const permission = 'Allow caption access for the connected YouTube channel, then try again.'
const quota = 'YouTube’s request limit was reached. Try again tomorrow.'

async function checkPrivateDir(dir: string) {
  const info = await lstat(dir)
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))) throw Error()
}

async function privateDir(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await checkPrivateDir(dir)
}

async function readFile(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!file) return null
  try {
    const s = await file.stat()
    if (
      !s.isFile() ||
      s.nlink !== 1 ||
      s.size > limit ||
      (process.getuid && (s.uid !== process.getuid() || s.mode & 0o077))
    )
      throw Error()
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile()))
    if (value?.v !== 1) throw Error()
    return value
  } finally {
    await file.close()
  }
}

async function writeFile(path: string, data: unknown, limit: number) {
  const raw = JSON.stringify(data)
  if (Buffer.byteLength(raw) > limit) throw Error()
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(raw)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } catch (e) {
    await unlink(temp).catch(() => {})
    throw e
  }
}

async function readIndex(dir: string, channelId: string): Promise<Index> {
  const index: Index | null = await readFile(join(dir, 'index.json'), indexBytes)
  if (!index) return { v: 1, channelId, jobs: [], recent: [], pauseUntil: 0 }
  if (
    Object.keys(index).length !== (index.syncAt === undefined ? 5 : 6) ||
    (index.syncAt !== undefined && !timestamp(index.syncAt)) ||
    index.v !== 1 ||
    index.channelId !== channelId ||
    !Array.isArray(index.jobs) ||
    !Array.isArray(index.recent) ||
    index.recent.length > 80 ||
    !index.recent.every((r) =>
      typeof r === 'number'
        ? timestamp(r)
        : Array.isArray(r) &&
          r.length === 2 &&
          timestamp(r[0]) &&
          [metadataCost, fullCost, fullCost + downloadCost].includes(r[1]),
    ) ||
    !timestamp(index.pauseUntil)
  )
    throw Error()
  const ids = new Set<string>()
  for (const job of index.jobs) {
    if (
      Object.keys(job).length !== 6 ||
      !validId(job.videoId) ||
      ids.has(job.videoId) ||
      typeof job.title !== 'string' ||
      !timestamp(job.createdAt) ||
      !Number.isInteger(job.attempts) ||
      job.attempts < 0 ||
      job.attempts > waits.length + 1 ||
      !['processing', 'ready', 'permission', 'quota', 'unavailable', 'retry'].includes(job.status) ||
      (job.nextCheckAt !== null && (!timestamp(job.nextCheckAt) || job.status === 'ready'))
    )
      throw Error()
    ids.add(job.videoId)
  }
  return index
}

function cue({ start, end, text }: Cue) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || typeof text !== 'string')
    throw Error()
  return { start, end, text }
}
function idea({ title, ...clip }: Cue & { title: string }) {
  if (typeof title !== 'string') throw Error()
  return { ...cue(clip), title }
}

function summary(job: Job, index: Index, allowed: boolean): ReplayItem {
  const { videoId, title, createdAt, status, nextCheckAt } = job
  const base = { videoId, title, createdAt, status, nextCheckAt }
  if (nextCheckAt === null) return base
  if (!allowed) return { ...base, status: 'permission', nextCheckAt: null }
  return { ...base, nextCheckAt: Math.max(nextCheckAt, index.pauseUntil, budgetOpens(index)) }
}
const loadFilter = async (dir: string) => exclusions(await readFile(join(dir, 'exclusions.json'), 64 * 1024))
const save = (dir: string, index: Index) => writeFile(join(dir, 'index.json'), index, indexBytes)

async function replayDocument(
  dir: string,
  index: Index,
  job: Job,
  limit: number,
): Promise<Pick<ReplayDetail, 'title' | 'createdAt' | 'cues' | 'ideas'> | undefined> {
  const doc = await readFile(join(dir, key(job.videoId) + '.json'), limit)
  if (!doc) return
  if (
    doc.channelId !== index.channelId ||
    doc.videoId !== job.videoId ||
    typeof doc.title !== 'string' ||
    !timestamp(doc.createdAt) ||
    !Array.isArray(doc.cues) ||
    !doc.cues.length ||
    !Array.isArray(doc.ideas)
  )
    throw Error()
  return { title: doc.title, createdAt: doc.createdAt, cues: doc.cues.map(cue), ideas: doc.ideas.map(idea) }
}

async function cached(dir: string, index: Index, job: Job): Promise<ReplayDetail | undefined> {
  const doc = await replayDocument(dir, index, job, replayBytes)
  if (!doc) return
  // The transcript is committed first. If the studio closed before the
  // second rename, recover that complete file without paying for a download.
  if (job.status !== 'ready') {
    job.status = 'ready'
    job.title = doc.title
    job.createdAt = doc.createdAt
    job.nextCheckAt = null
    if (!index.jobs.includes(job)) index.jobs.unshift(job)
    await save(dir, index)
  }
  return { ...summary(job, index, true), cues: doc.cues, ideas: doc.ideas }
}

// Sample the beginning, middle and end of long shows instead of teaching the
// prompt only the introduction. Keep captions separate from titles and ideas.
function sample(cues: Cue[]) {
  const text = cues
    .map((c) => c.text)
    .join(' ')
    .trim()
  if (text.length <= 12_000) return text
  const width = Math.floor((12_000 - 3 * '. '.length) / 4)
  return [0, 1, 2, 3]
    .map((section) => {
      const offset = Math.floor(((text.length - width) * section) / 3)
      return text.slice(offset, offset + width).trim()
    })
    .join('. ')
}

function makeJob(videoId: string, title: string): Job {
  const createdAt = Date.now()
  return {
    videoId,
    title: title.trim().slice(0, 512) || 'YouTube replay',
    createdAt,
    status: 'processing',
    nextCheckAt: createdAt,
    attempts: 0,
  }
}

export function createReplayQueue(
  context: () => Context,
  root = join(homedir(), 'Library', 'Application Support', 'Evani Live', 'Replays'),
) {
  let scanAt = 0,
    lastChannel = ''
  let syncing = false
  const pending = new Map<string, Map<string, { job: Job; description: string }>>()

  // Serialize local updates across windows, but release the queue for the entire
  // YouTube request. Confirming a new stream must never wait for an old replay.
  function access<T>(
    channelId: string,
    work: (dir: string, index: Index, omit: ExcludeReplay) => Promise<T>,
  ): Promise<T> {
    const request = (writes.get(root) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const dir = join(root, key(channelId))
        await privateDir(root)
        await privateDir(dir)
        const index = await readIndex(dir, channelId)
        const omit = await loadFilter(dir)
        // Apply current rules before listing, retrieving or choosing a due job.
        // Leave any already saved transcript file intact on disk.
        index.jobs = index.jobs.filter((job) => !omit(job.videoId, job.title))
        const notes = pending.get(channelId)
        if (notes?.size) {
          const batch = [...notes.values()]
          for (const { job, description } of batch) {
            if (!omit(job.videoId, job.title, description) && !index.jobs.some((j) => j.videoId === job.videoId))
              index.jobs.unshift(job)
          }
          await save(dir, index)
          for (const { job } of batch) notes.delete(job.videoId)
          if (!notes.size) pending.delete(channelId)
        }
        return work(dir, index, omit)
      })
    writes.set(root, request)
    const release = () => {
      if (writes.get(root) === request) writes.delete(root)
    }
    void request.then(release, release)
    return request
  }

  function note(videoId: string, title: string, description = '') {
    const { channelId } = context()
    if (!validId(channelId) || !validId(videoId) || typeof title !== 'string') return
    const notes = pending.get(channelId) ?? new Map<string, { job: Job; description: string }>()
    if (notes.has(videoId)) return
    notes.set(videoId, { job: makeJob(videoId, title), description })
    pending.set(channelId, notes)
    scanAt = 0
    // Keep unsaved notes for another attempt after a transient disk error.
    void access(channelId, async () => {}).catch(() => {})
  }

  function current(ctx: Context, network = false) {
    const c = context()
    if (!ctx.client || ctx.client !== c.client || ctx.channelId !== c.channelId) throw new Problem(changed)
    if (network && c.busy) throw new Problem('Check for captions after the stream ends.')
    if (network && !c.allowed) throw new Problem(permission)
  }

  async function check(ctx: Context, requested?: string, importing = false): Promise<ReplayDetail | undefined> {
    if (checking.has(root)) throw new Problem('A replay check is already in progress. Try again shortly.')
    checking.add(root)
    try {
      const { channelId, client } = ctx
      if (!client) throw new Problem(changed)
      const selected = await access(channelId, async (dir, index, omit) => {
        current(ctx)
        const now = Date.now()
        let job = requested
          ? index.jobs.find((j) => j.videoId === requested)
          : index.jobs
              .filter((j) => j.nextCheckAt !== null && j.nextCheckAt <= now)
              .sort((a, b) => a.nextCheckAt! - b.nextCheckAt!)[0]
        if (!job) {
          if (!requested) return
          if (!importing) throw new Problem(missing)
          job = makeJob(requested, 'YouTube replay')
        }
        if (omit(job.videoId, job.title)) throw new Problem('This stream is excluded from Replays.')
        const stored = await cached(dir, index, job)
        if (stored) return { cached: stored }
        current(ctx, true)
        if (now < index.pauseUntil)
          throw new Problem(index.pauseUntil > now + minute ? quota : 'Wait a minute before checking again.')
        index.recent = index.recent.filter((t) => reservedAt(t) > now - day)
        if (!requested && budgetOpens(index) > now) return
        // Persist a reservation before fetching. A process restart mid-request
        // must not cause an immediate second quota charge for the same replay.
        index.recent = [...index.recent.slice(-79), [now, fullCost]]
        const bulk = !requested && index.syncAt !== undefined && job.attempts === 0
        index.pauseUntil = now + (bulk ? historyGap : minute)
        if (bulk) scanAt = index.pauseUntil
        if (job.status === 'ready') job.status = 'retry'
        job.nextCheckAt = now + 5 * minute
        await save(dir, index)
        return { job, omit, reserved: now }
      })
      if (!selected) return
      if (selected.cached) return selected.cached
      const { videoId } = selected.job
      current(ctx, true)
      // One replay check can require several requests. Recheck before each,
      // including after an asynchronous token refresh, in case the next
      // broadcast started or the connected account changed in the meantime.
      let units = metadataCost
      const guarded: YtClient = {
        ...client,
        token:
          client.token &&
          (() => {
            current(ctx, true)
            return client.token!()
          }),
        fetch: (url, init) => {
          current(ctx, true)
          if (String(url).includes('/captions/')) units += downloadCost
          return (client.fetch ?? fetch)(url, init)
        },
      }
      const result = await fetchReplay(guarded, channelId, videoId, selected.omit).catch(() => ({
        status: 'retry' as const,
      }))
      current(ctx, true)
      return await access(channelId, async (dir, index) => {
        current(ctx, true)
        let job = index.jobs.find((j) => j.videoId === videoId)
        const now = Date.now()
        const reservation = index.recent.at(-1)
        if (Array.isArray(reservation) && reservation[0] === selected.reserved) reservation[1] = units
        if (result.status === 'excluded') {
          // A title or description may have changed since discovery.
          if (job && job.status !== 'ready') {
            index.jobs = index.jobs.filter((j) => j.videoId !== videoId)
            await save(dir, index)
          }
          throw new Problem('This stream is excluded from Replays.')
        }
        if (result.status === 'quota') index.pauseUntil = now + day
        if (result.status === 'retry' || result.status === 'permission')
          index.pauseUntil = Math.max(index.pauseUntil, now + minute)
        if (!job) {
          // A manual import has no local ownership proof. Only a verified
          // replay or a verified replay awaiting captions can enter the list.
          if (!importing || (result.status !== 'ready' && result.status !== 'processing')) {
            if (result.status === 'quota') await save(dir, index)
            throw new Problem(
              result.status === 'permission'
                ? permission
                : result.status === 'quota'
                  ? quota
                  : result.status === 'retry'
                    ? 'Could not check that replay. Try again later.'
                    : 'Check the video ID and choose a replay from the connected channel.',
            )
          }
          job = selected.job
          index.jobs.unshift(job)
        }
        job.status = result.status
        job.nextCheckAt = null
        let cues: Cue[] = [],
          ideas: ReplayDetail['ideas'] = []
        if (result.status === 'ready') {
          if (!result.cues.length) throw Error()
          cues = result.cues.map(cue)
          ideas = shortsIdeas(cues).map(idea)
          job.title = result.title.trim().slice(0, 512) || job.title
          const doc = { v: 1, channelId, videoId, title: job.title, createdAt: job.createdAt, cues, ideas }
          await writeFile(join(dir, key(videoId) + '.json'), doc, replayBytes)
        } else if (result.status === 'processing' || result.status === 'retry' || result.status === 'quota') {
          if (requested) job.attempts = 0
          const wait = waits[job.attempts++]
          if (wait !== undefined) job.nextCheckAt = now + (result.status === 'quota' ? day : wait * minute)
          else if (result.status === 'processing') job.status = 'unavailable'
        }
        await save(dir, index)
        return { ...summary(job, index, ctx.allowed), cues, ideas }
      })
    } finally {
      checking.delete(root)
    }
  }

  function listing(index: Index, allowed: boolean) {
    return {
      items: index.jobs.map((j) => summary(j, index, allowed)),
      ...(index.syncAt !== undefined && { autoImport: true }),
    }
  }

  // Verify every page before committing anything. A second channel or a
  // broadcast taking over during a request invalidates the whole scan.
  async function sync(ctx: Context, automatic = false) {
    if (syncing) throw new Problem('A channel import is already running.')
    current(ctx, true)
    syncing = true
    try {
      const exclude = await access(ctx.channelId, async (_dir, _index, omit) => omit)
      let history: Awaited<ReturnType<typeof replayHistory>>
      try {
        history = await replayHistory(ctx.client!, ctx.channelId, exclude, () => current(ctx, true))
      } catch (error) {
        if (error instanceof Problem) throw error
        throw new Problem('Could not verify the full YouTube history. Please retry the import.')
      }
      return await access(ctx.channelId, async (dir, index) => {
        current(ctx, true)
        if (automatic && index.syncAt === undefined) throw new Problem('Automatic import is off.')
        index.jobs = index.jobs.filter((j) => !history.omitted.has(j.videoId))
        const known = new Map(index.jobs.map((job) => [job.videoId, job]))
        let imported = 0
        for (const row of history.entries) {
          const prior = known.get(row.videoId)
          if (prior) {
            prior.createdAt = row.createdAt
            if (prior.title === 'YouTube replay') prior.title = row.title
          } else {
            index.jobs.push({ ...makeJob(row.videoId, row.title), createdAt: row.createdAt })
            imported++
          }
        }
        index.syncAt = Date.now() + 30 * minute
        index.jobs.sort((a, b) => b.createdAt - a.createdAt)
        await save(dir, index)
        scanAt = 0
        return {
          ...listing(index, ctx.allowed),
          autoImport: true,
          imported,
          existing: history.entries.length - imported,
          excluded: history.omitted.size,
        }
      })
    } finally {
      syncing = false
    }
  }

  async function tick(): Promise<void> {
    try {
      const ctx = { ...context() }
      if (!validId(ctx.channelId)) return
      if (!ctx.client || !ctx.allowed || ctx.busy || checking.has(root)) {
        if (pending.has(ctx.channelId)) await access(ctx.channelId, async () => {})
        return
      }
      if (lastChannel === ctx.channelId && Date.now() < scanAt) return
      lastChannel = ctx.channelId
      scanAt = Date.now() + minute
      const due = await access(
        ctx.channelId,
        async (_dir, index) =>
          index.syncAt !== undefined && index.syncAt <= Date.now() && index.pauseUntil <= Date.now(),
      )
      if (due && !syncing) {
        try {
          await sync(ctx, true)
        } catch {
          // Avoid a tight loop if a page or the connection is unavailable.
          await access(ctx.channelId, async (dir, index) => {
            current(ctx)
            if (index.syncAt === undefined || index.syncAt > Date.now()) return
            index.syncAt = Date.now() + 30 * minute
            await save(dir, index)
          })
        }
      }
      await check(ctx)
    } catch {
      // The next offline scan retries disk errors. Never interrupt an encoder.
    }
  }

  async function run(data: unknown): Promise<ReplayResponse> {
    try {
      const ctx = { ...context() }
      if (!ctx.client || !validId(ctx.channelId)) throw new Problem('Connect your YouTube channel to see its replays.')
      const request = data as ReplayRequest
      let response: ReplayResponse
      if (request?.action === 'list') {
        response = await access(ctx.channelId, async (_, index) => listing(index, ctx.allowed))
      } else if (request?.action === 'importAll') {
        response = await sync(ctx)
      } else if (request?.action === 'autoImport') {
        if (typeof request.enabled !== 'boolean' || syncing)
          throw new Problem('Wait for the current channel check to finish.')
        response = await access(ctx.channelId, async (dir, index) => {
          current(ctx, request.enabled)
          if (request.enabled) index.syncAt = 0
          else delete index.syncAt
          await save(dir, index)
          scanAt = 0
          return listing(index, ctx.allowed)
        })
      } else {
        const videoId = request?.videoId
        if (!validId(videoId)) throw new Problem(missing)
        if (request.action === 'get') {
          response = await access(ctx.channelId, async (dir, index) => {
            const job = index.jobs.find((j) => j.videoId === videoId)
            if (!job) throw new Problem(missing)
            const item = await cached(dir, index, job)
            if (item) return { item }
            if (job.status === 'ready') throw new Problem('The local transcript is missing. Import the replay again.')
            return { item: { ...summary(job, index, ctx.allowed), cues: [], ideas: [] } }
          })
        } else if (request.action === 'import' || request.action === 'retry') {
          if (request.action === 'import' && videoId.length !== 11)
            throw new Problem('Enter the 11-character YouTube video ID.')
          const item = await check(ctx, videoId, request.action === 'import')
          if (!item) throw new Problem(missing)
          response = { item }
        } else throw new Problem(missing)
      }
      current(ctx)
      return response
    } catch (e) {
      return {
        error:
          e instanceof Problem
            ? e.message
            : 'Could not read or save local replays. Check disk space and the Replays folder on this Mac.',
      }
    }
  }
  // Read only. In particular do not go through access(), which can create
  // folders and commit pending replay jobs, or cached(), which recovers jobs.
  // This method is internal to the studio and has no ReplayRequest action.
  async function sampleForStyle(): Promise<string[]> {
    const ctx = { ...context() }
    if (!ctx.client || !validId(ctx.channelId)) return []
    try {
      const dir = join(root, key(ctx.channelId))
      await checkPrivateDir(root)
      await checkPrivateDir(dir)
      const index = await readIndex(dir, ctx.channelId)
      const omit = await loadFilter(dir)
      const recent = index.jobs.filter((job) => job.status === 'ready').sort((a, b) => b.createdAt - a.createdAt)
      const samples: { id: string; title: string; text: string }[] = []
      let reads = 0
      for (const job of recent) {
        if (samples.length >= 16 || reads >= 24) break
        if (omit(job.videoId, job.title)) continue
        current(ctx)
        reads++
        const doc = await replayDocument(dir, index, job, 2 * 1024 * 1024).catch(() => undefined)
        if (!doc || omit(job.videoId, doc.title)) continue
        const text = sample(doc.cues)
        if (text) samples.push({ id: job.videoId, title: doc.title, text })
      }
      if (!samples.length) return []
      // Replays and exclusions can change while files are read. Only retain
      // still-indexed, ready shows allowed by the latest rules on both titles.
      const latest = await readIndex(dir, ctx.channelId)
      const excluded = await loadFilter(dir)
      current(ctx)
      return samples.flatMap(({ id, title, text }) => {
        const job = latest.jobs.find((j) => j.videoId === id)
        return job?.status === 'ready' && !excluded(id, job.title) && !excluded(id, title) ? [text] : []
      })
    } catch {
      return []
    }
  }
  return { note, tick, run, sampleForStyle }
}
