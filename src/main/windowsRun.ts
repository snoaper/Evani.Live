import { randomUUID } from 'node:crypto'
import { agendaLink } from '../shared/agendaLinks'
import type { GuidedHost } from '../shared/guidedShow'
import type { DirectorCandidate } from './windowsDirector'

// All callbacks belong to one local broadcast. This host has no connection
// to the model's cut commands or to the saved camera and layout preferences.
interface Operations<T> {
  approved(): DirectorCandidate[]
  ready(checkOnly: boolean): boolean
  save(): T | null
  validate(source: DirectorCandidate): Promise<boolean>
  take(source: DirectorCandidate, valid: () => boolean): Promise<boolean>
  restore(snapshot: T): Promise<boolean>
  linkId(): string | undefined
  navigate(url: string, valid: () => boolean): Promise<void>
  bringForward(): boolean
  onAir(id?: string): void
  changed(): void
}

export class WindowsRun<T> {
  private original?: T
  private current?: string
  private interactive = false
  private pending?: Promise<boolean>
  private token = 0
  private closed = false
  private roster = ''
  private revision = ''

  constructor(private readonly ops: Operations<T>) {}

  get moving() {
    return !!this.pending
  }
  get directing() {
    return !!this.current
  }

  private selection() {
    const choices = this.ops.approved()
    const roster = JSON.stringify(choices.map((c) => [c.id, c.kind, c.identity]))
    if (this.roster !== roster) {
      this.roster = roster
      this.revision = randomUUID()
    }
    return choices
  }

  host(): GuidedHost {
    const approved = this.selection()
    const revision = this.revision
    const linkId = this.ops.linkId()
    const fresh = () => {
      if (this.closed) return false
      this.selection()
      return this.revision === revision
    }
    const switchTo = (id: string, url?: string) => {
      if (!fresh() || this.pending || !this.ops.ready(false)) return Promise.resolve(false)
      if (id === '' && !url) return this.run(() => this.restore())
      const source = approved.find((c) => c.id === id)
      if (url !== undefined && (!url || !agendaLink(url) || id !== linkId || source?.kind !== 'screen'))
        return Promise.resolve(false)
      if (id !== '@keep' && !source) return Promise.resolve(false)
      return this.run(async (valid) => {
        const allowed = () => valid() && fresh() && this.ops.ready(false) && (!url || id === this.ops.linkId())
        if (!allowed()) return false
        if (!source) return true
        if (!(await this.ops.validate(source)) || !allowed()) return false
        const previous = this.original
        this.original ??= this.ops.save() ?? undefined
        if (!this.original) return false
        if (url) {
          try {
            await this.ops.navigate(url, allowed)
            if (!allowed()) throw Error()
          } catch {
            if (valid() && this.current === id) await this.restore()
            else if (!previous) this.original = undefined
            return false
          }
        }
        if (this.interactive && this.current !== id) this.ops.onAir()
        const ok = await this.ops.take(source, allowed).catch(() => false)
        if (!valid()) return false // manual override or end of show
        if (!ok || !allowed()) {
          await this.restore()
          return false
        }
        this.current = id
        this.interactive = !!url
        this.ops.onAir(id)
        return true
      })
    }
    return {
      sources: approved.map(({ id, kind, title }) => ({ id, kind, label: title })),
      revision,
      linkId: approved.some((c) => c.kind === 'screen' && c.id === linkId) ? linkId : undefined,
      validate: async (id) => {
        const source = approved.find((c) => c.id === id)
        return (
          !!source &&
          fresh() &&
          this.ops.ready(true) &&
          (await this.ops.validate(source).catch(() => false)) &&
          fresh() &&
          this.ops.ready(true)
        )
      },
      switchTo,
      resume: switchTo,
      bringForward: () =>
        !!linkId &&
        this.interactive &&
        this.current === linkId &&
        !this.pending &&
        fresh() &&
        this.ops.ready(false) &&
        this.ops.linkId() === linkId &&
        approved.some((c) => c.id === linkId) &&
        this.ops.bringForward(),
      // Freestyle keeps the live picture and sound unchanged. The operator
      // can use the normal scene controls and later resume the assigned shot.
      stepAway: async () => fresh() && !this.pending && this.ops.ready(false),
    }
  }

  private run(task: (valid: () => boolean) => Promise<boolean>) {
    const token = ++this.token
    const valid = () => !this.closed && token === this.token
    const pending = Promise.resolve()
      .then(() => valid() && task(valid))
      .then((ok) => ok && valid())
      .catch(() => false)
      .finally(() => {
        if (this.pending === pending) this.pending = undefined
        if (!this.closed) this.ops.changed()
      })
    this.pending = pending
    this.ops.changed()
    return pending
  }

  private async restore() {
    if (this.closed) return false
    if (!this.original) return true
    this.ops.onAir()
    this.interactive = false
    this.current = undefined
    if (!(await this.ops.restore(this.original)) || this.closed) return false
    this.original = undefined
    return true
  }

  // Wait for capture ownership to be handed back before a manual change.
  // Keep the original snapshot until the host explicitly requests Return.
  async manual() {
    ++this.token
    await this.pending
    if (this.current) this.ops.onAir()
    this.interactive = false
    this.current = undefined
  }

  async revoke(id: string) {
    if (this.pending) await this.pending
    if (this.current === id && !this.closed) await this.run(() => this.restore())
  }

  async idle() {
    await this.pending
  }

  dispose() {
    this.closed = true
    ++this.token
    this.interactive = false
    this.current = this.original = undefined
    this.ops.onAir()
  }
}
