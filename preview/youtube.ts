import { createReplayQueue } from './replayQueue'
import { speakingStore } from './speakingStore'
import { speakingStyle, type SpeakingStyle } from '../src/shared/speakingStyle'
import { cleanSpeakingProfile, type SpeakingRequest, type SpeakingResponse } from '../src/shared/speakingProfile'
import { agendaBrand } from '../src/main/agendaBrand'
import { createCalendar } from './calendar'
import { startCalendarBridge } from './calendarBridge'
import { sameDestination, startVerticalEncoder, verticalStreams } from './verticalEncoder'
import { isIdleStream } from '../src/main/verticalStreams'
import { encoderArgs, observeEncoder } from './encoder'
import type { Rate } from './output'
export { encoderArgs } from './encoder'
import { openingPoll, wantsOpeningPoll } from '../src/shared/openingPoll'
import { isCategory } from '../src/shared/liveShow'
import { fromFields } from '../src/shared/liveSeo'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { accessSync, constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createYouTubeConnection } from './youtubeConnection'
import { macYouTubeStore } from './youtubeKeychain'
import * as yt from '../src/main/youtubeLiveCore'

const encoder = join(__dirname, 'ffmpeg')
type StreamHealth = 'pending' | 'good' | 'ok' | 'bad' | 'noData' | 'unavailable' | 'stale'
type VerticalStatus = 'starting' | 'encoding' | 'receiving' | 'stalled' | 'unavailable'
const healthInterval = 30_000
const staleAfter = healthInterval + 15_000
const videoGapMs = 15_000
const recoveryWindowMs = 90_000
const retryIntervalMs = 2_000

type EncoderPlan = {
  primary: yt.YtStream
  portrait?: yt.YtStream
  height: number
  mp4: boolean
  rate?: Rate
  channel: string
}
type ResumeResult =
  { status: 'ready'; generation: number; vertical: boolean } | { status: 'wait' } | { status: 'ended'; message: string }
const reconnectTimedOut = 'Automatic reconnect timed out. Check the same event in YouTube Studio.'
const endedRemotely = 'YouTube ended this event. It can no longer receive video.'
const assignmentChanged = 'YouTube changed the encoder assignment. Check the event in YouTube Studio.'
function initial() {
  return {
    videoTags: true,
    watchUrl: '',
    senderName: '' as 'Codex' | 'Safari' | 'Browser' | '',
    sourceHeight: null as 720 | 1080 | null,
    encoderFps: 0,
    encoderKbps: 0,
    encoderDupFrames: null as number | null,
    encoderDropFrames: null as number | null,
    encoderLastProgressAt: null as number | null,
    health: 'pending' as StreamHealth,
    healthCheckedAt: null as number | null,
    deliveryIssue: '',
    verticalIssue: '',
    pollPending: false,
    pollError: '',
    channel: '',
    authorize: '',
    error: '',
    subscribers: null as number | null,
    viewers: null as number | null,
    phase: '',
    chat: false,
    messages: [] as yt.YtChatMessage[],
    poll: null as yt.YtChatPoll | null,
    chatError: '',
  }
}
export type Channel = ReturnType<typeof initial> & {
  channelId?: string
  calendarRevision?: number
  verticalStatus?: VerticalStatus
  encoderStalled: boolean
  latency: yt.YtLatency | null
  dvr: boolean | null
}
let state = initial(),
  client: yt.YtClient | undefined
let channelId = ''
let scheduledSession = false
let assignedSession = false
let activeStreamId = ''
let reusable: yt.YtStream | undefined
let vertical: ReturnType<typeof startVerticalEncoder> | undefined
let portraitWaitUntil = 0
let portraitOutput = 0
let portraitStarted = 0
let portraitReceiver: { at: number; status: VerticalStatus } | undefined
let session = '',
  broadcast: yt.YtBroadcast | null = null,
  processOut: ReturnType<typeof spawn> | undefined
export function isBroadcasting() {
  return session !== ''
}
let encoderPlan: EncoderPlan | undefined
let generation = 0
let sawLive = false
let confirmedLive = false
let recoveryUntil = 0
let nextResume = 0
let retiring: Promise<unknown> | undefined
let pendingResume: Promise<ResumeResult> | undefined
let automaticPoll = false,
  chatClosed = false
let lastChunk = 0,
  lastOutput = 0,
  nextHealth = 0,
  healthRequest = 0,
  nextStats = 0,
  nextChat = 0,
  nextSubs = 0,
  cursor: string | null = null
let chatReader: AbortController | undefined
let retryStreamAt = 0

// Local frame progress and receipt at the second YouTube ingest are different
// signals. Neither confirms the layout viewers see in YouTube Studio.
function verticalStatus(now: number): VerticalStatus | undefined {
  if (!encoderPlan?.portrait) return
  if (!vertical) return 'unavailable'
  if (!portraitOutput) return 'starting'
  if (now - portraitOutput > 5000) return 'stalled'
  if (!client || (portraitReceiver && now - portraitReceiver.at > staleAfter)) return 'unavailable'
  return portraitReceiver?.status ?? 'encoding'
}

// This is an internal view for the producer. Never expose the sender session,
// encoder URL, access token or channel IDs as part of the chat context.
export function producerBroadcast() {
  if (!session || !broadcast) return null
  const live =
    !!processOut &&
    state.phase === 'Live' &&
    broadcast.life === 'live' &&
    state.encoderLastProgressAt !== null &&
    Date.now() - lastOutput <= 5000
  return {
    id: broadcast.id,
    title: broadcast.title,
    live,
    chat:
      live && state.chat && broadcast.liveChatId
        ? state.messages.filter((m) => !m.owner).map(({ id, author, text, at }) => ({ id, author, text, at }))
        : [],
  }
}

function cancelChat() {
  chatReader?.abort()
  chatReader = undefined
  nextChat = retryStreamAt = 0
  state.chat = false
}

function refreshBroadcast(next: yt.YtBroadcast) {
  if (broadcast?.liveChatId !== next.liveChatId) {
    cancelChat()
    cursor = null
    state.messages = []
    state.poll = null
    state.pollPending = automaticPoll
    state.pollError = ''
  }
  broadcast = next
}

function changeAccount(next?: yt.YtClient, channel?: yt.YtChannel) {
  client = next
  channelId = channel?.id ?? ''
  state.channel = channel?.title || channel?.id || ''
  nextSubs = 0
  state.subscribers = null
  if (!session) {
    reusable = undefined
    return
  }
  // The encoder has its own connection. While API access recovers, disable
  // chat and hide stale counts without touching the ongoing upload.
  cancelChat()
  nextStats = nextHealth = 0
  ++healthRequest
  portraitReceiver = undefined
  state.health = next ? 'pending' : 'unavailable'
  state.viewers = null
  if (!chatClosed) state.chatError = next ? '' : 'YouTube controls unavailable. The encoder is still running.'
}
const account = createYouTubeConnection({ changed: changeAccount })
const calendar = createCalendar(() => ({
  client,
  channelId,
  channel: state.channel,
  accountRevision: account.view().accountRevision,
  pending: account.view().pending,
  sending: !!session,
}))
const replays = createReplayQueue(() => ({
  client,
  channelId,
  allowed: !!account.view().captionsGranted,
  busy: !!session || calendar.writing() || account.view().pending,
}))

export function currentStyleAccount(revision: string): boolean {
  const view = account.view()
  return (
    !!revision &&
    view.accountRevision === revision &&
    view.connection === 'connected' &&
    !view.pending &&
    !!channelId &&
    !!client?.token &&
    !client.apiKey
  )
}

export async function replaySpeakingStyle(revision: string): Promise<SpeakingStyle | undefined> {
  if (!currentStyleAccount(revision)) return
  const owner = client,
    id = channelId
  const samples = await replays.sampleForStyle()
  if (client !== owner || channelId !== id || !currentStyleAccount(revision) || !samples.length) return
  return speakingStyle(samples)
}

export async function studioSpeakingProfile(
  input: SpeakingRequest,
  stillOwns: () => boolean,
): Promise<SpeakingResponse> {
  const revision = input?.revision ?? ''
  const owner = client,
    id = channelId
  const current = () => client === owner && channelId === id && currentStyleAccount(revision) && stillOwns()
  const cancelled = { cancelled: true }
  if (!current()) return cancelled
  try {
    const store = speakingStore(id)
    switch (input.action) {
      case 'status': {
        const profile = store.read()
        return current() ? (profile ? { profile } : {}) : cancelled
      }
      case 'build': {
        const style = await replaySpeakingStyle(revision)
        if (!current()) return cancelled
        if (!style) return { error: 'No usable saved transcripts for this channel. Add notes or check Replays.' }
        return { profile: { style, notes: store.read()?.notes ?? '' } }
      }
      case 'save': {
        const profile = cleanSpeakingProfile({ notes: input.notes, style: input.style })
        if (!profile)
          return { error: 'Use a valid speaking style or up to 1,600 characters of notes without private credentials.' }
        return store.save(profile, current) ? { profile } : cancelled
      }
      case 'remove':
        return store.remove(current) ? {} : cancelled
      default:
        return { error: 'Unknown speaking profile request.' }
    }
  } catch {
    return current()
      ? { error: 'Could not access the speaking profile on this Mac. Check the local file and its permissions.' }
      : cancelled
  }
}

export function startYouTube() {
  // The job list survives a restart. No caption requests while encoding.
  setInterval(() => void replays.tick().catch(() => {}), 5000).unref()
  if (process.platform === 'darwin')
    void startCalendarBridge(calendar.bridge).catch(() => console.warn('Codex scheduling is unavailable.'))
  return account.startup(macYouTubeStore())
}
export function youtubeConnectionView() {
  return account.view()
}
// Save only the event id and title at confirmation. Download captions after
// the show and re-check ownership then, including for private broadcasts.
function queueReplay(b: yt.YtBroadcast) {
  if (!channelId || b.channelId !== channelId) return
  try {
    replays.note(b.id, b.title, b.description)
  } catch {
    state.error = 'Could not queue this replay. Import its link in Replays after the show.'
  }
}

async function stop(error = '', keepEvent = false) {
  if (!session || state.phase === 'Ending') return
  state.phase = 'Ending'
  cancelChat()
  vertical?.stop()
  vertical = undefined
  automaticPoll = false
  state.pollPending = false
  state.watchUrl = ''
  const proc = processOut
  processOut = undefined
  proc?.stdin?.end()
  if (proc)
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 3000).unref()
  if (!keepEvent && !client && broadcast) error = 'Encoder stopped. Verify the event status in YouTube Studio.'
  if (!keepEvent && client && broadcast && (!assignedSession || (!error && confirmedLive))) {
    try {
      const c = client
      const b = await yt.getBroadcast(c, broadcast.id)
      if (c !== client || !b || b.id !== broadcast.id) throw Error()
      if (scheduledSession && (b.channelId !== channelId || b.boundStreamId !== activeStreamId)) throw Error()
      // A very short show can finish between two status polls. Only trust
      // our new bindings, never infer ownership of a preassigned encoder.
      if (!sawLive && !assignedSession && state.encoderLastProgressAt !== null && ['live', 'complete'].includes(b.life))
        queueReplay(b)
      if (b.life === 'live') {
        if (scheduledSession && !confirmedLive) throw Error()
        await yt.transitionBroadcast(c, b.id, 'complete')
      } else if (['created', 'ready'].includes(b.life)) {
        // A pre-existing event belongs to the calendar, even after a failed start.
        if (!scheduledSession) await yt.deleteBroadcast(c, b.id)
        else if (!assignedSession) await yt.unbindCalendarBroadcast(c, b.id)
      }
    } catch {
      error = 'Encoder stopped. Verify the event status in YouTube Studio.'
    }
  }
  session = ''
  // An immediate first check can race YouTube's archive processing. The
  // persistent queue backs off and resumes on the next launch.
  if (confirmedLive) void replays.tick().catch(() => {})
  encoderPlan = undefined
  portraitWaitUntil = portraitOutput = portraitStarted = 0
  portraitReceiver = undefined
  generation = 0
  sawLive = confirmedLive = false
  recoveryUntil = nextResume = 0
  retiring = pendingResume = undefined
  scheduledSession = false
  assignedSession = false
  activeStreamId = ''
  broadcast = null
  cursor = null
  nextStats = 0
  nextHealth = lastOutput = 0
  state = { ...initial(), channel: state.channel, subscribers: state.subscribers, error }
}

// A failed transport must not transition the broadcast to complete. Keep the
// session and binding, discard the damaged input, and wait for fresh headers.
function recoverVideo(reason: string) {
  if (!session || !broadcast || !encoderPlan || state.phase === 'Ending') return
  const now = Date.now()
  if (!recoveryUntil) recoveryUntil = now + recoveryWindowMs
  nextResume = Math.max(nextResume, now)
  state.phase = 'Reconnecting'
  cancelChat()
  state.deliveryIssue = reason
  state.encoderFps = state.encoderKbps = 0
  state.encoderDupFrames = state.encoderDropFrames = state.encoderLastProgressAt = null
  ++healthRequest
  const previous = processOut
  const previousVertical = vertical
  portraitWaitUntil = previousVertical ? now + 10_000 : 0
  processOut = undefined
  vertical = undefined
  previousVertical?.stop()
  const retired = new Promise<void>((resolve) => {
    if (!previous || previous.exitCode !== null || previous.signalCode) return resolve()
    const escalation = setTimeout(() => previous.kill('SIGKILL'), 1500)
    escalation.unref()
    previous.once('close', () => {
      clearTimeout(escalation)
      resolve()
    })
    previous.stdin?.destroy()
    previous.kill('SIGTERM')
  })
  retiring = Promise.all([retiring, retired, previousVertical?.closed])
}

function openEncoders(id: string, plan: EncoderPlan) {
  const proc = spawn(encoder, encoderArgs(plan.height, plan.primary.ingestUrl, plan.mp4, plan.rate), {
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  processOut = proc
  const current = () => session === id && processOut === proc
  observeEncoder(
    proc,
    (fps, kbps, changes) => {
      if (!current()) return
      state.encoderFps = fps
      state.encoderKbps = kbps
      state.encoderDupFrames = changes?.duplicated ?? null
      state.encoderDropFrames = changes?.dropped ?? null
    },
    (message) => {
      if (current()) recoverVideo(message)
    },
    undefined,
    () => {
      if (!current()) return
      state.encoderLastProgressAt = lastOutput = Date.now()
      if (state.phase === 'Live') confirmedLive = true
    },
  )
  portraitReceiver = undefined
  portraitStarted = Date.now()
  portraitOutput = 0
  if (plan.portrait) {
    try {
      vertical = startVerticalEncoder(
        encoder,
        plan.portrait.ingestUrl,
        plan,
        (issue) => {
          if (current()) {
            vertical = undefined
            state.verticalIssue = issue
          }
        },
        () => {
          if (current() && vertical) portraitOutput = Date.now()
        },
      )
      state.verticalIssue = ''
    } catch {
      state.verticalIssue = 'The vertical encoder could not start. Check YouTube Studio.'
    }
  }
  lastOutput = lastChunk = Date.now()
}

async function resumeVideo(id: string, expected: number): Promise<ResumeResult> {
  const plan = encoderPlan
  const event = broadcast
  if (id !== session || !plan || !event || state.phase === 'Ending')
    return { status: 'ended', message: state.error || 'This encoder session has ended. Check YouTube Studio.' }
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > generation) throw Error()
  if (recoveryUntil && Date.now() >= recoveryUntil) {
    await stop(reconnectTimedOut, true)
    return { status: 'ended', message: reconnectTimedOut }
  }
  if (expected < generation && processOut) return { status: 'ready', generation, vertical: !!vertical }
  if (pendingResume || Date.now() < nextResume || !client) return { status: 'wait' }
  if (!recoveryUntil || processOut) recoverVideo('Video interrupted. Reconnecting to the same YouTube event.')
  nextResume = Date.now() + retryIntervalMs
  const c = client
  const current = () => session === id && state.phase === 'Reconnecting' && encoderPlan === plan
  const operation = (async (): Promise<ResumeResult> => {
    try {
      await retiring
      if (!current() || c !== client) return { status: 'wait' }
      const [remote, primary, portrait, upcoming, active] = await Promise.all([
        yt.getBroadcast(c, event.id),
        yt.getStream(c, plan.primary.id),
        plan.portrait ? yt.getStream(c, plan.portrait.id).catch(() => null) : null,
        yt.listUpcomingCalendar(c),
        yt.listUpcomingCalendar(c, 'active'),
      ])
      if (!current() || c !== client) return { status: 'wait' }
      const otherEvents = [...upcoming, ...active].filter((candidate) => candidate.id !== event.id)
      const shared = (streamId: string) => otherEvents.some((candidate) => candidate.boundStreamId === streamId)
      let message = ''
      if (!remote || ['complete', 'revoked'].includes(remote.life)) message = endedRemotely
      else if (
        remote.id !== event.id ||
        remote.channelId !== plan.channel ||
        channelId !== plan.channel ||
        remote.boundStreamId !== plan.primary.id ||
        shared(plan.primary.id) ||
        remote.privacy !== event.privacy ||
        remote.madeForKids !== event.madeForKids ||
        !primary ||
        primary.id !== plan.primary.id ||
        primary.ingestUrl !== plan.primary.ingestUrl
      )
        message = assignmentChanged
      else if (Date.now() >= recoveryUntil) message = reconnectTimedOut
      if (message) {
        await stop(message, true)
        return { status: 'ended', message }
      }
      // YouTube can report the old connection active while it tears down.
      // Wait until the same key is available rather than competing for it.
      if (
        !remote ||
        !['ready', 'created', 'liveStarting', 'live'].includes(remote.life) ||
        !primary ||
        !['ready', 'inactive'].includes(primary.status ?? '')
      )
        return { status: 'wait' }
      const restoredPortrait =
        portrait &&
        plan.portrait &&
        portrait.id === plan.portrait.id &&
        portrait.ingestUrl === plan.portrait.ingestUrl &&
        !shared(portrait.id) &&
        ['ready', 'inactive'].includes(portrait.status ?? '')
          ? portrait
          : null
      if (plan.portrait && !restoredPortrait) {
        // The two old connections can disappear at different times. Allow a
        // short grace period for the original key, never for a reassignment.
        if (
          Date.now() < portraitWaitUntil &&
          !shared(plan.portrait.id) &&
          (!portrait ||
            (portrait.id === plan.portrait.id &&
              portrait.ingestUrl === plan.portrait.ingestUrl &&
              portrait.status === 'active'))
        )
          return { status: 'wait' }
        state.verticalIssue = 'Vertical encoder unavailable after reconnect. The main video can still reconnect.'
      }
      refreshBroadcast(remote)
      openEncoders(id, { ...plan, portrait: restoredPortrait ?? undefined })
      generation++
      nextStats = nextHealth = 0
      return { status: 'ready', generation, vertical: !!vertical }
    } catch {
      // API refresh and network failures are retryable inside the same window.
      return { status: 'wait' }
    }
  })()
  pendingResume = operation
  try {
    return await operation
  } finally {
    if (pendingResume === operation) pendingResume = undefined
  }
}

class AssignmentError extends Error {}

async function idleStream(c: yt.YtClient, id: string) {
  const stream = await yt.getStream(c, id)
  if (!stream || stream.id !== id || !isIdleStream(stream))
    throw new AssignmentError('Could not confirm an idle encoder for this event. Check YouTube Studio.')
  return stream
}

// A single YouTube ingest can be bound to multiple broadcasts, including ones
// that never appear on the calendar. Do not send to any shared assignment.
async function checkAssignment(
  c: yt.YtClient,
  event: yt.YtBroadcast & { directLookup: boolean },
  streamId: string,
  verticalId?: string,
) {
  const [upcoming, active] = await Promise.all([yt.listUpcomingCalendar(c), yt.listUpcomingCalendar(c, 'active')])
  // Studio can return a waiting broadcast by ID before its listing catches
  // up. The caller verifies the exact reviewed event by ID on both sides of
  // this check. Only fill a missing row, never replace a conflicting one.
  const listed = upcoming.find((b) => b.id === event.id)
  const waiting = !listed && event.directLookup ? [...upcoming, event] : upcoming
  const owners = waiting.filter((b) => b.boundStreamId === streamId)
  if (
    (listed &&
      (listed.channelId !== event.channelId ||
        listed.privacy !== event.privacy ||
        listed.madeForKids !== event.madeForKids ||
        listed.autoStart !== event.autoStart ||
        !['created', 'ready'].includes(listed.life) ||
        listed.boundStreamId !== event.boundStreamId)) ||
    (event.boundStreamId ? owners.length !== 1 || owners[0].id !== event.id : owners.length !== 0) ||
    active.some((b) => b.id === event.id || b.boundStreamId === streamId) ||
    (verticalId && [...waiting, ...active].some((b) => b.boundStreamId === verticalId))
  )
    throw new AssignmentError(
      'This event needs its own stream key. Check active and upcoming events in YouTube Studio.',
    )
}

async function start(c: yt.YtClient, data: any) {
  const wantsVertical = data.verticalStreamId !== undefined || data.confirmVertical !== undefined
  if (
    wantsVertical &&
    (!data.scheduled ||
      data.confirmVertical !== 'USE VERTICAL ENCODER' ||
      typeof data.verticalStreamId !== 'string' ||
      !/^[\w-]{1,128}$/.test(data.verticalStreamId))
  )
    throw Error()
  if (
    session ||
    calendar.writing() ||
    data.confirm !== 'GO LIVE' ||
    (data.useAssignedStream === true && data.scheduled === undefined) ||
    (data.rate !== undefined && data.rate !== 'standard' && data.rate !== 'economy') ||
    (data.latency !== undefined && data.latency !== 'low' && data.latency !== 'ultraLow') ||
    !['private', 'public', 'unlisted'].includes(data.privacy) ||
    typeof data.title !== 'string' ||
    typeof (data.description ?? '') !== 'string' ||
    typeof (data.tags ?? '') !== 'string' ||
    typeof data.madeForKids !== 'boolean'
  )
    throw Error()
  // Reject invalid copy before creating any remote event.
  const listing = fromFields({
    title: data.title,
    description: data.description ?? '',
    tags: data.tags ?? '',
  })
  if (!listing) throw Error()
  accessSync(encoder, constants.X_OK)
  const id = (session = randomUUID())
  scheduledSession = data.scheduled !== undefined
  // These labels describe the active sender in other windows. Only the
  // private session id returned to the sender can approve chunks or stop.
  state.senderName = ['Codex', 'Safari', 'Browser'].includes(data.senderName) ? data.senderName : ''
  state.sourceHeight = data.height === 1080 ? 1080 : 720
  state.error = ''
  state.phase = 'Preparing'
  try {
    // Fail closed on a stale reference. Never substitute a new event or key.
    const review = () => calendar.forStart(data.scheduled, data.privacy, data.madeForKids, data.useAssignedStream)
    const saved = scheduledSession ? await review() : null
    if (saved && (saved.title !== data.title || saved.description !== data.description)) throw Error()
    let portrait: yt.YtStream | undefined
    if (wantsVertical) {
      if (!saved || saved.channelId !== channelId || saved.boundStreamId === data.verticalStreamId)
        throw new AssignmentError('Select a separate idle vertical encoder for this event in YouTube Studio.')
      const available = await verticalStreams(c, channelId)
      const chosen = available.find((candidate) => candidate.id === data.verticalStreamId)
      if (!chosen) throw new AssignmentError('Select a separate idle vertical encoder in YouTube Studio.')
      // Never retain a key now dedicated to vertical as the default wide encoder.
      if (reusable && sameDestination(reusable, chosen)) reusable = undefined
      if (available.some((item) => item.id !== chosen.id && item.title.trim() === chosen.title.trim()))
        throw new AssignmentError('Give the vertical key a unique name in YouTube Studio.')
      portrait = await idleStream(c, chosen.id)
      if (
        portrait.ingestUrl !== chosen.ingestUrl ||
        client !== c ||
        account.view().accountRevision !== data.accountRevision
      )
        throw Error()
    }
    const checkVertical = async (wide: yt.YtStream) => {
      if (!portrait) return
      if (sameDestination(wide, portrait)) throw new AssignmentError('The vertical and widescreen keys must differ.')
      const current = await idleStream(c, portrait.id)
      if (
        client !== c ||
        account.view().accountRevision !== data.accountRevision ||
        current.ingestUrl !== portrait.ingestUrl
      )
        throw Error()
    }
    let stream: yt.YtStream
    if (saved?.boundStreamId) {
      assignedSession = true
      const streamId = saved.boundStreamId
      if (reusable?.id === streamId) reusable = undefined
      const first = await idleStream(c, streamId)
      await checkAssignment(c, saved, streamId, portrait?.id)
      // Pagination may take time. Revalidate consent, binding and the actual
      // idle destination immediately before handing it to this encoder only.
      const [current, checked] = await Promise.all([review(), idleStream(c, streamId), checkVertical(first)])
      if (
        client !== c ||
        account.view().accountRevision !== data.accountRevision ||
        checked.ingestUrl !== first.ingestUrl
      )
        throw Error()
      stream = checked
      activeStreamId = stream.id
      broadcast = current
    } else {
      // Check every reviewed event, including Fit/Crop and wide-only shows.
      // Unlike a cached key, one just issued by insert may still be "created".
      const cached = reusable
      stream = cached ?? (await yt.createStream(c))
      if (saved) {
        // A failed check must also retire the key from future reuse.
        reusable = undefined
        // A new key may have no status yet. Never accept a busy key,
        // unexpected status or a blocking health report, even on insert.
        if (!cached && !isIdleStream(stream)) {
          if (
            (stream.status !== 'created' && stream.status !== null) ||
            (stream.health !== null && stream.health !== 'noData') ||
            stream.issues.some((issue) => issue.severity === 'error')
          )
            throw new AssignmentError('Check the new widescreen encoder in YouTube Studio.')
        }
        const checkOwner = () => {
          if (client !== c || account.view().pending || account.view().accountRevision !== data.accountRevision)
            throw Error()
        }
        const checkCached = async () => {
          if (!cached) return
          const checked = await idleStream(c, cached.id)
          if (checked.ingestUrl !== cached.ingestUrl)
            throw new AssignmentError('The widescreen key changed. Refresh the event and check YouTube Studio.')
        }
        await checkCached()
        checkOwner()
        await checkAssignment(c, saved, stream.id, portrait?.id)
        checkOwner()
        await Promise.all([review(), checkCached(), checkVertical(stream)])
        checkOwner()
      } else reusable = stream
      activeStreamId = stream.id
      broadcast =
        saved ??
        (await yt.createBroadcast(c, {
          title: listing.title,
          description: listing.description,
          privacy: data.privacy,
          latency: data.latency ?? 'low',
          dvr: true,
          enableAutoStop: false,
          madeForKids: data.madeForKids,
        }))
      if (broadcast.privacy !== data.privacy) throw Error()
      if (!scheduledSession && data.thumbnail)
        await yt.setThumbnail(c, broadcast.id, Buffer.from(data.thumbnail.split(',')[1], 'base64'))
      const bound = await yt.bindBroadcast(c, broadcast.id, stream.id)
      if (
        bound.id !== broadcast.id ||
        bound.privacy !== data.privacy ||
        (saved &&
          (bound.channelId !== channelId ||
            client !== c ||
            account.view().pending ||
            account.view().accountRevision !== data.accountRevision ||
            !['created', 'ready'].includes(bound.life) ||
            bound.boundStreamId !== stream.id ||
            bound.madeForKids !== data.madeForKids ||
            !bound.autoStart))
      )
        throw Error()
      if (saved) reusable = stream
      broadcast = bound
    }
    const { tags } = listing
    if (!scheduledSession && (tags.length || isCategory(data.categoryId))) {
      const details = {
        title: listing.title,
        description: listing.description,
        tags,
        categoryId: isCategory(data.categoryId) ? data.categoryId : null,
      }
      void yt.setVideoDetails(c, broadcast.id, details).catch(() => {
        if (session === id) state.error = 'Could not apply tags and category. Check YouTube Studio.'
      })
    }
    encoderPlan = {
      primary: stream,
      portrait,
      height: data.height,
      mp4: data.mp4 === true,
      rate: data.rate,
      channel: channelId,
    }
    openEncoders(id, encoderPlan)
    state.phase = 'Starting'
    automaticPoll = wantsOpeningPoll(data.openingPoll, data.madeForKids)
    chatClosed = data.madeForKids
    if (chatClosed) state.chatError = 'Live chat is unavailable on made-for-kids streams.'
    state.pollPending = automaticPoll
    return { id, generation, handlesOpeningPoll: true, ...(vertical && { vertical: true }) }
  } catch (error) {
    await stop(
      error instanceof AssignmentError
        ? error.message
        : scheduledSession
          ? 'Could not start this event. Check YouTube Studio and refresh Schedules.'
          : 'YouTube setup failed. Check channel permissions and stream details.',
    )
    throw Error()
  }
}
// Return only known, local labels. Neither the ingestion URL nor arbitrary
// text from a YouTube configuration issue belongs in a browser response.
function deliveryIssue(stream: yt.YtStream | null) {
  const issues = stream?.issues.map((issue) => issue.type) ?? []
  if (issues.includes('videoIngestionStarved'))
    return 'YouTube is receiving video too slowly. Viewers may see buffering.'
  if (issues.includes('videoIngestionFasterThanRealtime')) return 'YouTube is receiving video faster than real time.'
  if (issues.includes('noVideoStream')) return 'YouTube is missing video.'
  if (issues.includes('noAudioStream')) return 'YouTube is missing audio.'
  if (issues.includes('bitrateLow')) return 'YouTube reports a low bitrate.'
  if (stream?.health === 'bad') return 'Poor YouTube connection. Check stream health in YouTube Studio.'
  if (stream?.health === 'noData') return 'YouTube reports no incoming data.'
  return ''
}
async function update() {
  const c = client,
    s = state,
    now = Date.now()
  vertical?.check(now)
  if (recoveryUntil && now >= recoveryUntil) return stop(reconnectTimedOut, true)
  if (broadcast && processOut && now - lastChunk > videoGapMs)
    return recoverVideo('No video received for 15 seconds. Reconnecting to the same YouTube event.')
  if (broadcast && processOut && now - lastOutput > videoGapMs)
    return recoverVideo('The encoder stopped producing video. Reconnecting to the same YouTube event.')
  if (!c) return
  if (now >= nextSubs) {
    nextSubs = now + 300000
    void yt
      .channelSubscribers(c)
      .then((r) => {
        if (client === c) state.subscribers = r.subscribers
      })
      .catch(() => {
        if (client === c) s.subscribers = null
      })
  }
  if (!broadcast || !processOut) return
  // Studio may still be waiting for an input before the event goes live.
  // Check receipt as soon as the portrait encoder is producing video.
  if ((s.phase === 'Live' || (vertical && portraitOutput)) && activeStreamId && now >= nextHealth) {
    nextHealth = now + healthInterval
    const check = ++healthRequest
    const streamId = activeStreamId
    const portrait = vertical && encoderPlan?.portrait
    // Health checks are independent of chat, ingestion and the encoder.
    void yt
      .getStreamsById(c, portrait ? [streamId, portrait.id] : [streamId])
      .catch(() => null)
      .then((streams) => {
        if (client !== c || state !== s || !processOut || check !== healthRequest) return
        if (portrait && vertical) {
          const remote = streams?.get(portrait.id)
          const at = Date.now()
          let status: VerticalStatus = 'unavailable'
          if (remote?.ingestUrl === portrait.ingestUrl) {
            if (remote.health === 'bad' || remote.issues.some((issue) => issue.severity === 'error')) status = 'stalled'
            else if (remote.status === 'active' && (remote.health === 'good' || remote.health === 'ok'))
              status = 'receiving'
            else if (remote.health === 'noData' || ['inactive', 'ready'].includes(remote.status ?? ''))
              status = at - portraitStarted < videoGapMs ? 'encoding' : 'stalled'
          }
          portraitReceiver = { at, status }
          if (status !== 'receiving' && at - portraitStarted < healthInterval) nextHealth = at + 5000
        }
        const stream = streams?.get(streamId) ?? null
        const health = stream?.health
        if (health === 'good' || health === 'ok' || health === 'bad' || health === 'noData') {
          s.health = health
          s.healthCheckedAt = Date.now()
          s.deliveryIssue = deliveryIssue(stream)
        } else {
          // A failed check does not resolve a previously reported problem.
          s.health = 'unavailable'
        }
      })
  }
  if (now >= nextStats) {
    const checkedEncoder = processOut
    nextStats = now + (s.phase === 'Live' ? 10000 : 3000)
    const id = broadcast.id
    void yt
      .getBroadcast(c, id)
      .then((b) => {
        if (client !== c || s !== state || processOut !== checkedEncoder || !b) return
        if (b.id !== id || (scheduledSession && (b.channelId !== channelId || b.boundStreamId !== activeStreamId)))
          return stop(assignmentChanged, true)
        refreshBroadcast(b)
        if (['complete', 'revoked'].includes(b.life)) return stop(endedRemotely, true)
        if (b.life === 'live') {
          // A different encoder may have started while ours was opening.
          // Do not claim ownership or post an opening poll before local output.
          if ((assignedSession || recoveryUntil) && s.encoderLastProgressAt === null) return
          if (!sawLive) queueReplay(b)
          sawLive = true
          confirmedLive ||= s.encoderLastProgressAt !== null
          if (recoveryUntil) s.deliveryIssue = ''
          recoveryUntil = nextResume = 0
          s.phase = 'Live'
          s.watchUrl = yt.watchUrl(b.id)
          // A chat ID doesn't mean the chat can be read. Wait for a page.
          if (!b.liveChatId) s.chat = false
          if (automaticPoll && !b.liveChatId && !s.pollError)
            s.pollError = 'Opening poll waiting for YouTube live chat.'
        }
      })
      .catch(() => {
        if (client === c && state === s && processOut === checkedEncoder && !recoveryUntil && s.phase !== 'Live')
          s.phase = 'Checking YouTube'
      })
    void yt
      .liveViewers(c, id)
      .then((n) => {
        if (client === c) s.viewers = n
      })
      .catch(() => {
        if (client === c) s.viewers = null
      })
  }
  if (s.phase === 'Live' && !chatClosed && broadcast.liveChatId && !chatReader && now >= nextChat)
    void followChat(c, s, broadcast.liveChatId)
}

// Each streamed page updates the studio immediately, without waiting for
// YouTube to close its connection. The encoder and health checks never wait
// for chat. The same cancellation boundary covers polling and streaming.
async function followChat(c: yt.YtClient, s: ReturnType<typeof initial>, chatId: string) {
  const reader = (chatReader = new AbortController())
  const current = () =>
    chatReader === reader &&
    !chatClosed &&
    client === c &&
    state === s &&
    s.phase === 'Live' &&
    broadcast?.liveChatId === chatId
  function pageReceived(page: yt.YtChatPage) {
    if (!current()) return
    if (page.next) cursor = page.next
    s.chat = !page.ended
    s.chatError = ''
    const messages = new Map([...s.messages, ...page.messages].map((m) => [m.id, m]))
    for (const item of page.items) {
      if (item.type === 'delete' && item.targetId) messages.delete(item.targetId)
      if (item.type === 'ban' && item.bannedId)
        for (const [id, message] of messages) if (message.authorId === item.bannedId) messages.delete(id)
    }
    s.messages = [...messages.values()].slice(-200)
    for (const poll of page.polls ?? []) {
      if (poll.active) {
        s.poll = poll
        s.pollError = ''
      } else if (s.poll?.id === poll.id) s.poll = null
    }
    if (page.ended) {
      chatClosed = true
      reader.abort()
      s.chatError = 'Live chat has ended.'
    }
    if (automaticPoll) {
      automaticPoll = false
      s.pollPending = false
      if (!s.chat || s.poll)
        s.pollError = s.poll
          ? 'Opening poll skipped. Another poll is active.'
          : 'Opening poll skipped. Live chat has ended.'
      else
        void postPoll(c, s, chatId, openingPoll).catch((error) => {
          if (state === s && broadcast?.liveChatId === chatId && !s.poll) s.pollError = openingPollProblem(error)
        })
    }
  }

  try {
    const started = Date.now()
    if (started >= retryStreamAt) {
      try {
        const result = await yt.streamChat(
          c,
          chatId,
          cursor,
          pageReceived,
          AbortSignal.any([reader.signal, AbortSignal.timeout(35_000)]),
        )
        if (!current()) return
        if (result.pages) {
          // Normal short streamList sessions resume from the last token at
          // the next tick. Throttle a server that immediately disconnects.
          nextChat = Math.max(Date.now(), started + 6000)
          return
        }
      } catch (error) {
        if (!current()) return
        if (error instanceof yt.YtError && ['liveChatEnded', 'liveChatDisabled'].includes(error.reason)) throw error
      }
      // A stream unavailable on this connection needn't cost a full retry
      // delay. Resume polling at our most recent page and try streaming later.
      retryStreamAt = Date.now() + 120_000
    }
    const signal = AbortSignal.any([reader.signal, AbortSignal.timeout(35_000)])
    const page = await yt.readChat(
      {
        ...c,
        fetch: (url, init) =>
          (c.fetch ?? fetch)(url, {
            ...init,
            signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
          }),
      },
      chatId,
      cursor,
    )
    if (!current()) return
    cursor = page.next
    pageReceived(page)
    nextChat = Date.now() + page.waitMs
  } catch (error) {
    if (!current()) return
    s.chat = false
    if (error instanceof yt.YtError && ['liveChatEnded', 'liveChatDisabled'].includes(error.reason)) {
      // A moderator can re-enable chat during the same event. Don't replay
      // the opening poll or retry chats that have genuinely ended.
      chatClosed = error.reason === 'liveChatEnded'
      if (!chatClosed) nextChat = Date.now() + 30000
      automaticPoll = false
      cursor = null
      s.pollPending = false
      s.pollError = ''
      s.chatError = chatClosed ? 'Live chat has ended.' : 'Chat is off in YouTube Studio. Checking again in 30 seconds.'
    } else {
      if (error instanceof yt.YtError && error.reason === 'invalidPageToken') cursor = null
      nextChat = Date.now() + 15000
      s.chatError = 'Chat unavailable. Retrying…'
    }
  } finally {
    if (chatReader === reader) chatReader = undefined
  }
}
function openingPollProblem(error: unknown) {
  if (error instanceof yt.YtError) {
    if (['quotaExceeded', 'dailyLimitExceeded'].includes(error.reason))
      return 'Opening poll skipped. The YouTube API quota is exhausted.'
    if (error.status === 403) return 'YouTube denied the opening poll. Check channel permissions in YouTube Studio.'
    if (error.status === 400) return 'YouTube rejected the opening poll. Check the poll in YouTube Studio.'
  }
  return 'Could not confirm the opening poll. Check YouTube Studio before trying again.'
}
async function postPoll(c: yt.YtClient, s: ReturnType<typeof initial>, chatId: string, data: typeof openingPoll) {
  if (s.poll || s.pollPending || s.phase !== 'Live' || !s.chat) throw Error()
  s.pollPending = true
  s.pollError = ''
  try {
    const poll = await yt.startChatPoll(c, chatId, data.question, data.options)
    if (state === s && broadcast?.liveChatId === chatId) s.poll = poll
  } finally {
    if (state === s && broadcast?.liveChatId === chatId) s.pollPending = false
  }
}
setInterval(() => void update(), 1000).unref()

export class StaleAccount extends Error {}

export async function youtube(path: string, body: Buffer) {
  if (path === 'calendar') return calendar.run(JSON.parse(body.toString()))
  if (path === 'agendaBrand') {
    const revision = account.view().accountRevision
    if (JSON.parse(body.toString())?.accountRevision !== revision) throw new StaleAccount()
    if (!client || !channelId || account.view().pending) return { channel: '' }
    const c = client,
      id = channelId
    const current = () =>
      client === c && channelId === id && account.view().accountRevision === revision && !account.view().pending
    const brand = await agendaBrand(c, id, state.channel, current)
    if (!current()) throw new StaleAccount()
    return brand
  }
  if (path === 'state') {
    const now = Date.now()
    const stalled = state.phase === 'Live' && lastOutput > 0 && now - lastOutput > 5000
    const stale = state.healthCheckedAt !== null && now - state.healthCheckedAt > staleAfter
    return {
      ...state,
      ...account.view(),
      channelId,
      calendarRevision: calendar.revision(),
      verticalStatus: verticalStatus(now),
      health: stale && state.health !== 'unavailable' ? 'stale' : state.health,
      dvr: broadcast?.dvr ?? null,
      latency: broadcast?.latency ?? null,
      encoderStalled: stalled,
      ...(stalled && {
        encoderFps: 0,
        encoderKbps: 0,
        encoderDupFrames: null,
        encoderDropFrames: null,
        deliveryIssue:
          state.deliveryIssue || 'No recent encoder output. Keep the studio visible and check the connection.',
      }),
    }
  }
  // A background window may still show an earlier login. Bind consent and
  // Review to the exact account the user saw, even when titles are identical.
  if (
    [
      'start',
      'verticalOptions',
      'upgradeCaptions',
      'replays',
      'disconnect',
      'connect',
      'reconnect',
      'cancel',
      'retry',
    ].includes(path)
  ) {
    if (calendar.writing()) throw Error()
    if (JSON.parse(body.toString())?.accountRevision !== account.view().accountRevision) throw new StaleAccount()
  }
  if (path === 'verticalOptions' && !session && client && !account.view().pending) {
    const revision = account.view().accountRevision
    const owner = client
    const { scheduled } = JSON.parse(body.toString())
    // A broadcast found directly may be missing from the list of reserved
    // primary assignments. Keep its reviewed wide key out of the picker.
    const [available, wide] = await Promise.all([
      verticalStreams(owner, channelId),
      scheduled === undefined ? null : calendar.primaryStream(scheduled),
    ])
    // The operator identifies keys by name. A duplicate of a hidden wide
    // key would appear unique here but fail the same check at start.
    const wideTitle = available.find(({ id }) => id === wide)?.title.trim()
    const options = available
      .filter(({ id, title }) => id !== wide && title.trim() !== wideTitle)
      .map(({ id, title }) => ({ id, title }))
    if (client !== owner || account.view().pending || revision !== account.view().accountRevision)
      throw new StaleAccount()
    return { options }
  }
  if (path === 'upgradeCaptions' && !session && client && !account.view().pending) {
    account.upgradeCaptions()
    return {}
  }
  if (path === 'replays' && !session && client) {
    const revision = account.view().accountRevision
    const response = await replays.run(JSON.parse(body.toString()))
    if (revision !== account.view().accountRevision) throw new StaleAccount()
    if ('imported' in response && response.imported) void replays.tick().catch(() => {})
    return response
  }
  if (path === 'start' && account.view().pending) throw Error()
  if ((path === 'connect' || path === 'reconnect') && !session && !client) {
    account.connect(path === 'connect' ? body.toString() : undefined)
    state = initial()
    return {}
  }
  if (path === 'cancel' && !session) {
    account.cancel()
    return {}
  }
  if (path === 'retry') {
    void account.retry()
    return {}
  }
  if (path === 'disconnect' && !session) {
    if (account.view().pending) throw Error()
    await account.disconnect()
    state = initial()
    return {}
  }
  // An API access-token refresh must never interrupt an existing RTMPS upload.
  if (path === 'resume') {
    const data = JSON.parse(body.toString())
    if (typeof data?.id !== 'string') throw Error()
    return resumeVideo(data.id, data.generation)
  }
  if (path === 'stop' && session) {
    const requestId = JSON.parse(body.toString()).id
    if (!session || requestId !== session) throw Error()
    await stop()
    return {}
  }
  if (path === 'verticalStop' && session && processOut) {
    const data = JSON.parse(body.toString())
    if (data.id !== session || (data.generation ?? 0) !== generation) throw Error()
    vertical?.stop('Vertical output stopped. Check YouTube Studio.')
    return {}
  }
  const sendPath = session + (generation ? '/' + generation : '')
  if (path === 'verticalChunk/' + sendPath && session && vertical) {
    await vertical.write(body)
    return {}
  }
  if (path === 'chunk/' + sendPath && session && processOut?.stdin) {
    const proc = processOut
    const pipe = proc.stdin!
    await new Promise<void>((resolve, reject) => pipe.write(body, (err) => (err ? reject(err) : resolve())))
    if (processOut !== proc) throw Error()
    lastChunk = Date.now()
    return {}
  }
  if (!client) throw Error()
  if (path === 'start') return start(client, JSON.parse(body.toString()))
  if (!state.chat || !broadcast?.liveChatId) throw Error()
  const data = JSON.parse(body.toString())
  if (path === 'send') await yt.sendChat(client, broadcast.liveChatId, data.text)
  else if (path === 'poll' && !state.poll) await postPoll(client, state, broadcast.liveChatId, data)
  else if (path === 'endPoll' && state.poll) {
    await yt.endChatPoll(client, state.poll.id)
    state.poll = null
  } else throw Error()
  return {}
}
