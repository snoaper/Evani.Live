// One private producer per broadcast. The Dynamic panel and its helper may
// restart mid-show. A replacement page gets the same agenda and spend limit.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  agendaFromText,
  cleanAgenda,
  type ProducerAction,
  type ProducerAgenda,
  type ProducerView,
} from '../shared/liveProducer'
import type { AgendaBrand } from '../shared/agendaPage'
import { WindowsAgenda } from './windowsAgenda'
import type { LiveChatMessage } from '../shared/liveStream'
import type { DirectorBoard, ProducerCommand, ProducerReply } from '../shared/windowsProducerIPC'
import { directorCommandOf, type DirectorCommand, type DirectorMode, type DirectorView } from '../shared/director'
import type { Rect } from '../shared/liveLayout'
import type { LineRpc } from './desktopProbeCore'
import { LiveProducer } from './liveProducer'
import { producerFrame, startProducerMedia } from './windowsProducerMedia'
import type { DirectorFeeds } from './windowsDirectorFeeds'

export interface WindowsProducerState {
  safe: boolean
  live: boolean
  hold?: string
  title: string
  chat: LiveChatMessage[]
  rpc: LineRpc | null
  micPipe: string | null
  picture: { source: string; pout: string; masks: Rect[] } | null
  director?: DirectorView & { id: string }
  programCamera?: number
  switching?: boolean
  feeds?: Pick<DirectorFeeds, 'sample' | 'stop'>
  command?(command: DirectorCommand): void
  disarm?(reason: string): void
  getBrand?: () => Promise<AgendaBrand>
}

// Keep private titles and device IDs on this computer. Revoke a peer even
// when an operator replaces a source while keeping the same slot number.
function selection(s: WindowsProducerState) {
  const d = s.director
  if (!d || d.mode === 'off' || !d.id || d.sources.some((x) => x.slot && x.ready === false)) return
  const slots = d.sources.flatMap(({ id, kind, slot }) =>
    id && (kind === 'camera' || kind === 'screen') && slot && Number.isInteger(slot) && slot >= 1 && slot <= 4
      ? [{ id, kind, slot }]
      : [],
  )
  if (
    !slots.length ||
    slots.length > 8 ||
    new Set(slots.map((x) => x.kind + x.slot)).size !== slots.length ||
    new Set(slots.map((x) => x.id)).size !== slots.length
  )
    return
  return { mode: d.mode, slots, signature: JSON.stringify([d.id, d.mode, slots]) }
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
  director?: NonNullable<ReturnType<typeof selection>>
  feeds?: WindowsProducerState['feeds']
  fresh?: { slots: Set<string>; at: number }
}

export class WindowsProducer {
  private readonly producer: LiveProducer
  private readonly agendaPage: WindowsAgenda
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
      if (saved?.seed === this.seed && Array.isArray(saved.topics))
        agenda = cleanAgenda({ topics: saved.topics, links: saved.links })
    } catch {
      /* No local edits yet. */
    }
    this.producer = new LiveProducer(agenda, changed)
    this.agendaPage = new WindowsAgenda(changed, this.state)
  }

  private saveTopics({ topics, links }: ProducerAgenda): void {
    // Only the topic names and approved links survive the broadcast. Progress, consent, captions,
    // frames, chat and suggestions are never saved in this file.
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file + '.tmp', JSON.stringify({ seed: this.seed, topics, links }), { mode: 0o600 })
      fs.renameSync(this.file + '.tmp', this.file)
      this.saveFailed = false
    } catch {
      this.saveFailed = true
    }
  }

  readyToDirect(mode?: DirectorMode): boolean {
    const p = this.peer
    return !!p && p.phase === 'connected' && this.allowed(p) && (mode !== 'auto' || this.producer.view().screen)
  }

  private disarm(s: WindowsProducerState, reason: string) {
    if (s.director && s.director.mode !== 'off') s.disarm?.(reason)
  }

  sync(action?: ProducerAction): ProducerView | undefined {
    if (this.closed) return
    let s = this.state()
    let director = selection(s)
    if (
      s.director &&
      s.director.mode !== 'off' &&
      (!director ||
        (director.mode === 'auto' &&
          (!s.feeds || !this.producer.view().screen || (action?.type === 'screen' && !action.on))))
    ) {
      this.disarm(s, 'Director off. Check video sharing and selected sources.')
      s = this.state()
      director = undefined
    }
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
      screenAvailable: (!!s.picture && !this.unavailable) || !!(director && s.feeds),
      director: director?.mode,
    })
    // Let a last click on Pause take effect even if the display was lost
    // between the click and this message arriving from the panel.
    if (
      action &&
      (action.type === 'agenda'
        ? s.safe
        : (action.type === 'enable' || action.type === 'screen') && (!action.on || (s.safe && s.live)))
    ) {
      const previous = this.producer.view().agenda
      this.producer.act(action)
      if (
        action.type === 'agenda' &&
        (this.saveFailed ||
          JSON.stringify([previous.topics, previous.links]) !==
            JSON.stringify([action.agenda.topics, action.agenda.links]))
      ) {
        this.saveTopics(this.producer.view().agenda)
      }
    }
    const view = this.producer.view()
    const screen = view.screen && !!view.screenAvailable
    if (!view.active || !s.safe || !s.live || s.hold || !s.rpc || !s.micPipe) {
      this.stopPeer()
      this.disarm(s, 'Director off. Start again when Producer is listening.')
    } else {
      const feeds = director && screen ? s.feeds : undefined
      if (
        this.peer &&
        (this.peer.screen !== screen ||
          this.peer.director?.signature !== director?.signature ||
          this.peer.feeds !== feeds)
      ) {
        this.stopPeer()
        this.producer.status('closed')
      }
      const context = this.producer.peerContext()
      const snapshot = JSON.stringify(context)
      if (!this.peer) {
        const peer: Peer = {
          id: randomUUID(),
          screen,
          context: snapshot,
          phase: 'starting',
          director,
          feeds,
        }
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
    const current = this.producer.view()
    current.agendaPage = this.agendaPage.sync(s, current.agenda, action)
    if (!s.safe) return
    const d = s.director && this.state().director
    if (d) current.director = { mode: d.mode, status: d.status, sources: d.sources, ready: this.readyToDirect() }
    return this.saveFailed ? { ...current, status: current.status + ' · Agenda edits could not be saved.' } : current
  }

  private post(command: ProducerCommand): void {
    if (!this.send(command)) this.fail('Studio disconnected. Restart Producer to retry.')
  }

  private allowed(peer: Peer, state = this.state()): boolean {
    const view = this.producer.view()
    const authorized = selection(state)
    return (
      this.peer === peer &&
      !this.closed &&
      state.safe &&
      state.live &&
      !state.hold &&
      !!state.rpc &&
      !!state.micPipe &&
      view.active &&
      peer.director?.signature === authorized?.signature &&
      peer.feeds === (authorized && peer.screen ? state.feeds : undefined) &&
      peer.screen === (view.screen && ((!!state.picture && !this.unavailable) || !!(authorized && state.feeds)))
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
          this.disarm(this.state(), 'Director off. Producer connection ended.')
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
        break
      }
      case 'agenda':
      case 'direct': {
        const now = Date.now()
        if (
          peer.phase !== 'connected' ||
          typeof r.at !== 'number' ||
          !Number.isSafeInteger(r.at) ||
          r.at > now + 250 ||
          now - r.at > 1500
        )
          break
        if (r.type === 'agenda') {
          if (typeof r.visible === 'boolean') {
            this.sync({ type: 'agendaPage', visible: r.visible })
            this.changed()
          }
          break
        }
        if (!peer.director || !('command' in r)) break
        const command = directorCommandOf(r.command)
        if (!command) break
        const state = this.state()
        const kind = command.shot === 'host' ? 'camera' : command.shot
        const slot = command.slot ?? 1
        if (kind === 'camera' || kind === 'screen') {
          if (!slot || !state.director?.sources.some((x) => x.slot === slot && x.kind === kind && x.ready !== false))
            break
          if (
            command.origin === 'auto' &&
            (!peer.fresh || now - peer.fresh.at > 2500 || !peer.fresh.slots.has(kind + slot))
          )
            break
        }
        if (command.origin === 'auto' && (!peer.screen || peer.director.mode !== 'auto')) break
        if (this.allowed(peer, state)) state.command?.(command)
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
    if (peer.capturing || !s.rpc || !this.allowed(peer, s) || !peer.screen) return
    peer.capturing = true
    try {
      if (peer.director && peer.feeds) {
        const at = Date.now()
        const [program, frames] = await Promise.all([
          s.picture && !this.unavailable ? producerFrame(s.rpc, s.picture.pout, s.picture.masks) : null,
          peer.feeds.sample(peer.director.slots.map((x) => x.id)).catch(() => []),
        ])
        const now = this.state()
        if (!this.allowed(peer, now)) return
        // Never keep a stale board on screen. Clear it during transitions,
        // including a restore back to the operator's original scene.
        const received = Date.now()
        const fresh = !s.switching && !now.switching && received - at < 1200
        const sources: DirectorBoard['sources'] = []
        for (const { kind, slot } of fresh ? peer.director.slots : []) {
          const item = frames.find((f) => f.kind === kind && f.slot === slot)
          if (!item || !item.data.startsWith('data:image/jpeg;base64,/9j/') || item.data.length >= 400000) continue
          sources.push({ kind, slot, data: item.data })
        }
        let visible = fresh && JSON.stringify(now.picture) === JSON.stringify(s.picture) ? program : null
        if (!s.picture && !now.picture && s.programCamera && now.programCamera === s.programCamera)
          visible = sources.find((x) => x.kind === 'camera' && x.slot === s.programCamera)?.data ?? null
        peer.fresh = { at, slots: new Set(sources.map((x) => x.kind + x.slot)) }
        this.post({ id: peer.id, type: 'board', board: { program: visible, sources }, at: fresh ? at : received })
        if (sources.length || now.switching || s.switching) peer.missing = 0
        else if (peer.director.mode === 'auto' && this.peer === peer) {
          peer.missing = (peer.missing ?? 0) + 1
          if (peer.missing >= 4) {
            this.disarm(now, 'Auto off. No approved sources supplied live pictures.')
            this.sync()
            this.changed()
          }
        }
        return
      }
      if (!s.picture) return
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
    peer.feeds?.stop()
    this.send({ type: 'close', id: peer.id })
  }

  fail(message: string): void {
    this.stopPeer()
    if (!this.closed) this.disarm(this.state(), 'Director off. Producer stopped.')
    if (!this.closed && this.producer.view().enabled) this.producer.fail(message)
  }

  dispose(): void {
    this.closed = true
    this.stopPeer()
    this.agendaPage.dispose()
    this.producer.dispose()
  }
}
