// One broadcast, private Dynamic panel only. The model sees numbered slots,
// never the local device IDs, window handles, display names or scene state.
import { randomUUID } from 'node:crypto'
import {
  DirectorPolicy,
  type DirectorAction,
  type DirectorCommand,
  type DirectorMode,
  type DirectorSource,
  type DirectorView,
} from '../shared/director'

export type DirectorCandidate = Pick<DirectorSource, 'id' | 'title' | 'kind'> & { identity: string }
interface Operations<T> {
  sources(): DirectorCandidate[]
  ready(mode: DirectorMode): boolean
  save(): T | null
  take(candidate: DirectorCandidate, valid: () => boolean): Promise<boolean>
  restore(saved: T): Promise<boolean>
  stopFeeds(): void
  changed(): void
}

export class WindowsDirector<T> {
  private policy = new DirectorPolicy()
  private mode: DirectorMode = 'off'
  private status = 'Choose video sources. Camera 1 is your host shot.'
  private approved: DirectorCandidate[] = []
  private revision = randomUUID()
  private saved: T | null = null
  private returning?: NodeJS.Timeout
  private pending?: Promise<void>
  private closed = false

  constructor(private readonly ops: Operations<T>) {}

  get active() {
    return this.mode !== 'off'
  }
  get moving() {
    return !!this.pending
  }
  get directing() {
    return this.saved !== null
  }

  view(): DirectorView & { id: string } {
    const choices = this.ops.sources()
    const sources: DirectorSource[] = []
    for (const kind of ['camera', 'screen'] as const) {
      const selected = this.approved.filter((s) => s.kind === kind)
      selected.forEach((s, i) =>
        sources.push({
          kind,
          id: s.id,
          title: s.title,
          slot: i + 1,
          ready: choices.some((c) => c.kind === kind && s.id === c.id && s.identity === c.identity),
        }),
      )
      for (const { id, title, kind: type } of choices)
        if (type === kind && !selected.some((s) => s.id === id)) sources.push({ id, title, kind, ready: true })
    }
    return { mode: this.mode, id: this.revision, sources, status: this.status }
  }

  private clearReturn() {
    clearTimeout(this.returning)
    this.returning = undefined
  }

  private valid(source: DirectorCandidate): boolean {
    return this.ops
      .sources()
      .some((c) => c.kind === source.kind && c.id === source.id && c.identity === source.identity)
  }

  check() {
    if (this.active && this.approved.some((s) => !this.valid(s)))
      this.disarm('A selected source is unavailable. Director is off.')
  }

  act(a: DirectorAction) {
    if (this.closed) return
    if (a.type === 'directorSource') {
      const current = this.approved.find((s) => s.id === a.id)
      if (!!current === a.on) return
      const candidate = this.ops.sources().find((s) => s.id === a.id)
      if (a.on && (!candidate || this.approved.filter((s) => s.kind === candidate.kind).length >= 4)) return
      this.disarm('Sources changed. Choose a mode to start directing.')
      this.approved = a.on ? [...this.approved, candidate!] : this.approved.filter((s) => s !== current)
      this.revision = randomUUID()
      this.ops.changed()
      return
    }
    if (a.mode === 'off') return this.disarm('Director is off.')
    if (a.mode !== 'voice' && a.mode !== 'auto') return
    if (a.mode === this.mode) return
    if (
      this.pending ||
      !this.ops.ready(a.mode) ||
      !this.approved.length ||
      !this.approved.every((s) => this.valid(s))
    ) {
      this.status = this.pending
        ? 'Wait for the current cut to finish.'
        : 'Connect Producer and select available sources first.'
      this.ops.changed()
      return
    }
    if (this.returning) {
      this.clearReturn()
      void this.run(() => this.restore())
    }
    this.mode = a.mode
    this.revision = randomUUID()
    this.policy = new DirectorPolicy()
    this.status = a.mode === 'auto' ? 'Auto and voice are on.' : 'Voice commands are on.'
    this.ops.changed()
  }

  // A single transition owns the capture pipes. Disable and manual override
  // invalidate the token immediately, including while a device is releasing.
  private run(task: () => Promise<void>) {
    const pending = Promise.resolve()
      .then(task)
      .finally(() => {
        if (this.pending === pending) this.pending = undefined
        if (!this.closed) this.ops.changed()
      })
    this.pending = pending
    return pending
  }

  private async restore() {
    if (this.closed || !this.saved) return
    const saved = this.saved
    this.saved = null
    if (!(await this.ops.restore(saved).catch(() => false))) {
      this.reset('Previous shot unavailable. Choose a source manually.')
    }
  }

  private reset(reason: string) {
    this.clearReturn()
    this.mode = 'off'
    this.status = reason
    this.revision = randomUUID()
    this.ops.stopFeeds()
  }

  disarm(reason: string) {
    if (this.closed) return
    this.reset(reason)
    const previous = this.pending
    if (this.saved || previous) {
      void this.run(async () => {
        await previous
        await this.restore()
      })
    }
    this.ops.changed()
  }

  // A host-picked scene supersedes the saved scene. Wait for any in-flight
  // capture transition before opening the host's chosen device.
  async manual() {
    if ((!this.active && !this.saved && !this.pending) || this.closed) return
    this.reset('Manual control. Director is off.')
    this.saved = null
    await this.pending
    this.ops.changed()
  }

  async idle() {
    while (this.pending) await this.pending
  }

  dispose() {
    this.closed = true
    this.saved = null
    this.reset('')
  }

  command(command: DirectorCommand) {
    if (this.closed || !this.active || this.pending || !this.ops.ready(this.mode)) return
    const find = (kind: DirectorSource['kind'], slot: number) => this.approved.filter((s) => s.kind === kind)[slot - 1]
    const cut = this.policy.accept(command, this.mode, (kind, slot) => {
      const c = find(kind, slot)
      return !!c && this.valid(c)
    })
    if (!cut) return
    this.clearReturn()
    if (cut.kind === 'hold') {
      this.mode = 'voice'
      this.revision = randomUUID()
      this.status = 'Holding this shot. Voice commands are on.'
      this.ops.changed()
      return
    }
    if (cut.kind === 'back') {
      this.status = 'Back to the manual scene.'
      void this.run(() => this.restore())
      return
    }
    if (!('slot' in cut)) return
    const c = find(cut.kind, cut.slot)
    if (!c || !this.valid(c)) return
    const rev = this.revision
    const valid = () =>
      rev === this.revision && !this.closed && this.active && this.ops.ready(this.mode) && this.valid(c)
    this.saved ??= this.ops.save()
    if (!this.saved) return this.disarm('Could not save your scene. Director is off.')
    this.status = 'Switching…'
    void this.run(async () => {
      if (!valid()) {
        if (rev === this.revision) this.disarm('Shot unavailable. Director is off.')
        return
      }
      const ok = await this.ops.take(c, valid).catch(() => false)
      if (rev !== this.revision) return
      if (!ok || !valid()) return this.disarm('Shot unavailable. Director is off.')
      this.status =
        (c.kind === 'camera' ? 'Camera ' : 'Screen ') + cut.slot + (cut.temporary ? ' · Returning in 5s' : ' · On air')
      if (cut.temporary)
        this.returning = setTimeout(() => {
          if (rev !== this.revision || this.pending || this.closed) return
          this.status = 'Back to the manual scene.'
          void this.run(() => this.restore())
        }, 5000)
    })
    this.ops.changed()
  }
}
