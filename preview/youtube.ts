import { createReplayQueue } from './replayQueue'
import { createCalendar } from './calendar'
import { startCalendarBridge } from './calendarBridge'
import { sameDestination, startVerticalEncoder, verticalStreams } from './verticalEncoder'
import { encoderArgs, observeEncoder } from './encoder'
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
const healthInterval = 30_000
const staleAfter = healthInterval + 15_000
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
let session = '',
  broadcast: yt.YtBroadcast | null = null,
  processOut: ReturnType<typeof spawn> | undefined
export function isBroadcasting() {
  return session !== ''
}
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
  nextChat = nextStats = nextHealth = 0
  ++healthRequest
  state.health = next ? 'pending' : 'unavailable'
  state.chat = false
  state.viewers = null
  if (!chatClosed) state.chatError = next ? '' : 'YouTube controls unavailable. The encoder is still running.'
}
const account = createYouTubeConnection({ changed: changeAccount })
const calendar = createCalendar(() => ({
  client,
  channelId,
  channel: state.channel,
  accountRevision: account.view().accountRevision,
  sending: !!session,
}))
const replays = createReplayQueue(() => ({
  client,
  channelId,
  allowed: !!account.view().captionsGranted,
  busy: !!session || calendar.writing() || account.view().pending,
}))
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

async function stop(error = '') {
  if (!session || state.phase === 'Ending') return
  // An event going live during setup can belong to a different encoder.
  // Require our own video progress and live confirmation before ending it.
  const sawLive = state.phase === 'Live'
  const confirmedLive = sawLive && state.encoderLastProgressAt !== null
  state.phase = 'Ending'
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
  if (!client && broadcast) error = 'Encoder stopped. Verify the event status in YouTube Studio.'
  if (client && broadcast && (!assignedSession || (!error && confirmedLive))) {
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
  scheduledSession = false
  assignedSession = false
  activeStreamId = ''
  broadcast = null
  cursor = null
  nextChat = nextStats = 0
  nextHealth = lastOutput = 0
  state = { ...initial(), channel: state.channel, subscribers: state.subscribers, error }
}

class AssignmentError extends Error {}

async function idleStream(c: yt.YtClient, id: string) {
  const stream = await yt.getStream(c, id)
  if (
    !stream ||
    stream.id !== id ||
    (stream.status !== 'inactive' && stream.status !== 'ready') ||
    (stream.health !== null && stream.health !== 'noData') ||
    stream.issues.length
  )
    throw new AssignmentError('Could not confirm an idle encoder for this event. Check YouTube Studio.')
  return stream
}

// A single YouTube ingest can be bound to multiple broadcasts, including ones
// that never appear on the calendar. Do not send to any shared assignment.
async function checkAssignment(c: yt.YtClient, eventId: string, streamId: string, verticalId?: string, bound = true) {
  const [upcoming, active] = await Promise.all([yt.listUpcomingCalendar(c), yt.listUpcomingCalendar(c, 'active')])
  const owners = upcoming.filter((b) => b.boundStreamId === streamId)
  if (
    (bound ? owners.length !== 1 || owners[0].id !== eventId : owners.length !== 0) ||
    active.some((b) => b.id === eventId || b.boundStreamId === streamId) ||
    (verticalId && [...upcoming, ...active].some((b) => b.boundStreamId === verticalId))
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
      if (!saved || saved.channelId !== channelId || saved.boundStreamId === data.verticalStreamId) throw Error()
      const available = await verticalStreams(c, channelId)
      const chosen = available.find((candidate) => candidate.id === data.verticalStreamId)
      if (!chosen) throw new AssignmentError('Select a separate idle vertical encoder in YouTube Studio.')
      // Never retain a key now dedicated to vertical as the default wide encoder.
      if (reusable && sameDestination(reusable, chosen)) reusable = undefined
      if (available.some((item) => item.id !== chosen.id && item.title === chosen.title))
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
      await checkAssignment(c, saved.id, streamId, portrait?.id)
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
      reusable ??= await yt.createStream(c)
      stream = reusable
      if (portrait && saved) {
        if (sameDestination(stream, portrait)) reusable = undefined
        await checkAssignment(c, saved.id, stream.id, portrait.id, false)
        await Promise.all([review(), checkVertical(stream)])
      }
      activeStreamId = stream.id
      broadcast =
        saved ??
        (await yt.createBroadcast(c, {
          title: listing.title,
          description: listing.description,
          privacy: data.privacy,
          latency: data.latency ?? 'low',
          dvr: true,
          madeForKids: data.madeForKids,
        }))
      if (broadcast.privacy !== data.privacy) throw Error()
      if (!scheduledSession && data.thumbnail)
        await yt.setThumbnail(c, broadcast.id, Buffer.from(data.thumbnail.split(',')[1], 'base64'))
      const bound = await yt.bindBroadcast(c, broadcast.id, stream.id)
      if (
        bound.id !== broadcast.id ||
        bound.privacy !== data.privacy ||
        (scheduledSession &&
          (bound.boundStreamId !== stream.id || bound.madeForKids !== data.madeForKids || !bound.autoStart))
      )
        throw Error()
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
    const proc = (processOut = spawn(
      encoder,
      encoderArgs(data.height, stream.ingestUrl, data.mp4 === true, data.rate),
      {
        stdio: ['pipe', 'ignore', 'pipe'],
      },
    ))
    observeEncoder(
      proc,
      (fps, kbps, changes) => {
        if (session === id && processOut === proc) {
          state.encoderFps = fps
          state.encoderKbps = kbps
          state.encoderDupFrames = changes?.duplicated ?? null
          state.encoderDropFrames = changes?.dropped ?? null
        }
      },
      (message) => {
        if (session === id && processOut === proc) void stop(message)
      },
      undefined,
      () => {
        if (session === id && processOut === proc) state.encoderLastProgressAt = lastOutput = Date.now()
      },
    )
    if (portrait) {
      try {
        vertical = startVerticalEncoder(encoder, portrait.ingestUrl, data, (issue) => {
          if (session === id && processOut === proc) {
            vertical = undefined
            state.verticalIssue = issue
          }
        })
      } catch {
        state.verticalIssue = 'The vertical encoder could not start. Check YouTube Studio.'
      }
    }
    state.phase = 'Starting'
    lastOutput = lastChunk = Date.now()
    automaticPoll = wantsOpeningPoll(data.openingPoll, data.madeForKids)
    chatClosed = data.madeForKids
    if (chatClosed) state.chatError = 'Live chat is unavailable on made-for-kids streams.'
    state.pollPending = automaticPoll
    return { id, handlesOpeningPoll: true, ...(vertical && { vertical: true }) }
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
  if (broadcast && processOut && now - lastChunk > 15000)
    return stop('No video received for 15 seconds. Encoder stopped.')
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
  if (s.phase === 'Live' && activeStreamId && now >= nextHealth) {
    nextHealth = now + healthInterval
    const check = ++healthRequest
    const streamId = activeStreamId
    // Health checks are independent of chat, ingestion and the encoder.
    void yt
      .getStream(c, streamId)
      .catch(() => null)
      .then((stream) => {
        if (client !== c || state !== s || !processOut || check !== healthRequest) return
        const health = stream?.id === streamId ? stream.health : null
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
    nextStats = now + (s.phase === 'Live' ? 10000 : 3000)
    const id = broadcast.id
    void yt
      .getBroadcast(c, id)
      .then((b) => {
        if (client !== c || s !== state || !processOut || !b) return
        if (b.id !== id || (scheduledSession && (b.channelId !== channelId || b.boundStreamId !== activeStreamId)))
          return stop('YouTube changed the stream assignment. Verify this event in YouTube Studio.')
        broadcast = b
        if (['complete', 'revoked'].includes(b.life)) return stop()
        if (b.life === 'live') {
          // A different encoder may have started while ours was opening.
          // Do not claim ownership or post an opening poll before local output.
          if (assignedSession && s.encoderLastProgressAt === null) return
          if (s.phase !== 'Live') queueReplay(b)
          s.phase = 'Live'
          s.watchUrl = yt.watchUrl(b.id)
          // A chat ID doesn't mean the chat can be read. Wait for a page.
          if (!b.liveChatId) s.chat = false
          if (automaticPoll && !b.liveChatId && !s.pollError)
            s.pollError = 'Opening poll waiting for YouTube live chat.'
        }
      })
      .catch(() => {
        if (client === c && state === s && processOut && s.phase !== 'Live') s.phase = 'Checking YouTube'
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
  if (s.phase === 'Live' && !chatClosed && broadcast.liveChatId && now >= nextChat) {
    const chatId = broadcast.liveChatId
    nextChat = Infinity
    try {
      const page = await yt.readChat(c, chatId, cursor)
      if (client !== c || state !== s || !processOut) return
      if (broadcast?.liveChatId !== chatId) {
        nextChat = 0
        cursor = null
        return
      }
      cursor = page.next
      nextChat = Date.now() + page.waitMs
      s.chat = !page.ended
      s.chatError = ''
      s.messages = Array.from(new Map([...s.messages, ...page.messages].map((m) => [m.id, m])).values()).slice(-200)
      for (const poll of page.polls ?? []) {
        if (poll.active) {
          s.poll = poll
          s.pollError = ''
        } else if (s.poll?.id === poll.id) s.poll = null
      }
      if (page.ended) {
        s.chat = false
        chatClosed = true
        s.chatError = 'Live chat has ended.'
      }
      if (automaticPoll && s.phase === 'Live') {
        automaticPoll = false
        s.pollPending = false
        if (!s.chat || s.poll)
          s.pollError = s.poll
            ? 'Opening poll skipped. Another poll is active.'
            : 'Opening poll skipped. Live chat has ended.'
        else
          void postPoll(c, s, chatId, openingPoll).catch((error) => {
            if (state === s && !s.poll) s.pollError = openingPollProblem(error)
          })
      }
    } catch (error) {
      if (client !== c || state !== s || !processOut) return
      if (error instanceof yt.YtError && ['liveChatEnded', 'liveChatDisabled'].includes(error.reason)) {
        // A moderator can re-enable chat during the same event. Don't replay
        // the opening poll or retry chats that have genuinely ended.
        chatClosed = error.reason === 'liveChatEnded'
        if (!chatClosed) nextChat = Date.now() + 30000
        automaticPoll = false
        cursor = null
        s.chat = false
        s.pollPending = false
        s.pollError = ''
        s.chatError = chatClosed
          ? 'Live chat has ended.'
          : 'Chat is off in YouTube Studio. Checking again in 30 seconds.'
      } else {
        nextChat = Date.now() + 15000
        s.chat = false
        s.chatError = 'Chat unavailable. Retrying…'
      }
    }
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
    s.poll = await yt.startChatPoll(c, chatId, data.question, data.options)
  } finally {
    s.pollPending = false
  }
}
setInterval(() => void update(), 1000).unref()

export class StaleAccount extends Error {}

export async function youtube(path: string, body: Buffer) {
  if (path === 'calendar') return calendar.run(JSON.parse(body.toString()))
  if (path === 'state') {
    const now = Date.now()
    const stalled = state.phase === 'Live' && lastOutput > 0 && now - lastOutput > 5000
    const stale = state.healthCheckedAt !== null && now - state.healthCheckedAt > staleAfter
    return {
      ...state,
      ...account.view(),
      channelId,
      calendarRevision: calendar.revision(),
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
    const options = (await verticalStreams(client, channelId)).map(({ id, title }) => ({ id, title }))
    if (revision !== account.view().accountRevision) throw new StaleAccount()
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
  if (path === 'stop' && processOut) {
    const requestId = JSON.parse(body.toString()).id
    if (!session || requestId !== session) throw Error()
    await stop()
    return {}
  }
  if (path === 'verticalStop' && session && processOut) {
    if (JSON.parse(body.toString()).id !== session) throw Error()
    vertical?.stop('Vertical output stopped. Check YouTube Studio.')
    return {}
  }
  if (path === 'verticalChunk/' + session && session && vertical) {
    await vertical.write(body)
    return {}
  }
  if (path === 'chunk/' + session && session && processOut?.stdin) {
    const pipe = processOut.stdin
    await new Promise<void>((resolve, reject) => pipe.write(body, (err) => (err ? reject(err) : resolve())))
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
