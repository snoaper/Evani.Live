import type { LivePrivacy } from '../src/shared/liveStream'

export interface CalendarFields {
  title: string
  description: string
  start: string
  privacy: LivePrivacy
  madeForKids: boolean | null
}
export interface CalendarDraft extends CalendarFields {
  id: string
  version: string
  hasThumbnail?: true
}
export interface CalendarEvent extends CalendarDraft {
  watchUrl: string
  latency: 'normal' | 'low' | 'ultraLow' | null
  dvr: boolean | null
  autoStart: boolean | null
  autoStop?: boolean | null
  bound?: boolean
  instant?: boolean
  canUse: boolean
}
export interface CalendarShort {
  id: string
  title: string
  start: string
  status: 'planned' | 'scheduled' | 'review' | 'published' | 'uploading'
  watchUrl?: string
}
export interface CalendarSnapshot {
  shorts?: CalendarShort[]
  revision: number
  accountRevision: string
  channel: string
  timezone: string
  drafts: CalendarDraft[]
  events: CalendarEvent[]
  instant?: CalendarEvent[]
  warning?: string
}
export type CalendarRequest =
  | { action: 'list' }
  | { action: 'findEvents'; accountRevision: string }
  | { action: 'findEvent'; accountRevision: string; id: string }
  | { action: 'save'; fields: CalendarFields; id?: string; version?: string; thumbnail?: string }
  | { action: 'draftThumbnail'; id: string; version: string }
  | {
      action: 'thumbnail'
      id: string
      version: string
      accountRevision: string
      confirm: 'THUMBNAIL'
      thumbnail: string
    }
  | { action: 'remove'; id: string; version: string }
  | {
      action: 'create' | 'update'
      fields: CalendarFields
      id?: string
      version?: string
      accountRevision: string
      confirm: 'SCHEDULE'
      extras?: { tags: string; categoryId: string; thumbnail: string; latency?: 'low' | 'ultraLow' }
    }
export type CalendarResponse =
  | { snapshot: CalendarSnapshot }
  | { draft: CalendarDraft }
  | { thumbnail: string }
  | { removed: true }
  | { event: CalendarEvent; warning?: string }
  | { error: string }
