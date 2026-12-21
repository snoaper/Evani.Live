import { agendaLink } from '../shared/agendaLinks'
import type { GuidedAction, GuidedHost, GuidedView } from '../shared/guidedShow'
import type { ProducerAgenda } from '../shared/liveProducer'
import type { LineupSegment } from '../shared/windowsLineup'
import type { WindowsProducerState } from './windowsProducer'

type State = Pick<WindowsProducerState, 'guided' | 'safe' | 'live' | 'hold' | 'director'>
const shape = (a: ProducerAgenda) => JSON.stringify([a.topics, a.links])
const progress = (a: ProducerAgenda) => JSON.stringify([a.current, a.done])
const roster = (h: GuidedHost) => JSON.stringify([h.revision, h.linkId, h.sources.map((s) => s.id)])
const manual = (id: string) => id === '@keep' || id === '@original'

// One private run for this broadcast. Neither an agenda file nor a template
// can ever authorize a shot. The host checks approval again during the cut.
export class WindowsGuidedShow {
  private plan = ''
  private position = ''
  private permissions = ''
  private targets: string[] = []
  private scripts?: string[]
  private hadLink = false
  private revision = 1
  private phase: GuidedView['phase'] = 'ready'
  private busy = false
  private note = ''
  private switched = false
  private interactive = false
  private disposed = false

  constructor(
    private readonly state: () => State,
    private readonly changed: () => void,
    private readonly advance: (a: ProducerAgenda) => void,
    private readonly prepared: LineupSegment[] = [],
  ) {}

  get locked() {
    return this.busy || this.phase === 'running' || this.phase === 'away'
  }

  dispose() {
    this.disposed = true
    this.revision++
  }

  sync(s: State, a: ProducerAgenda, command?: GuidedAction): GuidedView | undefined {
    if (this.disposed) return
    const host = s.guided
    if ((!s.safe || !host) && this.permissions) {
      this.permissions = ''
      this.revision++
      if (this.phase === 'running') this.phase = 'away'
    }
    if (!s.safe || !host) return
    if (shape(a) !== this.plan) {
      this.plan = shape(a)
      this.phase = 'ready'
      const available = [...this.prepared]
      const rows = a.topics.map((topic, i) => {
        const index = available.findIndex((r) => r.topic === topic && (r.link || '') === (a.links?.[i] || ''))
        return index >= 0 ? available.splice(index, 1)[0] : undefined
      })
      this.targets = rows.map((r) => {
        const id = r?.target
        if (!id || id === '@keep' || id === '@original' || id === '@link') return id || '@keep'
        return id === '@camera' ? '@camera' : '@screen'
      })
      this.scripts = rows.some((r) => r?.script) ? rows.map((r) => r?.script ?? '') : undefined
      this.note = ''
      this.revision++
    }
    if (progress(a) !== this.position) {
      this.position = progress(a)
      this.phase = 'ready'
      this.revision++
    }
    if (this.permissions !== roster(host)) {
      this.interactive = false
      this.permissions = roster(host)
      this.revision++
      const revoked = (id: string) => !id.startsWith('@') || (this.hadLink && id === '@link')
      if (this.targets.some(revoked)) {
        this.targets = this.targets.map((id) => (revoked(id) ? '@missing' : id))
        this.note = 'Sources changed. Reassign missing shots or choose Keep current view.'
      }
      this.hadLink = !!host.linkId
    }
    if (command && command.revision === this.revision && !this.busy && a.topics.length) {
      this.revision++
      if (command.op === 'assign') {
        const { index, target } = command
        if (index < this.targets.length && this.resolve(host, a, index, target)) {
          this.targets[index] = target
          this.note = 'Segment saved for this show.'
        } else this.note = 'Choose a currently approved source for this segment.'
      } else if (command.op === 'interact') {
        if (this.phase === 'running' && this.interactive && s.live)
          this.note = host.bringForward?.() ? '' : 'The show window is unavailable.'
      } else if (a.current < a.topics.length) {
        this.run(host, a, command.op)
      }
    }
    return {
      sources: host.sources,
      linksReady: !!host.linkId && host.sources.some((x) => x.id === host.linkId && x.kind === 'screen'),
      interactive: !!(host.bringForward && this.interactive && this.phase === 'running'),
      targets: [...this.targets],
      scripts: this.scripts,
      phase: this.phase,
      revision: this.revision,
      busy: this.busy,
      note: this.note,
    }
  }

  private resolve(host: GuidedHost, a: ProducerAgenda, index: number, target = this.targets[index]) {
    if (manual(target)) return { id: target === '@keep' ? target : '', url: undefined }
    if (target === '@link') {
      const url = agendaLink(a.links?.[index])
      if (url && host.linkId && host.sources.some((x) => x.id === host.linkId && x.kind === 'screen'))
        return { id: host.linkId, url }
    } else if (!target.startsWith('@') && host.sources.some((x) => x.id === target))
      return { id: target, url: undefined }
  }

  private run(host: GuidedHost, a: ProducerAgenda, op: Exclude<GuidedAction['op'], 'assign' | 'interact'>) {
    const current = a.current
    const ready = this.phase === 'ready'
    const away = this.phase === 'away'
    const active = away || this.phase === 'running'
    const done = a.done.slice()
    done[current] = true
    let next = done.findIndex((value, i) => !value && i > current)
    if (next < 0) next = done.indexOf(false)
    if (
      (op === 'start' && !ready) ||
      (op === 'away' && this.phase !== 'running') ||
      (op === 'resume' && !away) ||
      (op === 'next' && (!active || next === -1)) ||
      (op === 'finish' && (!active || next !== -1))
    )
      return
    const version = this.revision
    const fresh = () => {
      const s = this.state()
      if (this.disposed || version !== this.revision || !s.safe || !s.guided || roster(s.guided) !== this.permissions)
        return
      return s
    }
    const operate = async () => {
      let state = fresh()
      if (!state) return 'Recheck the private panel and approved sources.'
      if (op !== 'check' && state.director && state.director.mode !== 'off') return 'Turn Director off for guided cuts.'
      if (op === 'away') {
        if (!(await host.stepAway()) || !fresh()) return 'Could not step away. Check the current shot.'
        this.phase = 'away'
        return 'Your place is saved. Resume this segment or move on.'
      }
      if (op === 'start' || op === 'check') {
        const seen = new Set<string>()
        for (let i = 0; i < a.topics.length; i++) {
          if (a.done[i]) continue
          const shot = this.resolve(host, a, i)
          if (!shot) return 'Choose a shot for segment ' + (i + 1) + '.'
          if (shot.id && shot.id !== '@keep' && !seen.has(shot.id)) {
            seen.add(shot.id)
            if (!host.validate || !(await host.validate(shot.id)) || !fresh())
              return 'Check the source for segment ' + (i + 1) + '.'
          }
        }
        if (op === 'check') return seen.size ? 'Approved sources ready. Links load on cue.' : 'Manual shots ready.'
      }
      state = fresh()
      if (!state || !state.live || state.hold) return 'Wait for the stream to be ready.'
      const index = op === 'next' ? next : current
      const shot = op === 'finish' ? { id: this.switched ? '' : '@keep', url: undefined } : this.resolve(host, a, index)
      if (!shot) return 'Choose a shot for segment ' + (index + 1) + '.'
      if (shot.id !== '@keep' && state.director && state.director.mode !== 'off')
        return 'Turn Director off for guided cuts.'
      const ok =
        op === 'resume'
          ? await host.resume(shot.id, shot.url)
          : shot.id === '@keep' || (await host.switchTo(shot.id, shot.url))
      if (!ok || !fresh()?.live)
        return 'Shot unavailable. Progress unchanged. Check the source or choose Keep current view.'
      if (shot.id !== '@keep') this.switched = !!shot.id
      this.interactive = !!shot.url
      this.phase = op === 'finish' ? 'finished' : 'running'
      if (op === 'next' || op === 'finish') {
        const updated = { ...a, done, current: next < 0 ? done.length : next }
        this.position = progress(updated)
        this.advance(updated)
      }
      return op === 'finish' ? 'Agenda complete. The stream is still live.' : ''
    }
    this.busy = true
    this.note = op === 'check' ? 'Checking sources…' : 'Preparing segment…'
    void operate()
      .catch(() => 'Could not complete the change. Check the current shot.')
      .then((note) => {
        if (this.disposed) return
        if (this.revision === version) this.note = note
        this.busy = false
        this.revision++
        this.changed()
      })
  }
}
