import { createShortSchedule, ShortProblem } from './shortSchedule'
import { createHash } from 'node:crypto'
import * as yt from '../src/main/youtubeLiveCore'
import { thumbnailBytes } from '../src/main/producerThumbnails'
import { listingProblem } from '../src/shared/liveSeo'
import { cleanTags, isCategory } from '../src/shared/liveShow'
import { youtubeEventId } from '../src/shared/youtubeEventId'
import { CalendarStoreError, createCalendarStore } from './calendarStore'
import type {
  CalendarFields,
  CalendarEvent,
  CalendarRequest,
  CalendarResponse,
  CalendarSnapshot,
} from './calendarTypes'

type Context = {
  client?: yt.YtClient
  channelId: string
  channel: string
  accountRevision: string
  pending?: boolean
  sending: boolean
}
class Problem extends Error {}
const changed = 'This stream changed. Refresh Schedules and review it again.'
const stale = 'The connected channel changed. Refresh Schedules before continuing.'
const staleReview = 'The connected channel changed. Reopen Review and find the stream again.'
const notFound = 'YouTube couldn’t find this stream on the connected channel. Check its link and channel in Studio.'
const uncertain = 'Could not confirm the change. Refresh Schedules and check YouTube Studio before trying again.'
const key = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)
const privacy = (v: unknown): v is CalendarFields['privacy'] => v === 'private' || v === 'unlisted' || v === 'public'
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
// A direct Review reference remains tied to the exact event and login.
// Calendar selections and edits keep their existing version checks.
const reviewVersion = (ctx: Context, event: CalendarEvent) => hash(['findEvent', ctx.accountRevision, event.version])

function thumbnail(value: unknown) {
  try {
    return thumbnailBytes(value)
  } catch {
    throw new Problem('Choose a valid JPEG thumbnail up to 2 MB.')
  }
}

function fields(f: CalendarFields, publish: boolean) {
  if (
    !f ||
    typeof f.title !== 'string' ||
    typeof f.description !== 'string' ||
    typeof f.start !== 'string' ||
    !privacy(f.privacy) ||
    (typeof f.madeForKids !== 'boolean' && f.madeForKids !== null)
  )
    throw new Problem('Check the title, description, visibility, audience and start time.')
  const title = f.title.trim(),
    description = f.description.trim()
  const problem = listingProblem({ title, description, tags: '' })
  if (problem) throw new Problem(problem)
  const time = Date.parse(f.start)
  if (
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(
      f.start,
    ) ||
    !Number.isFinite(time) ||
    time < Date.UTC(1000, 0, 1) ||
    time >= Date.UTC(10000, 0, 1) ||
    new Date(f.start.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== f.start.slice(0, 10)
  )
    throw new Problem('Use a valid date and time with a time zone.')
  if (publish && time <= Date.now()) throw new Problem('Choose a future time to schedule on YouTube.')
  return { title, description, privacy: f.privacy, madeForKids: f.madeForKids, start: new Date(time).toISOString() }
}

// Compare the reviewed fields and binding, ignoring volatile statistics and chat IDs.
function entry(b: yt.YtBroadcast | null, channelId: string): CalendarEvent | null {
  if (
    !b ||
    !channelId ||
    b.channelId !== channelId ||
    !key(b.id) ||
    !privacy(b.privacy) ||
    !['created', 'ready'].includes(b.life)
  )
    return null
  // Studio's "Stream now" events have no calendar date or use the Unix epoch.
  const time = b.scheduledStart == null ? 0 : Date.parse(b.scheduledStart)
  if (!Number.isFinite(time) || time < 0) return null
  const instant = time === 0
  const bound = b.boundStreamId !== null
  const event = {
    id: b.id,
    title: b.title,
    description: b.description,
    privacy: b.privacy,
    start: instant ? '' : new Date(time).toISOString(),
    madeForKids: b.madeForKids ?? null,
    latency: b.latency ?? null,
    dvr: b.dvr,
    autoStart: b.autoStart ?? null,
    autoStop: b.autoStop ?? null,
    instant,
    bound,
    canUse: b.autoStart === true && b.madeForKids != null && (bound ? key(b.boundStreamId) : !instant),
    watchUrl: 'https://www.youtube.com/watch?v=' + b.id,
  }
  return { ...event, version: hash([channelId, event, b.boundStreamId, b.scheduledEnd]) }
}

export function createCalendar(context: () => Context, store = createCalendarStore()) {
  let revision = 0,
    writing = false
  const shorts = createShortSchedule()
  const recent = new Map<string, number>()
  function current(ctx: Context, discovery = false) {
    const c = context()
    if (
      c.accountRevision !== ctx.accountRevision ||
      c.client !== ctx.client ||
      c.channelId !== ctx.channelId ||
      (discovery && c.pending)
    )
      throw new Problem(discovery ? staleReview : stale)
  }
  async function list(ctx: Context, discovery = false): Promise<CalendarResponse> {
    const snapshot: CalendarSnapshot = {
      channel: ctx.channel,
      accountRevision: ctx.accountRevision,
      revision,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      drafts: discovery ? [] : store.list(),
      events: [],
      instant: [],
    }
    if (ctx.client) {
      try {
        const items = await yt.listUpcomingCalendar(ctx.client)
        const events = items.map((b) => entry(b, ctx.channelId)).filter((v): v is CalendarEvent => !!v)
        snapshot.events = events.filter((event) => !event.instant)
        snapshot.instant = events.filter((event) => event.instant)
        if (discovery && items.length && !events.length)
          throw new Problem('No waiting streams matched this channel. Check the channel and stream status in Studio.')
      } catch (error) {
        if (discovery) throw error
        snapshot.warning = 'Could not load upcoming streams from YouTube. Your local drafts are still here.'
      }
      current(ctx, discovery)
      if (discovery) return { snapshot }
      try {
        const releases = await shorts.list(ctx.channelId, ctx.client, () => current(ctx))
        if (releases.length) snapshot.shorts = releases
      } catch {
        current(ctx)
        try {
          snapshot.shorts = shorts.local(ctx.channelId)
        } catch {}
        snapshot.warning = [snapshot.warning, 'Could not refresh Shorts. Check release times in YouTube Studio.']
          .filter(Boolean)
          .join(' ')
      }
    }
    return { snapshot }
  }
  // Review reads only YouTube broadcasts. Recheck the account before an ID
  // lookup, even when the pasted watch link points to a public video.
  async function find(
    ctx: Context,
    input: Extract<CalendarRequest, { action: 'findEvents' | 'findEvent' }>,
  ): Promise<CalendarResponse> {
    if (!ctx.client?.token || ctx.client.apiKey || !ctx.channelId)
      throw new Problem('Connect your YouTube channel to find a stream.')
    if (ctx.pending || !input.accountRevision || input.accountRevision !== ctx.accountRevision)
      throw new Problem(staleReview)
    if (input.action === 'findEvent' && (!input.id || youtubeEventId(input.id) !== input.id))
      throw new Problem('Use a YouTube video ID or the link to a specific stream in Studio.')
    const me = await yt.myChannel(ctx.client)
    current(ctx, true)
    if (me?.id !== ctx.channelId) throw new Problem('Check which channel is signed in and reconnect YouTube.')
    if (input.action === 'findEvents') return list(ctx, true)
    const b = await yt.getBroadcast(ctx.client, input.id)
    current(ctx, true)
    if (!b || b.id !== input.id) throw new Problem(notFound)
    if (b.channelId !== ctx.channelId) throw new Problem('This stream does not match the connected YouTube channel.')
    if (b.life === 'live' || b.life === 'liveStarting') throw new Problem('This stream is already live or starting.')
    if (b.life === 'testing' || b.life === 'testStarting')
      throw new Problem('This stream is already testing in Studio.')
    if (b.life === 'complete') throw new Problem('This stream has ended. Choose a waiting stream.')
    if (b.life === 'revoked') throw new Problem('YouTube removed this stream. Choose a different one.')
    const event = entry(b, ctx.channelId)
    if (!event?.title.trim()) throw new Problem('Check this stream’s details and status in YouTube Studio.')
    return { event: { ...event, version: reviewVersion(ctx, event) } }
  }
  async function read(ctx: Context, id: unknown, version: unknown, review = false) {
    if (!ctx.client || !key(id) || !key(version)) throw new Problem(changed)
    const b = await yt.getBroadcast(ctx.client, id)
    current(ctx)
    const event = entry(b, ctx.channelId)
    if (!b || !event || b.id !== id) throw new Problem(changed)
    const directLookup = review && reviewVersion(ctx, event) === version
    if (!directLookup && event.version !== version) throw new Problem(changed)
    return { b, event, directLookup }
  }
  async function apply(
    input: Exclude<CalendarRequest, { action: 'list' | 'draftThumbnail' | 'findEvents' | 'findEvent' }>,
    ctx: Context,
  ): Promise<CalendarResponse> {
    const { id, version } = input
    const hasId = id !== undefined || version !== undefined
    if (hasId && (!key(id) || !key(version))) throw new Problem(changed)
    if (input.action === 'save') {
      const picture = input.thumbnail === undefined ? undefined : thumbnail(input.thumbnail)
      return { draft: store.save(fields(input.fields, false), id, version, picture) }
    }
    if (input.action === 'remove') {
      if (!hasId) throw new Problem(changed)
      store.remove(input.id, input.version)
      return { removed: true }
    }
    if (input.action === 'thumbnail') {
      if (input.confirm !== 'THUMBNAIL') throw new Problem('Confirm the new thumbnail first.')
      if (!ctx.client || !ctx.channelId || input.accountRevision !== ctx.accountRevision) throw new Problem(stale)
      const data = thumbnail(input.thumbnail)
      const { event } = await read(ctx, id, version)
      if (event.instant || ctx.sending || context().sending)
        throw new Problem('Choose an upcoming stream while the studio is off air.')
      // Upload only the reviewed picture to this exact upcoming event. No
      // metadata update, encoder change, broadcast creation or retry.
      const client = ctx.client
      await yt.setThumbnail(
        {
          ...client,
          fetch: (url, init) => {
            // Token refresh can yield while the host changes channels.
            current(ctx)
            if (context().sending) throw new Problem(changed)
            return (client.fetch ?? fetch)(url, init)
          },
        },
        event.id,
        data,
      )
      current(ctx)
      return { event }
    }
    if ((input.action !== 'create' && input.action !== 'update') || input.confirm !== 'SCHEDULE')
      throw new Problem('Confirm scheduling on YouTube.')
    if (!ctx.client || !ctx.channelId || input.accountRevision !== ctx.accountRevision) throw new Problem(stale)
    const c = ctx.client
    const f = fields(input.fields, true)
    const plan = { ...f, startAt: new Date(f.start) }
    const { extras } = input
    let picture: Buffer | undefined
    let attached = false
    if (extras !== undefined) {
      if (
        !extras ||
        input.action !== 'create' ||
        typeof extras.tags !== 'string' ||
        typeof extras.thumbnail !== 'string' ||
        (extras.latency !== undefined && extras.latency !== 'low' && extras.latency !== 'ultraLow') ||
        (extras.categoryId !== '' && !isCategory(extras.categoryId))
      )
        throw new Problem('Check the studio thumbnail, category and tags.')
      const problem = listingProblem({ ...f, tags: extras.tags })
      if (problem) throw new Problem(problem)
      if (extras.thumbnail) picture = thumbnail(extras.thumbnail)
    }
    let b: yt.YtBroadcast
    if (input.action === 'update') {
      const { b: existing, event } = await read(ctx, id, version)
      if (event.instant) throw new Problem('Manage Stream now events in YouTube Studio.')
      if (ctx.sending || context().sending) throw new Problem('Wait until the current broadcast ends to edit an event.')
      if (f.madeForKids !== event.madeForKids) throw new Problem('Change the audience in YouTube Studio.')
      b = await yt.updateCalendarBroadcast(c, existing, plan)
    } else {
      if (f.madeForKids === null) throw new Problem('Choose the audience first.')
      // The CLI names the saved draft and version, never reads its bytes.
      // Validate the same picture before either interface creates an event.
      if (hasId && store.get(id!, version!).hasThumbnail) {
        const saved = store.thumbnail(id!, version!)
        if (!saved || (picture && !picture.equals(saved)))
          throw new Problem('The draft thumbnail changed. Review it in Schedules before continuing.')
        picture = thumbnail('data:image/jpeg;base64,' + saved.toString('base64'))
        attached = true
      }
      // Check the channel before inserting. A timed-out POST may have succeeded,
      // and the same plan may also have been submitted from the other interface.
      const duplicate = hash([ctx.channelId, f.start, f.title])
      for (const [k, until] of recent) if (until < Date.now()) recent.delete(k)
      const upcoming = await yt.listUpcomingCalendar(c)
      current(ctx)
      if (
        recent.has(duplicate) ||
        upcoming.some(
          (item) => item.title.trim() === f.title && Date.parse(item.scheduledStart ?? '') === plan.startAt.getTime(),
        )
      )
        throw new Problem('A matching stream may already be scheduled. Refresh the calendar before trying again.')
      if (plan.startAt.getTime() <= Date.now()) throw new Problem('Choose a future time to schedule on YouTube.')
      recent.set(duplicate, Date.now() + 120000)
      b = await yt.createBroadcast(c, {
        ...plan,
        latency: extras?.latency ?? 'low',
        dvr: true,
        madeForKids: f.madeForKids,
        enableAutoStop: false,
      })
    }
    current(ctx)
    const event = entry(b, ctx.channelId)
    if (!event || event.instant || (input.action === 'update' && event.id !== id)) throw new Problem(uncertain)
    const warnings: string[] = []
    if (event.privacy !== f.privacy || event.start !== f.start || event.madeForKids !== f.madeForKids)
      warnings.push('YouTube returned different settings. Check the time, audience and visibility in YouTube Studio.')
    if (input.action === 'create' && event.autoStop === true)
      warnings.push('Turn off Auto-stop in YouTube Studio to keep this event open if the encoder disconnects.')
    if (extras) {
      const tags = cleanTags(extras.tags)
      if (tags.length || extras.categoryId) {
        await yt
          .setVideoDetails(c, b.id, {
            title: event.title,
            description: event.description,
            tags,
            categoryId: extras.categoryId || null,
          })
          .catch(() => warnings.push('Check the tags and category in YouTube Studio.'))
      }
    }
    let keepDraft = false
    if (picture) {
      try {
        current(ctx)
        await yt.setThumbnail(c, event.id, picture)
      } catch {
        warnings.push(
          'The YouTube event already exists. Check its thumbnail in YouTube Studio before uploading it again.',
        )
        try {
          const name = store.recoverThumbnail(event.id, picture)
          warnings.push('Find the saved copy in ~/Library/Application Support/Evani Live/Calendar/' + name)
        } catch {
          keepDraft = attached
          warnings.push(
            attached
              ? 'The original draft still holds the picture. Do not schedule it again.'
              : 'Could not save a recovery copy. Keep the studio thumbnail.',
          )
        }
      }
    }
    if (input.action === 'create' && hasId && !keepDraft) {
      try {
        store.remove(id!, version!)
      } catch {
        warnings.push('Scheduled on YouTube. Remove the remaining local draft manually.')
      }
    }
    current(ctx)
    return { event, ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  }
  async function run(value: unknown): Promise<CalendarResponse> {
    const input = value as CalendarRequest,
      ctx = { ...context() }
    try {
      if (!input || typeof input !== 'object') throw new Problem('Invalid calendar request.')
      if (input.action === 'list') return await list(ctx)
      if (input.action === 'findEvents' || input.action === 'findEvent') return await find(ctx, input)
      if (input.action === 'draftThumbnail') {
        const data = store.thumbnail(input.id, input.version)
        if (!data) throw new Problem(changed)
        const url = 'data:image/jpeg;base64,' + data.toString('base64')
        thumbnail(url)
        return { thumbnail: url }
      }
      if (writing) throw new Problem('Another calendar change is saving. Refresh in a moment.')
      writing = true
      try {
        const result = await apply(input, ctx)
        revision++
        return result
      } finally {
        writing = false
      }
    } catch (error) {
      if (error instanceof Problem || error instanceof CalendarStoreError) return { error: error.message }
      if (input?.action === 'findEvent' || input?.action === 'findEvents') {
        if (error instanceof yt.YtError) {
          if (input.action === 'findEvent' && error.status === 404) return { error: notFound }
          if (error.status === 401) return { error: 'Reconnect your YouTube channel to find streams.' }
          if (error.status === 403) return { error: 'Check YouTube permissions, livestream access and daily quota.' }
        }
        return { error: 'Could not verify streams with YouTube. Check the connection and try again.' }
      }
      if (input?.action === 'thumbnail')
        return { error: 'Could not confirm the thumbnail change. Check YouTube Studio before trying again.' }
      if (error instanceof yt.YtError) {
        if (error.status === 412) return { error: changed }
        if (error.status === 403 || error.status === 401)
          return { error: 'Check YouTube permissions, livestream access and daily quota.' }
        if (error.status === 400)
          return { error: 'YouTube rejected the schedule. Check the date, visibility and details.' }
      }
      return {
        error: ['create', 'update'].includes(input?.action)
          ? uncertain
          : 'Could not access the calendar. Refresh and try again.',
      }
    }
  }
  // File access and upload confirmation are restricted to the per-user socket.
  async function bridge(value: unknown) {
    const input = value as { action: string; accountRevision: string }
    if (input?.action === 'draftThumbnail') return { error: 'Preview draft artwork in Schedules.' }
    if (!['planShort', 'scheduleShort', 'removeShort'].includes(input?.action)) return run(value)
    const ctx = { ...context() }
    if (!ctx.client || !ctx.channelId || input.accountRevision !== ctx.accountRevision) return { error: stale }
    if (writing) return { error: 'Another calendar change is saving. Refresh in a moment.' }
    const guard = () => {
      current(ctx)
      if (context().sending) throw new Problem('Wait until the current broadcast ends to schedule Shorts.')
    }
    writing = true
    try {
      guard()
      return await shorts.run(value, ctx.client, ctx.channelId, guard)
    } catch (e) {
      return { error: e instanceof ShortProblem || e instanceof Problem ? e.message : uncertain }
    } finally {
      revision++
      writing = false
    }
  }
  return {
    bridge,
    run,
    revision: () => revision,
    writing: () => writing,
    async primaryStream(ref: { id: string; version: string }) {
      const { b, event } = await read(context(), ref?.id, ref?.version, true)
      if (!event.canUse) throw new Problem(changed)
      return b.boundStreamId
    },
    async forStart(ref: { id: string; version: string }, privacy: string, kids: boolean, useAssignedStream = false) {
      const { event, b, directLookup } = await read(context(), ref.id, ref.version, true)
      if (!event.canUse || event.privacy !== privacy || event.madeForKids !== kids || event.bound !== useAssignedStream)
        throw new Problem(changed)
      return { ...b, directLookup }
    },
  }
}
