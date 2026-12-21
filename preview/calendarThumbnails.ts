import { sameThumbnailTarget, type ThumbnailTarget } from '../src/shared/producerThumbnails'
import type { CalendarRequest, CalendarSnapshot } from './calendarTypes'

// Keep the account revision in the review identity even when a reconnect
// produces the same channel name, event ID and time.
export function thumbnailTargets(snapshot: CalendarSnapshot | undefined, connected: boolean): ThumbnailTarget[] {
  if (!snapshot) return []
  const targets: ThumbnailTarget[] = snapshot.drafts.map(({ id, title, version, start }) => ({
    id,
    title,
    kind: 'draft',
    version,
    start: Date.parse(start),
  }))
  if (connected) {
    for (const event of snapshot.events) {
      if (event.instant) continue
      targets.push({
        id: event.id,
        title: event.title,
        kind: 'youtube',
        channel: snapshot.channel,
        start: Date.parse(event.start),
        version: JSON.stringify([snapshot.accountRevision, event.version]),
      })
    }
  }
  return targets.filter((t) => t.title.trim() && Number.isFinite(t.start)).sort((a, b) => a.start - b.start)
}

export function thumbnailChange(
  snapshot: CalendarSnapshot | undefined,
  connected: boolean,
  target: ThumbnailTarget,
  thumbnail: string,
): CalendarRequest {
  const current = thumbnailTargets(snapshot, connected).find((t) => sameThumbnailTarget(t, target))
  if (!snapshot || !current) throw Error('This stream or channel changed. Review it in Schedules again.')
  const id = current.id
  if (current.kind === 'draft') {
    const { title, description, start, privacy, madeForKids, version } = snapshot.drafts.find((d) => d.id === id)!
    return { action: 'save', fields: { title, description, start, privacy, madeForKids }, id, version, thumbnail }
  }
  const { version } = snapshot.events.find((event) => event.id === id)!
  return {
    action: 'thumbnail',
    id,
    version,
    accountRevision: snapshot.accountRevision,
    confirm: 'THUMBNAIL',
    thumbnail,
  }
}

// A draft's own artwork travels independently of the optional studio tags,
// category and fallback image. Review always shows the exact chosen image.
export function scheduleExtras(
  studio: { tags: string; categoryId: string; thumbnail: string },
  includeStudio: boolean,
  picture?: string,
) {
  if (!includeStudio && !picture) return
  return {
    thumbnail: picture || (includeStudio ? studio.thumbnail : ''),
    tags: includeStudio ? studio.tags : '',
    categoryId: includeStudio ? studio.categoryId : '',
  }
}
