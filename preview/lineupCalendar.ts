import type { CalendarDraft, CalendarEvent, CalendarFields, CalendarRequest, CalendarResponse } from './calendarTypes'
import { dateKey, localStart, suggestedStart, timeKey } from './calendarDates'
import { listingProblem } from '../src/shared/liveSeo'
import { unsafeScript } from '../src/shared/speakingProfile'
import type { LivePrivacy } from '../src/shared/liveStream'
import { scheduleExtras } from './calendarThumbnails'

export type CalendarItem = CalendarDraft | CalendarEvent
export type ReturnToCalendar = { item: CalendarItem; message: string }
export type LineupOrigin = { day: string; item?: CalendarItem }
export type BookingContext = {
  channelName?: string
  channelId: string
  accountRevision?: string
  selected?: CalendarEvent
  studio: {
    title: string
    description: string
    thumbnail: string
    tags: string
    categoryId: string
    visibility: LivePrivacy
  }
  updateStudio: (title: string, description: string) => void
  finish: (result: ReturnToCalendar) => void
}
export type StreamForm = Omit<CalendarFields, 'start'> & { day: string; time: string; extras: boolean }
export const isEvent = (item?: CalendarItem): item is CalendarEvent => !!item && 'watchUrl' in item

export function initialStream(context: BookingContext, origin?: LineupOrigin): StreamForm {
  const item = origin ? origin.item : context.selected
  const start = isEvent(item) && item.instant ? undefined : item?.start
  const when = start ? new Date(start) : origin?.day && !isEvent(item) ? suggestedStart(origin.day) : undefined
  const listing = item ?? (!origin ? context.studio : undefined)
  return {
    day: when ? dateKey(when) : '',
    time: when ? timeKey(when) : '',
    title: listing?.title || '',
    description: listing?.description || '',
    privacy: item?.privacy ?? 'private',
    madeForKids: item?.madeForKids ?? null,
    extras: false,
  }
}

export function startOf(form: StreamForm, item?: CalendarItem) {
  if (form.day.length !== 10 || +form.day.slice(0, 4) < 1000 || !form.time) return ''
  return localStart(form.day, form.time, item?.start)
}

// Only explicitly chosen listing fields enter a calendar write. Private rows,
// approved screen identities and rehearsal progress never leave the studio.
export function bookingRequest(
  form: StreamForm,
  item: CalendarItem | undefined,
  publish: boolean,
  context: BookingContext,
  artwork?: string,
): CalendarRequest {
  const start = startOf(form, item)
  if (!start) throw Error('Choose a valid date and local start time.')
  if (isEvent(item) && item.instant) throw Error('Manage this stream in YouTube Studio.')
  if (isEvent(item) && !publish) throw Error('Review the changes to your scheduled stream first.')
  const title = form.title.trim(),
    description = form.description.trim()
  const extras = publish && !isEvent(item) ? scheduleExtras(context.studio, form.extras, artwork) : undefined
  const problem = listingProblem({ title, description, tags: extras?.tags || '' })
  if (problem) throw Error(problem)
  if (unsafeScript(title) || unsafeScript(description) || unsafeScript(extras?.tags || ''))
    throw Error('Remove credentials from your public stream details.')
  const fields = { title, description, start, privacy: form.privacy, madeForKids: form.madeForKids }
  const ref = item ? { id: item.id, version: item.version } : {}
  if (!publish) return { action: 'save', fields, ...ref }
  if (!context.channelId || !context.channelName || !context.accountRevision)
    throw Error('Connect YouTube before scheduling.')
  if (Date.parse(start) <= Date.now()) throw Error('Choose a future start time.')
  if (!isEvent(item) && form.madeForKids === null) throw Error('Choose your audience before scheduling.')
  if (isEvent(item) && item.madeForKids !== form.madeForKids) throw Error('Change this audience in YouTube Studio.')
  if (item?.hasThumbnail && !isEvent(item) && !artwork) throw Error('Wait for the draft thumbnail to load.')
  return {
    action: isEvent(item) ? 'update' : 'create',
    fields,
    ...ref,
    accountRevision: context.accountRevision,
    confirm: 'SCHEDULE',
    ...(extras && { extras }),
  }
}

type Request = (input: CalendarRequest) => Promise<CalendarResponse>

export async function writeBooking(input: CalendarRequest, send: Request): Promise<ReturnToCalendar> {
  if (input.action !== 'create' && input.action !== 'update' && input.action !== 'save')
    throw Error('Unknown scheduling action.')
  if (input.action !== 'save') {
    const result = await send({ action: 'list' })
    if (
      !('snapshot' in result) ||
      result.snapshot.warning ||
      !result.snapshot.channel ||
      result.snapshot.accountRevision !== input.accountRevision
    )
      throw Error('Refresh Schedules and check the connected channel before continuing.')
    if (input.id) {
      const items = input.action === 'update' ? result.snapshot.events : result.snapshot.drafts
      if (!items.some((x) => x.id === input.id && x.version === input.version))
        throw Error('This stream changed. Reopen its lineup from Schedules.')
    }
  }
  let saved: CalendarResponse
  try {
    saved = await send(input)
  } catch {
    throw Error('Could not confirm the change. Check Schedules before trying again.')
  }
  if ('error' in saved) throw Error(saved.error)
  if (input.action === 'save' && 'draft' in saved)
    return { item: saved.draft, message: 'Draft and lineup saved on this Mac.' }
  if (input.action !== 'save' && 'event' in saved)
    return {
      item: saved.event,
      message: [input.action === 'update' ? 'Updated on YouTube.' : 'Scheduled on YouTube.', saved.warning]
        .filter(Boolean)
        .join(' '),
    }
  throw Error('Could not confirm the change. Check Schedules before trying again.')
}
