import {
  agendaLabel,
  cleanAgenda,
  PRODUCER_LIMIT,
  type ProducerAgenda,
  type ProducerAction,
  type ProducerCue,
  type ProducerView,
  type PeerContext,
} from '../shared/liveProducer'
import { exchangeProducer, ProducerModelError } from './producerModel'
import type { DirectorMode } from '../shared/director'

type Context = {
  live: boolean
  safe: boolean
  hold?: string
  mic: boolean
  title: string
  screenAvailable?: boolean
  director?: DirectorMode
  chat: { id: string; author: string; text: string; at: number; mine?: boolean }[]
}
type Options = { key?: string; keyGetter?: () => string; exchange?: typeof exchangeProducer; now?: () => number }
type Connection = { at: number; video: boolean; abort: AbortController; connected: boolean }
const kinds = ['check', 'chat', 'try']
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
// GPT-Live 1.2 active session rates, USD. A default-start session incurs a
// 15 second minimum. Allow for transport teardown before refusing a renewal.
const charge = (video: boolean, seconds: number) => (Math.max(15, Math.ceil(seconds)) * (video ? 0.07 : 0.05)) / 60
const reserve = 10

// One instance per broadcast, including interruptions. The transport lives
// in the operator's renderer. Only this process holds the OpenAI credential.
export class LiveProducer {
  private env: Context = { live: false, safe: false, mic: false, title: '', chat: [] }
  private agenda: ProducerAgenda
  private enabled = false
  private screen = false
  private disposed = false
  private spend = 0
  private problem = ''
  private started = 0
  private connection?: Connection
  private timer?: ReturnType<typeof setInterval>
  private cues: (ProducerCue & { at: number })[] = []
  private recent: { at: number; text: string }[] = []
  private attempts: number[] = []
  private readonly keyGetter: () => string
  private get key() {
    return this.keyGetter()
  }
  private readonly negotiate: typeof exchangeProducer
  private readonly now: () => number

  constructor(
    agenda: ProducerAgenda,
    private readonly changed: () => void,
    opts: Options = {},
  ) {
    this.agenda = cleanAgenda(agenda)
    this.keyGetter = opts.keyGetter ?? (() => (opts.key ?? process.env.EVANI_OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? '').trim())
    this.negotiate = opts.exchange ?? exchangeProducer
    this.now = opts.now ?? Date.now
  }
  private blocked() {
    if (this.disposed) return 'Stopped'
    if (!this.key) return 'Connect an OpenAI API key to use Producer.'
    if (this.problem) return this.problem
    if (!this.enabled) return 'Off'
    if (!this.env.safe) return 'Private display required'
    if (!this.env.live) return 'Waiting for stream'
    if (this.env.hold) return this.env.hold
    if (!this.env.mic) return 'Paused · mic off'
    return ''
  }
  private estimate(extra = 0) {
    const c = this.connection
    return this.spend + (c ? charge(c.video, (this.now() - c.at) / 1000 + extra) : 0)
  }
  view(): ProducerView {
    const blocked = this.blocked()
    return {
      enabled: this.enabled,
      active: !blocked,
      listening: !blocked && !!this.connection?.connected,
      ready: !!this.key,
      screen: this.screen,
      screenAvailable: this.env.screenAvailable,
      cost: this.estimate(),
      status: blocked || (this.connection?.connected ? 'Listening' : 'Connecting…'),
      agenda: this.agenda,
      cues: blocked ? [] : this.cues.filter((c) => this.now() - c.at < 15000).map(({ kind, text }) => ({ kind, text })),
    }
  }
  act(action: ProducerAction) {
    if (this.disposed) return
    if (action.type === 'agenda') {
      const next = cleanAgenda(action.agenda)
      if (JSON.stringify(this.agenda) === JSON.stringify(next)) return
      this.agenda = next
      this.cues = []
      this.started = this.now()
    } else if (action.type === 'enable') {
      if (action.on && !this.key) return
      if (action.on === this.enabled && !this.problem) return
      this.enabled = action.on
      this.problem = ''
      if (action.on) this.started = this.now()
      else this.end()
    } else if (action.type === 'screen') {
      if (action.on === this.screen) return
      this.screen = action.on
      if (this.env.screenAvailable) this.end()
    } else return // Director actions are checked by the live host, never by the peer.
    this.changed()
  }
  context(ctx: Context) {
    if (this.disposed) return
    const blocked = this.blocked()
    const changedMode = this.env.director !== ctx.director
    this.env = ctx
    if (this.blocked()) this.end()
    else if (blocked) this.started = this.now()
    else if (this.connection && (changedMode || this.connection.video !== !!(this.screen && ctx.screenAvailable)))
      this.end()
  }
  peerContext(): PeerContext {
    if (this.blocked()) return { title: '', topic: '', next: '', chat: [] }
    const { topics, done, current } = this.agenda
    const now = this.now()
    return {
      title: this.env.title.slice(0, 120),
      ...(this.env.director && this.env.director !== 'off' ? { director: this.env.director } : {}),
      topic: agendaLabel(topics[current] || '', ''),
      next: agendaLabel(topics.find((_, i) => i > current && !done[i]) || '', ''),
      chat: this.env.chat
        .filter((m) => !m.mine && m.at >= Math.max(now - 25000, this.started) && m.at <= now + 2000 && m.text.trim())
        .slice(-5)
        .map((m) => ({ id: m.id.slice(0, 120), text: m.text.replace(/@[\p{L}\p{N}_-]+/gu, '@viewer').slice(0, 150) })),
    }
  }
  async exchange(sdp: string): Promise<string> {
    const video = this.screen && !!this.env.screenAvailable
    if (
      this.blocked() ||
      this.connection ||
      typeof sdp !== 'string' ||
      sdp.length > 65536 ||
      /^m=video\s/m.test(sdp) !== video
    )
      throw Error('Producer is not ready.')
    const now = this.now()
    this.attempts = this.attempts.filter((at) => now - at < 60000)
    if (this.attempts.length >= 5 || this.spend + charge(video, 15 + reserve) > PRODUCER_LIMIT) {
      this.fail(
        this.attempts.length >= 5
          ? 'Reconnect limit. Try again in a minute.'
          : 'Producer stopped at the $20 stream limit.',
      )
      throw Error('Producer limit reached.')
    }
    this.attempts.push(now)
    const c: Connection = { at: now, video, connected: false, abort: new AbortController() }
    this.connection = c
    this.timer = setInterval(() => {
      if (this.estimate(reserve) >= PRODUCER_LIMIT) this.fail('Producer stopped at the $20 stream limit.')
      else if (!c.connected && this.now() - c.at > 20000) this.fail('GPT-Live did not connect. Try again.')
      else this.changed()
    }, 1000).unref()
    try {
      const answer = await this.negotiate(this.key, sdp, this.peerContext(), c.abort.signal)
      if (c !== this.connection || this.blocked()) throw Error()
      return answer
    } catch (error) {
      if (this.connection === c) {
        const status = error instanceof ProducerModelError ? error.status : 0
        if (status >= 400 && status < 500) this.end(false)
        this.fail(
          status === 401
            ? 'Check your OpenAI API key.'
            : status === 429
              ? 'Check API credits or rate limits.'
              : status === 403 || status === 404
                ? 'Check GPT-Live 1.2 access.'
                : 'Could not connect to GPT-Live. Try again.',
        )
      }
      throw Error('GPT-Live connection failed.')
    }
  }
  cue(cue: ProducerCue) {
    if (
      this.blocked() ||
      !this.connection?.connected ||
      !cue ||
      !kinds.includes(cue.kind) ||
      typeof cue.text !== 'string'
    )
      return
    const at = this.now(),
      text = cue.text.replace(/\s+/gu, ' ').trim()
    if (!text || text.length > 180 || (cue.kind === 'chat' && !this.peerContext().chat.length)) return
    this.recent = this.recent.filter((x) => at - x.at < 90000)
    if (this.recent.some((c) => normalize(c.text) === normalize(text))) return
    this.recent.push({ text, at })
    this.cues = this.cues.filter((x) => x.kind !== cue.kind)
    this.cues.push({ kind: cue.kind, text, at })
    this.cues.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind))
    this.changed()
  }
  status(state: 'connected' | 'closed' | 'error') {
    if (this.blocked()) return
    if (state === 'error') return this.fail('GPT-Live disconnected. Try again.')
    if (state === 'closed') this.end()
    if (state === 'connected' && this.connection) this.connection.connected = true
    this.changed()
  }
  fail(message: string) {
    if (this.disposed) return
    this.problem = message
    this.enabled = false
    this.end()
    this.changed()
  }
  private end(bill = true) {
    this.cues = []
    if (!this.connection) return
    if (bill) this.spend = this.estimate()
    this.connection.abort.abort()
    this.connection = undefined
    clearInterval(this.timer)
  }
  dispose() {
    this.disposed = true
    this.enabled = false
    this.end()
    this.env = { ...this.env, chat: [] }
    this.recent = []
  }
}
