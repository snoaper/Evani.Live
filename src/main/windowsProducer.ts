// One private producer per broadcast. The Dynamic panel and its helper may
// restart mid-show. A replacement page gets the same agenda and spend limit.
import { randomUUID } from 'node:crypto'
import {
  agendaFromText,
  cleanAgenda,
  type ProducerAction,
  type ProducerAgenda,
  type ProducerView,
} from '../shared/liveProducer'
import type { AgendaBrand } from '../shared/agendaPage'
import type { GuidedHost } from '../shared/guidedShow'
import { WindowsAgenda } from './windowsAgenda'
import { WindowsGuidedShow } from './windowsGuidedShow'
import { loadWindowsLineup, saveLiveAgenda } from './windowsLineup'
import { windowsAgendaTemplates } from './windowsAgendaTemplates'
import type { LiveChatMessage } from '../shared/liveStream'
import type { DirectorBoard, ProducerCommand, ProducerReply } from '../shared/windowsProducerIPC'
import { directorCommandOf, type DirectorCommand, type DirectorMode, type DirectorView } from '../shared/director'
import type { Rect } from '../shared/liveLayout'
import type { LineRpc } from './desktopProbeCore'
import { LiveProducer } from './liveProducer'
import { windowsProducerKey } from './windowsProducerKey'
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
  guided?: GuidedHost
  director?: DirectorView & { id: string }
  programCamera?: number
  switching?: boolean
  feeds?: Pick<DirectorFeeds, 'sample' | 'stop'>
  command?(command: DirectorCommand): void
  hostSpeech?(text: string, boundary: boolean): void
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
  follow?: { run: string; seq: number }
}

export class WindowsProducer {
  private readonly producer: LiveProducer
  private readonly agendaPage: WindowsAgenda
  private readonly guided: WindowsGuidedShow
  private readonly templates: ReturnType<typeof windowsAgendaTemplates>
  private readonly saveAgenda: (agenda: ProducerAgenda) => void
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
    // An explicitly saved lineup survives playlist edits. Older agendas and
    // Dynamic-only edits still follow the playlist revision.
    const playlist = plan?.playlist ?? ''
    this.saveAgenda = (agenda) => saveLiveAgenda(dir, projectId, plan?.id, playlist, agenda)
    const prepared = loadWindowsLineup(dir, projectId, plan?.id, playlist)?.segments
    const agenda = prepared
      ? cleanAgenda({ topics: prepared.map((r) => r.topic), links: prepared.map((r) => r.link) })
      : agendaFromText(playlist)
    this.producer = new LiveProducer(agenda, changed, { keyGetter: windowsProducerKey })
    this.agendaPage = new WindowsAgenda(changed, this.state)
    this.guided = new WindowsGuidedShow(
      this.state,
      changed,
      (agenda) => {
        this.producer.act({ type: 'agenda', agenda })
        this.sync()
      },
      prepared,
    )
    this.templates = windowsAgendaTemplates(dir, projectId)
  }

  private saveTopics(agenda: ProducerAgenda): void {
    // Keep saved lineup scripts with their matching topics. Progress, consent,
    // captions, frames, chat and suggestions never go into the lineup.
    try {
      this.saveAgenda(agenda)
      this.saveFailed = false
    } catch {
      this.saveFailed = true
    }
  }

  readyToDirect(mode?: DirectorMode): boolean {
    const p = this.peer
    return (
      !this.guided.locked &&
      !!p &&
      p.phase === 'connected' &&
      this.allowed(p) &&
      (mode !== 'auto' || this.producer.view().screen)
    )
  }

  private disarm(s: WindowsProducerState, reason: string) {
    if (s.director && s.director.mode !== 'off') s.disarm?.(reason)
  }

  private videoAvailable(s: WindowsProducerState, selected: ReturnType<typeof selection>) {
    // A guided cut briefly withdraws the program relay. Keep the existing
    // transport through that gap, never transmitting an intermediate frame.
    if (s.switching && this.peer && !selected) return this.peer.screen
    return (!!s.picture && !this.unavailable) || !!(selected && s.feeds)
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
      screenAvailable: this.videoAvailable(s, director),
      director: director?.mode,
    })
    if (this.guided.locked && (action?.type === 'agenda' || (action?.type === 'agendaTemplate' && action.op === 'use')))
      action = undefined
    if (s.safe && action?.type === 'agendaTemplate') {
      const current = this.producer.view().agenda
      const loaded = this.templates.apply(action, current)
      if (loaded) {
        // A template change must never trigger a page design or open a preview.
        this.agendaPage.sync(s, current, { type: 'agendaPage', visible: false })
        action = { type: 'agenda', agenda: loaded }
      }
    }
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
      // Only a playing private teleprompter subscribes. Rotate the token on
      // resume to discard pending fragments without restarting the paid peer.
      if (this.peer && !!s.hostSpeech !== !!this.peer.follow) {
        this.peer.follow = s.hostSpeech ? { run: randomUUID(), seq: 0 } : undefined
        this.post({ type: 'follow', id: this.peer.id, run: this.peer.follow?.run ?? null })
      }
    }
    const current = this.producer.view()
    const guided = this.guided.sync(s, current.agenda, action?.type === 'guided' ? action : undefined)
    if (guided) current.guided = guided
    current.agendaPage = this.agendaPage.sync(s, current.agenda, action)
    if (!s.safe) return
    current.agendaTemplates = this.templates.view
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
      peer.screen === (view.screen && this.videoAvailable(state, authorized))
    )
  }

  // Called only by the checked studio main-frame IPC handler. A report for a
  // replaced peer cannot affect this broadcast or create another paid session.
  async reply(raw: unknown): Promise<string | null> {
    const peer = this.peer
    const r = raw as Partial<ProducerReply> | null
    if (!peer || r?.id !== peer.id) return null
    const current = this.state()
    if (!this.allowed(peer, current)) return null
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
      case 'hostSpeech':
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
        if (r.type === 'hostSpeech') {
          const follow = peer.follow
          if (
            !follow ||
            !current.hostSpeech ||
            r.run !== follow.run ||
            typeof r.seq !== 'number' ||
            !Number.isSafeInteger(r.seq) ||
            r.seq <= follow.seq ||
            typeof r.text !== 'string' ||
            !r.text ||
            r.text.length > 4096 ||
            typeof r.boundary !== 'boolean'
          )
            break
          const boundary = r.boundary || !follow.seq || r.seq !== follow.seq + 1
          follow.seq = r.seq
          current.hostSpeech(r.text, boundary)
          break
        }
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
      if (!s.picture || s.switching) return
      const { pout, masks } = s.picture
      const data = await producerFrame(s.rpc, pout, masks)
      if (this.peer !== peer) return
      const now = this.state()
      if (now.switching || !this.allowed(peer, now) || JSON.stringify(now.picture) !== JSON.stringify(s.picture)) return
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
    this.guided.dispose()
    this.stopPeer()
    this.agendaPage.dispose()
    this.producer.dispose()
  }
}
