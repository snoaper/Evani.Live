import { randomUUID } from 'node:crypto'
import { cleanPortrait } from '../../preview/portrait'
import type { LiveVerticalChoice } from '../shared/liveStream'
import type { UseBroadcast } from '../shared/liveShow'
import { youtubeEventId } from '../shared/youtubeEventId'
import {
  getBroadcast,
  getStream,
  listUpcomingCalendar,
  myChannel,
  YtError,
  type YtBroadcast,
  type YtClient,
  type YtStream,
} from './youtubeLiveCore'
import { isIdleStream, sameDestination, verticalStreams } from './verticalStreams'

type Candidate = Awaited<ReturnType<typeof verticalStreams>>[number]
type Target = Pick<YtStream, 'id' | 'ingestUrl'>
interface Review {
  channelId: string
  event: UseBroadcast
  original?: YtBroadcast
  outsideCalendar?: boolean
  privacy: string
  madeForKids: boolean
  current(): boolean
}

export class VerticalError extends Error {}
export function verticalProblem(e: unknown) {
  if (e instanceof VerticalError) return e.message
  // Never forward the response body. It can contain private stream details.
  if (e instanceof YtError) {
    if (e.reason === 'network') return 'Couldn’t reach YouTube. Check your connection and try again.'
    if (e.reason === 'incompleteCalendar') return 'YouTube returned an incomplete schedule. Refresh events.'
    if (e.reason === 'liveStreamingNotEnabled') return 'Enable live streaming on this channel in YouTube Studio.'
    if (['quotaExceeded', 'rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded'].includes(e.reason))
      return 'YouTube’s request limit was reached. Try again later.'
    if (e.status === 401 || e.status === 403) return 'Reconnect YouTube with permission to manage this channel.'
    if (e.status === 404) return 'YouTube could not find this event or stream key. Check the channel in Studio.'
  }
  return 'Could not verify the YouTube Studio event and stream keys. Refresh and try again.'
}
const wrongChannel = () => new VerticalError('Check the connected YouTube channel, then open a new stream review.')
const changed = () => new VerticalError('The event or stream keys changed in YouTube Studio. Review the event again.')
const invalid = () => new VerticalError('Confirm the dual format and choose a separate vertical key for custom output.')
export const portraitFailed = 'Vertical output stopped. Widescreen continues. Check the vertical key in YouTube Studio.'

// Both a missing date and the Unix epoch represent Studio's Stream now.
function dateOf(event: YtBroadcast) {
  const ms = event.scheduledStart ? Date.parse(event.scheduledStart) : 0
  if (!Number.isFinite(ms) || ms < 0) throw changed()
  return ms || null
}

function snapshot(b: YtBroadcast) {
  return JSON.stringify([
    b.id,
    b.channelId,
    b.title,
    b.description,
    b.privacy,
    b.madeForKids,
    b.boundStreamId,
    b.autoStart,
    b.autoStop,
    dateOf(b),
    b.scheduledEnd,
  ])
}

// Selection is read-only. Keep the existing Studio assignment and show the
// event’s actual copy in a fresh Review before accepting any Go live click.
export class WindowsVerticalPicker {
  private items = new Map<string, YtBroadcast>()
  private generation = 0
  private byId?: string
  constructor(
    private readonly yt: YtClient,
    private readonly account: Omit<Review, 'event' | 'original' | 'outsideCalendar'>,
  ) {}

  async list(raw?: unknown) {
    const request = ++this.generation
    this.items.clear()
    this.byId = undefined
    if (!this.account.current() || !this.yt.token || this.yt.apiKey) throw wrongChannel()
    const id = typeof raw === 'string' ? youtubeEventId(raw) : undefined
    if (raw !== undefined && !id) throw new VerticalError('Paste a YouTube Studio link, watch link or video ID.')
    const [me, candidates] = await Promise.all([
      myChannel(this.yt),
      id ? getBroadcast(this.yt, id).then((b) => (b ? [b] : [])) : listUpcomingCalendar(this.yt),
    ])
    if (request !== this.generation) throw changed()
    if (!this.account.current() || me?.id !== this.account.channelId) throw wrongChannel()
    if (id) {
      const b = candidates[0]
      if (!b || b.id !== id || b.channelId !== me.id)
        throw new VerticalError('This event wasn’t found on the connected channel. Check the link and channel.')
      if (!['created', 'ready'].includes(b.life))
        throw new VerticalError('This event is no longer waiting. Choose an event that hasn’t started.')
      this.byId = id
    }
    const events = []
    for (const b of candidates) {
      if (
        !b.title.trim() ||
        b.channelId !== me.id ||
        !['created', 'ready'].includes(b.life) ||
        !['public', 'private', 'unlisted'].includes(b.privacy)
      )
        continue
      const at = dateOf(b)
      const ready =
        !!b.boundStreamId && /^[\w-]{1,128}$/.test(b.boundStreamId) && b.autoStart === true && b.madeForKids != null
      this.items.set(b.id, b)
      events.push({ id: b.id, title: b.title, at, privacy: b.privacy, madeForKids: b.madeForKids ?? null, ready })
    }
    if (candidates.length && !events.length)
      throw new VerticalError(
        'No eligible waiting events on this channel. Check the channel and event status in Studio.',
      )
    return events.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  }

  async pick(id: unknown) {
    const before = typeof id === 'string' ? this.items.get(id) : undefined
    if (!before || !this.account.current()) throw changed()
    const [current, me, upcoming, active] = await Promise.all([
      getBroadcast(this.yt, before.id),
      myChannel(this.yt),
      listUpcomingCalendar(this.yt),
      listUpcomingCalendar(this.yt, 'active'),
    ])
    if (me?.id !== this.account.channelId) throw wrongChannel()
    if (this.items.get(before.id) !== before || !current || snapshot(before) !== snapshot(current)) throw changed()
    const event = { id: current.id, title: current.title, at: dateOf(current) }
    const { wide } = reviewed({ ...this.account, event }, current)
    const outsideCalendar = this.byId === current.id && !upcoming.some((b) => b.id === current.id)
    checkAssignment(upcoming, active, current, wide, false, outsideCalendar)
    const primary = await getStream(this.yt, wide)
    if (this.items.get(before.id) !== before || !this.account.current()) throw changed()
    if (!primary || !isIdleStream(primary)) throw new VerticalError('Choose an idle widescreen key in YouTube Studio.')
    return { event, original: current, outsideCalendar }
  }
}

function choiceOf(raw: unknown): LiveVerticalChoice {
  const x = raw as Partial<LiveVerticalChoice> | undefined
  if (x?.confirmed !== true) throw invalid()
  if (x.mode === 'fit' || x.mode === 'center') {
    if ('streamId' in x || 'portrait' in x) throw invalid()
    return { mode: x.mode, confirmed: true }
  }
  if (x.mode !== 'custom' || typeof x.streamId !== 'string' || !x.portrait) throw invalid()
  const p = x.portrait
  if (![p.x, p.y, p.crop, p.camera?.x, p.camera?.y, p.camera?.w, p.camera?.h].every(Number.isFinite)) throw invalid()
  return { mode: 'custom', confirmed: true, streamId: x.streamId, portrait: cleanPortrait(p) }
}

function reviewed(review: Review, b: YtBroadcast | null, resuming = false) {
  if (
    !review.current() ||
    !b ||
    b.id !== review.event.id ||
    b.channelId !== review.channelId ||
    !['created', 'ready', ...(resuming ? ['live', 'liveStarting', 'testing', 'testStarting'] : [])].includes(b.life) ||
    (!resuming && dateOf(b) !== review.event.at)
  )
    throw changed()
  if (!b.boundStreamId || !/^[\w-]{1,128}$/.test(b.boundStreamId) || b.autoStart !== true)
    throw new VerticalError('Assign the widescreen key and turn on Auto-start for this event in YouTube Studio.')
  if (b.privacy !== review.privacy || b.madeForKids !== review.madeForKids)
    throw new VerticalError('Match this event’s visibility and audience in YouTube Studio before going live.')
  return { event: b, wide: b.boundStreamId }
}

function sameKey(first: Target, current: YtStream | null): current is YtStream {
  return !!current && current.id === first.id && current.ingestUrl === first.ingestUrl
}

// Some waiting Studio events can be read by ID before they appear in the
// calendar. Only allow that exception for an explicit lookup, verified again
// by ID each time. Neither key may be shared with another event.
function checkAssignment(
  upcoming: YtBroadcast[],
  active: YtBroadcast[],
  event: YtBroadcast,
  wide: string,
  resuming: boolean,
  outsideCalendar = false,
) {
  const all = [...upcoming, ...active]
  const listed = all.filter((b) => b.id === event.id)
  if (
    listed.some(
      (b) => b.channelId !== event.channelId || b.privacy !== event.privacy || b.madeForKids !== event.madeForKids,
    )
  )
    throw changed()
  if (
    (!listed.length && !outsideCalendar) ||
    listed.length > 1 ||
    listed.some((b) => b.boundStreamId !== wide) ||
    all.some((b) => b.id !== event.id && b.boundStreamId === wide) ||
    (!resuming && active.some((b) => b.id === event.id))
  )
    throw new VerticalError('The widescreen key must belong to this event alone. Check active and upcoming events.')
}

// Review remembers only choices fetched for this exact question. The renderer
// receives opaque handles and display names. It cannot supply an ingest URL.
export class WindowsVerticalReview {
  private handles = new Map<string, Candidate>()
  private primary?: Target
  private revision = 0

  constructor(
    private readonly yt: YtClient,
    private readonly review: Review,
  ) {}

  async options() {
    const revision = ++this.revision
    this.handles.clear()
    if (!this.review.current()) throw changed()
    const { channelId, event } = this.review
    const [available, b, me] = await Promise.all([
      verticalStreams(this.yt, channelId),
      getBroadcast(this.yt, event.id),
      myChannel(this.yt),
    ])
    const { wide } = reviewed(this.review, b)
    if (this.review.original && b && snapshot(this.review.original) !== snapshot(b)) throw changed()
    const primary = await getStream(this.yt, wide)
    if (!this.review.current() || revision !== this.revision || me?.id !== channelId) throw changed()
    if (!primary || primary.id !== wide || !isIdleStream(primary))
      throw new VerticalError('The widescreen key must be idle and assigned only to this event.')
    this.primary = primary
    return available
      .filter((item) => !sameDestination(primary, item))
      .map((item) => {
        const id = randomUUID()
        this.handles.set(id, item)
        return { id, title: item.title }
      })
  }

  async confirm(raw: unknown) {
    const choice = choiceOf(raw)
    const revision = this.revision
    const { channelId, event } = this.review
    const selected = choice.mode === 'custom' ? this.handles.get(choice.streamId) : undefined
    if (choice.mode === 'custom' && !selected) throw invalid()
    if (!this.review.current()) throw changed()
    const [me, b, available] = await Promise.all([
      myChannel(this.yt),
      getBroadcast(this.yt, event.id),
      selected ? verticalStreams(this.yt, channelId) : [],
    ])
    const { event: current, wide } = reviewed(this.review, b)
    if (this.review.original && snapshot(this.review.original) !== snapshot(current)) throw changed()
    if (revision !== this.revision || me?.id !== channelId) throw changed()
    if (selected) {
      const matching = available.filter((x) => x.title === selected.title)
      if (
        this.primary?.id !== wide ||
        matching.length !== 1 ||
        matching[0].id !== selected.id ||
        matching[0].ingestUrl !== selected.ingestUrl
      )
        throw changed()
    }
    const primary = await getStream(this.yt, wide)
    if (!primary || primary.id !== wide || !isIdleStream(primary))
      throw new VerticalError('The widescreen key must be idle and assigned only to this event.')
    if (selected && this.primary?.ingestUrl !== primary.ingestUrl) throw changed()
    if (selected && sameDestination(primary, selected)) throw invalid()
    const run = new WindowsVertical(this.yt, this.review, current, choice, primary, selected)
    await run.verify(false)
    if (revision !== this.revision) throw changed()
    return run
  }
}

// The dual path never creates, rebinds or substitutes a broadcast. YouTube
// exposes the primary binding only. The operator confirms the second key in
// Studio, and both destinations are pinned and checked again before sending.
export class WindowsVertical {
  graph = false
  private failure = ''
  private health = ''
  private received = 0
  private waiting = 0

  constructor(
    private readonly yt: YtClient,
    private readonly review: Review,
    readonly event: YtBroadcast,
    private readonly choice: LiveVerticalChoice,
    readonly primary: Target,
    readonly secondary?: Target,
  ) {}

  view() {
    return {
      mode: this.choice.mode,
      receiving: !!this.secondaryId && this.received > 0 && Date.now() - this.received < 45_000,
      issue: this.failure || this.health || undefined,
    }
  }
  get secondaryId() {
    return this.failure ? undefined : this.secondary?.id
  }
  lost() {
    this.failure = portraitFailed
  }
  status(stream: YtStream | undefined) {
    this.received = 0
    if (!stream || stream.id !== this.secondaryId) this.health = 'Waiting for YouTube to confirm the vertical signal.'
    else if (
      stream.ingestUrl !== this.secondary?.ingestUrl ||
      stream.health === 'bad' ||
      stream.issues.some((i) => i.severity === 'error')
    ) {
      this.health = 'Check the vertical signal in YouTube Studio.'
    } else if (stream.status === 'active' && (stream.health === 'good' || stream.health === 'ok')) {
      this.received = Date.now()
      this.health = ''
    } else this.health = 'Waiting for YouTube to confirm the vertical signal.'
  }

  start(camera?: { w: number; h: number }, full = false) {
    this.received = 0
    this.graph = false
    if (this.choice.mode !== 'custom' || !this.secondary || this.failure) return
    this.graph = true
    return { mode: 'custom' as const, output: this.secondary.ingestUrl, layout: this.choice.portrait, camera, full }
  }

  async verify(resuming: boolean) {
    if (!this.review.current()) throw changed()
    const [upcoming, active, me] = await Promise.all([
      listUpcomingCalendar(this.yt),
      listUpcomingCalendar(this.yt, 'active'),
      myChannel(this.yt),
    ])
    if (me?.id !== this.review.channelId || !this.review.current()) throw wrongChannel()
    const events = [...upcoming, ...active]
    checkAssignment(upcoming, active, this.event, this.primary.id, resuming, this.review.outsideCalendar)
    const portrait = this.failure ? undefined : this.secondary
    const [b, wide, other] = await Promise.all([
      getBroadcast(this.yt, this.event.id),
      getStream(this.yt, this.primary.id),
      portrait ? getStream(this.yt, portrait.id).catch(() => null) : null,
    ])
    const remote = reviewed(this.review, b, resuming)
    if (!resuming && this.review.original && snapshot(this.review.original) !== snapshot(remote.event)) throw changed()
    if (remote.wide !== this.primary.id || !sameKey(this.primary, wide)) throw changed()
    // The old connection may still be closing. Let the keeper retry an
    // occupied primary instead of competing with another sender.
    if (resuming && wide.status !== 'ready' && wide.status !== 'inactive')
      throw Error('Waiting for the previous encoder.')
    if (!resuming && !isIdleStream(wide)) throw changed()
    if (portrait) {
      const assigned = events.some((b) => b.boundStreamId === portrait.id)
      if (assigned || !sameKey(portrait, other)) {
        if (!resuming) throw changed()
        this.lost()
      } else if (!resuming && !isIdleStream(other)) {
        throw changed()
      } else if (resuming && other.status !== 'ready' && other.status !== 'inactive') {
        this.waiting ||= Date.now()
        if (Date.now() - this.waiting < 6000) throw Error('Waiting for the previous vertical encoder.')
        this.lost()
      }
    }
    this.waiting = 0
  }
}

export function redactDestinations(text: string, ...urls: (string | undefined)[]) {
  const longestFirst = (a: string, b: string) => b.length - a.length
  const known = urls.filter((u): u is string => !!u)
  for (const url of known.sort(longestFirst)) text = text.split(url).join('YouTube')
  const keys = known.map((url) => url.split('/').pop() ?? '')
  for (const key of keys.sort(longestFirst)) if (key.length >= 4) text = text.split(key).join('…')
  return text
}
