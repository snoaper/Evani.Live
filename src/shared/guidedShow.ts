// Local-only shot IDs. A reserved value cannot name a capture device.
export type GuidedSource = { id: string; label: string; kind: 'camera' | 'screen' }
export interface GuidedHost {
  revision: string
  sources: GuidedSource[]
  linkId?: string
  switchTo(id: string, url?: string): Promise<boolean>
  stepAway(): Promise<boolean>
  resume(id: string, url?: string): Promise<boolean>
  validate?(id: string): Promise<boolean>
  bringForward?(): boolean
}

export interface GuidedView {
  revision: number
  sources: GuidedSource[]
  linksReady: boolean
  interactive: boolean
  targets: string[] // @keep, @original, @link or the exact approved source ID
  scripts?: string[] // loaded from this show's local lineup, only in the private panel
  phase: 'ready' | 'running' | 'away' | 'finished'
  busy: boolean
  note: string
}
export type GuidedAction = { type: 'guided'; revision: number } & (
  | { op: 'check' | 'start' | 'next' | 'away' | 'resume' | 'finish' | 'interact' }
  | { op: 'assign'; index: number; target: string }
)

export function guidedActionOf(x: Record<string, unknown>): GuidedAction | null {
  const { op, revision, index, target } = x
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null
  if (
    op === 'check' ||
    op === 'start' ||
    op === 'next' ||
    op === 'away' ||
    op === 'resume' ||
    op === 'finish' ||
    op === 'interact'
  )
    return { type: 'guided', op, revision }
  if (
    op === 'assign' &&
    typeof index === 'number' &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    typeof target === 'string' &&
    target.length > 0 &&
    target.length <= 512 &&
    !/[\p{Cc}\p{Cf}]/u.test(target)
  )
    return { type: 'guided', op, revision, index, target }
  return null
}
