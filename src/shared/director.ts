export type DirectorMode = 'off' | 'voice' | 'auto'
export type DirectorKind = 'camera' | 'screen'
export type DirectorCommand = {
  origin: 'voice' | 'auto'
  shot: DirectorKind | 'host' | 'back' | 'hold'
  slot?: number
  temporary?: boolean
}
export type DirectorSource = { kind: DirectorKind; id: string; title: string; slot?: number; ready?: boolean }
export type DirectorView = { mode: DirectorMode; sources: DirectorSource[]; status: string; ready?: boolean }
export type DirectorAction =
  { type: 'director'; mode: DirectorMode } | { type: 'directorSource'; id: string; on: boolean }
export type DirectorCut = { kind: DirectorKind; slot: number; temporary?: boolean } | { kind: 'back' | 'hold' }

export function directorCommandOf(raw: unknown): DirectorCommand | null {
  if (!raw || typeof raw !== 'object') return null
  const { origin, shot, slot, temporary } = raw as DirectorCommand
  if (origin !== 'voice' && origin !== 'auto') return null
  if (temporary !== undefined && typeof temporary !== 'boolean') return null
  if (slot !== undefined && (!Number.isInteger(slot) || slot < 1 || slot > 4)) return null
  if (shot === 'camera' || shot === 'screen') {
    if (origin === 'auto' && (slot === undefined || temporary)) return null
    return { origin, shot, ...(slot ? { slot } : {}), ...(temporary ? { temporary } : {}) }
  }
  if (origin !== 'voice' || slot !== undefined) return null
  if (shot === 'host') return { origin, shot, ...(temporary ? { temporary } : {}) }
  if ((shot === 'hold' || shot === 'back') && !temporary) return { origin, shot }
  return null
}

// One policy per active session. All media and authorization checks are local,
// including for proposals generated before an approval was revoked.
export class DirectorPolicy {
  private after = 0
  manual(now = Date.now()) {
    this.after = now + 15_000
  }
  accept(
    raw: DirectorCommand,
    mode: DirectorMode,
    ready: (kind: DirectorKind, slot: number) => boolean,
    now = Date.now(),
  ): DirectorCut | null {
    if (mode !== 'voice' && mode !== 'auto') return null
    const cmd = directorCommandOf(raw)
    if (!cmd) return null
    if (cmd.origin === 'auto' && (mode !== 'auto' || now < this.after)) return null
    if (cmd.origin === 'voice') this.manual(now)
    if (cmd.shot === 'back' || cmd.shot === 'hold') return { kind: cmd.shot }
    const kind = cmd.shot === 'host' ? 'camera' : cmd.shot
    const slot = cmd.slot ?? 1
    if (!ready(kind, slot)) return null
    if (cmd.origin === 'auto') this.after = now + 10_000
    return { kind, slot, ...(cmd.temporary ? { temporary: true } : {}) }
  }
}
