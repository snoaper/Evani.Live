// One private producer per broadcast. The Dynamic panel and its helper may
// restart mid-show. A replacement page gets the same agenda and spend limit.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { agendaFromText, cleanAgenda, type ProducerAction, type ProducerView } from '../shared/liveProducer'
import type { LiveChatMessage } from '../shared/liveStream'
import type { ProducerCommand, ProducerReply } from '../shared/windowsProducerIPC'
import type { Rect } from '../shared/liveLayout'
import type { LineRpc } from './desktopProbeCore'
import { LiveProducer } from './liveProducer'
import { producerFrame, startProducerMedia } from './windowsProducerMedia'

export interface WindowsProducerState {
  safe: boolean
  live: boolean
  hold?: string
  title: string
  chat: LiveChatMessage[]
  rpc: LineRpc | null
  micPipe: string | null
  picture: { source: string; pout: string; masks: Rect[] } | null
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
interface Peer {
  id: string
  screen: boolean
  context: string
  phase: 'starting' | 'negotiating' | 'answered' | 'connected'
  deadline?: NodeJS.Timeout
  frames?: NodeJS.Timeout
  microphone?: ReturnType<typeof startProducerMedia>
  capturing?: boolean
  missing?: number
}

export class WindowsProducer {
  private readonly producer: LiveProducer
  private readonly file: string
  private readonly seed: string
  private saveFailed = false
  private closed = false
  private peer?: Peer
  private unavailable?: { source: string; pout: string }

  constructor(
    dir: string,
    projectId: string,
    plan: { id: string; playlist: string } | undefined,
    private readonly state: () => WindowsProducerState,
    private readonly changed: () => void,
    private readonly send: (command: ProducerCommand) => boolean,
  ) {
    // Keep edits separate from the public listing, private Planner notes and
    // the original playlist. A revised playlist replaces the old topic list.
    const playlist = plan?.playlist ?? ''
    this.seed = digest(playlist)
    this.file = path.join(dir, 'agendas', digest(JSON.stringify([projectId, plan?.id])) + '.json')
    let agenda = agendaFromText(playlist)
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (saved?.seed === this.seed && Array.isArray(saved.topics)) agenda = cleanAgenda({ topics: saved.topics })
    } catch {
      /* No local edits yet. */
    }
    this.producer = new LiveProducer(agenda, changed)
  }

  private saveTopics(topics: string[]): void {
    // Only the topic names survive the broadcast. Progress, consent, captions,
    // frames, chat and suggestions are never saved in this file.
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file + '.tmp', JSON.stringify({ seed: this.seed, topics }), { mode: 0o600 })
      fs.renameSync(this.file + '.tmp', this.file)
      this.saveFailed = false
    } catch {
      this.saveFailed = true
    }
  }

  sync(action?: ProducerAction): ProducerView | undefined {
    if (this.closed) return
    const s = this.state()
    if (
      this.unavailable &&
      ((action?.type === 'screen' && action.on) ||
        action?.type === 'enable' ||
        (s.picture && (s.picture.source !== this.unavailable.source || s.picture.pout !== this.unavailable.pout)))
    ) {
      this.unavailable = undefined
    }
    this.producer.context({
      safe: s.safe,
      live: s.live,
      hold: s.hold,
      mic: !!s.micPipe,
      title: s.title,
      chat: s.chat,
      screenAvailable: !!s.picture && !this.unavailable,
    })
    // Let a last click on Pause take effect even if the display was lost
    // between the click and this message arriving from the panel.
    if (action && (action.type === 'agenda' ? s.safe : !action.on || (s.safe && s.live))) {
      const previous = this.producer.view().agenda.topics
      this.producer.act(action)
      if (
        action.type === 'agenda' &&
        (this.saveFailed || JSON.stringify(previous) !== JSON.stringify(action.agenda.topics))
      ) {
        this.saveTopics(action.agenda.topics)
      }
    }
    const view = this.producer.view()
    const screen = view.screen && !!view.screenAvailable
    if (!view.active || !s.safe || !s.live || s.hold || !s.rpc || !s.micPipe) {
      this.stopPeer()
    } else {
      if (this.peer && this.peer.screen !== screen) this.stopPeer()
      const context = this.producer.peerContext()
      const snapshot = JSON.stringify(context)
      if (!this.peer) {
        const peer: Peer = { id: randomUUID(), screen, context: snapshot, phase: 'starting' }
        this.peer = peer
        peer.deadline = setTimeout(() => {
          if (peer === this.peer) this.fail('Producer connection timed out. Restart to retry.')
        }, 25_000).unref()
        this.post({ type: 'start', id: peer.id, screen, context })
      } else if (snapshot !== this.peer.context) {
        this.peer.context = snapshot
        this.post({ type: 'context', id: this.peer.id, context })
      }
    }
    if (!s.safe) return
    const current = this.producer.view()
    return this.saveFailed ? { ...current, status: current.status + ' · Agenda edits could not be saved.' } : current
  }

  private post(command: ProducerCommand): void {
    if (!this.send(command)) this.fail('Studio disconnected. Restart Producer to retry.')
  }

  private allowed(peer: Peer, state = this.state()): boolean {
    const view = this.producer.view()
    return (
      this.peer === peer &&
      !this.closed &&
      state.safe &&
      state.live &&
      !state.hold &&
      !!state.rpc &&
      !!state.micPipe &&
      view.active &&
      peer.screen === (view.screen && !!state.picture && !this.unavailable)
    )
  }

  // Called only by the checked studio main-frame IPC handler. A report for a
  // replaced peer cannot affect this broadcast or create another paid session.
  async reply(raw: unknown): Promise<string | null> {
    const peer = this.peer
    const r = raw as Partial<ProducerReply> | null
    if (!peer || r?.id !== peer.id || !this.allowed(peer)) return null
    switch (r.type) {
      case 'offer': {
        if (peer.phase !== 'starting' || typeof r.sdp !== 'string' || r.sdp.length > 65_536 || !/^v=0\r?\n/.test(r.sdp))
          return null
        peer.phase = 'negotiating'
        try {
          const answer = await this.producer.exchange(r.sdp)
          if (!this.allowed(peer)) return null
          peer.phase = 'answered'
          return answer
        } catch {
          if (peer === this.peer && this.producer.view().active)
            this.fail('Producer connection failed. Restart to retry.')
        }
        break
      }
      case 'status': {
        if (r.status === 'connected' && peer.phase === 'answered') {
          clearTimeout(peer.deadline)
          peer.phase = 'connected'
          this.producer.status('connected')
          this.startMedia(peer)
        } else if (r.status === 'error' || r.status === 'closed') {
          this.stopPeer()
          this.producer.status(r.status === 'closed' && peer.phase === 'connected' ? 'closed' : 'error')
          this.sync()
        }
        break
      }
      case 'cue': {
        if (peer.phase !== 'connected' || !r.cue) break
        const { kind, text } = r.cue
        if (
          (kind === 'check' || kind === 'chat' || kind === 'try') &&
          typeof text === 'string' &&
          text.trim() &&
          text.length <= 240
        ) {
          this.producer.cue({ kind, text })
        }
      }
    }
    return null
  }

  private startMedia(peer: Peer): void {
    const s = this.state()
    if (!s.rpc || !s.micPipe || !this.allowed(peer, s)) return
    peer.microphone = startProducerMedia({
      rpc: s.rpc,
      micPipe: s.micPipe,
      onPCM: (data) => {
        if (this.allowed(peer)) this.post({ id: peer.id, type: 'audio', data, at: Date.now() })
      },
      onError: (message) => {
        if (this.peer === peer) this.fail(message)
      },
    })
    if (peer.screen && this.allowed(peer)) {
      peer.frames = setInterval(() => void this.sample(peer), 1000).unref()
      void this.sample(peer)
    }
  }

  private async sample(peer: Peer): Promise<void> {
    const s = this.state()
    if (peer.capturing || !s.rpc || !s.picture || !this.allowed(peer, s)) return
    peer.capturing = true
    try {
      const { pout, masks } = s.picture
      const data = await producerFrame(s.rpc, pout, masks)
      if (this.peer !== peer) return
      const now = this.state()
      if (!this.allowed(peer, now) || JSON.stringify(now.picture) !== JSON.stringify(s.picture)) return
      if (data) {
        peer.missing = 0
        this.post({ id: peer.id, type: 'frame', data, at: Date.now() })
      } else {
        peer.missing = (peer.missing ?? 0) + 1
        if (peer.missing < 4) return
        // A seed-only or stalled relay has no safe picture. Stop paying for
        // video until the host retries or switches to a different source.
        this.unavailable = { source: s.picture.source, pout }
        this.sync()
        this.changed()
      }
    } finally {
      peer.capturing = false
    }
  }

  private stopPeer(): void {
    const peer = this.peer
    if (!peer) return
    this.peer = undefined
    clearTimeout(peer.deadline)
    clearInterval(peer.frames)
    peer.microphone?.stop()
    this.send({ type: 'close', id: peer.id })
  }

  fail(message: string): void {
    this.stopPeer()
    if (!this.closed && this.producer.view().enabled) this.producer.fail(message)
  }

  dispose(): void {
    this.closed = true
    this.stopPeer()
    this.producer.dispose()
  }
}
