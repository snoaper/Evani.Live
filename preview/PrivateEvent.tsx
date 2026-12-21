import { memo, useLayoutEffect, useRef, useState } from 'react'
import { listingProblem, type StreamListing } from '../src/shared/liveSeo'
import { YT_CATEGORIES } from '../src/shared/liveShow'
import { unsafeScript } from '../src/shared/speakingProfile'
import { youtubeEventId } from '../src/shared/youtubeEventId'
import { dateKey, localStart, timeKey } from './calendarDates'
import type { CalendarEvent, CalendarFields, CalendarRequest, CalendarResponse } from './calendarTypes'
import { request } from './channel'
import './privateEvent.css'

type Props = {
  accountRevision: string
  channel: string
  listing?: StreamListing
  thumbnail: string
  categoryId: string
  latency: 'low' | 'ultraLow'
  audience: string
  disabled: boolean
  onCreating?: (pending: boolean) => void
  onCreated: (event: CalendarEvent, warning?: string) => void
}

type When = { time: string; zone: string; original: string }
const uncertain = 'This event may already exist. Check Schedules or YouTube Studio before creating another.'
const creating = 'Creating private event on YouTube…'
function offset(minutes: number) {
  const magnitude = Math.abs(minutes)
  return (
    (minutes < 0 ? '-' : '+') +
    String(Math.floor(magnitude / 60)).padStart(2, '0') +
    ':' +
    String(magnitude % 60).padStart(2, '0')
  )
}
// Local follows daylight saving. Fixed offsets also allow choosing the second occurrence of a repeated hour.
const offsets = Array.from({ length: 105 }, (_, index) => offset(index * 15 - 720))
const OffsetChoices = memo(function OffsetChoices() {
  return offsets.map((zone) => (
    <option key={zone} value={zone}>
      UTC{zone}
    </option>
  ))
})
function startOf({ time, zone, original }: When) {
  if (!/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d$/.test(time)) return ''
  const [day, clock] = time.split('T')
  if (!zone) return localStart(day, clock, original)
  const utc = new Date(time + 'Z')
  if (!offsets.includes(zone) || !Number.isFinite(+utc) || utc.toISOString().slice(0, 16) !== time) return ''
  return new Date(time + zone).toISOString()
}

function matches(event: CalendarEvent, fields: CalendarFields) {
  return (
    !!event?.id &&
    youtubeEventId(event.id) === event.id &&
    youtubeEventId(event.watchUrl) === event.id &&
    !!event.version &&
    !event.instant &&
    event.canUse === true &&
    event.autoStart === true &&
    event.privacy === 'private' &&
    event.madeForKids === fields.madeForKids &&
    event.title === fields.title &&
    event.description === fields.description &&
    Date.parse(event.start) === Date.parse(fields.start)
  )
}

export function PrivateEvent({
  accountRevision,
  channel,
  listing,
  thumbnail,
  categoryId,
  latency,
  audience,
  disabled,
  onCreating,
  onCreated,
}: Props) {
  const title = listing?.title.trim() ?? ''
  const description = listing?.description.trim() ?? ''
  const tags = listing?.tags.join(', ') ?? ''
  const category = YT_CATEGORIES.find((item) => item.id === categoryId)
  const madeForKids = audience === 'general' ? false : audience === 'kids' ? true : null
  const problem =
    !accountRevision || !channel
      ? 'Connect your YouTube channel.'
      : !title
        ? 'Finish the stream title in Review.'
        : madeForKids === null
          ? 'Choose the audience above.'
          : listingProblem({ title, description, tags }) ||
            (categoryId && !category ? 'Check the category in stream details.' : '') ||
            (thumbnail && !thumbnail.startsWith('data:image/jpeg;base64,') ? 'Check the stream thumbnail.' : '') ||
            ([title, description, tags].some(unsafeScript) ? 'Remove credentials from stream details.' : '')
  const [when, setWhen] = useState<When>()
  const [status, setStatus] = useState('')
  const active = useRef<When | undefined>(undefined)
  const submitted = useRef(false)
  const pending = useRef(false)
  function review(next?: When) {
    active.current = next
    setWhen(next)
  }
  // The parent keys this panel by format. Meter and polling renders should
  // preserve a review, but a different draft or channel needs fresh consent.
  useLayoutEffect(() => {
    setWhen(undefined)
    if (pending.current) setStatus(uncertain)
    return () => {
      active.current = undefined
    }
  }, [accountRevision, channel, title, description, tags, thumbnail, categoryId, audience, latency, disabled])

  function prepare() {
    if (disabled || problem || submitted.current) return
    const date = new Date(Math.ceil(Date.now() / 60000) * 60000 + 15 * 60000)
    review({ time: dateKey(date) + 'T' + timeKey(date), zone: '', original: date.toISOString() })
  }
  const start = when && startOf(when)
  const valid = start && Date.parse(start) > Date.now()
  async function create() {
    if (!when || when !== active.current || submitted.current || disabled || problem || madeForKids === null) return
    if (!start || startOf(when) !== start || Date.parse(start) <= Date.now()) {
      review({ ...when })
      return
    }
    const fields: CalendarFields = { title, description, start, privacy: 'private', madeForKids }
    const input: CalendarRequest = {
      action: 'create',
      confirm: 'SCHEDULE',
      accountRevision,
      fields,
      extras: { tags, categoryId, thumbnail, latency },
    }
    // A failed POST can already have created a broadcast. Never resubmit or
    // select an event from a superseded review, even on a delayed reply.
    submitted.current = true
    pending.current = true
    onCreating?.(true)
    setStatus(creating)
    let result: CalendarResponse
    try {
      result = await request('calendar', input)
    } catch {
      if (active.current === when) setStatus(uncertain)
      return
    } finally {
      pending.current = false
      onCreating?.(false)
    }
    if (active.current !== when) return
    if (!result || typeof result !== 'object' || !('event' in result) || !matches(result.event, fields)) {
      const error =
        result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' && result.error
      setStatus(error ? error + ' Check Schedules before continuing.' : uncertain)
      return
    }
    setStatus('created')
    onCreated(result.event, typeof result.warning === 'string' ? result.warning : undefined)
  }
  if (status === 'created') return null
  if (status) return <p role={status === creating ? 'status' : 'alert'}>{status}</p>
  if (!when)
    return (
      <div className="ev-private-event">
        <button type="button" disabled={disabled || !!problem} onClick={prepare}>
          Prepare private event…
        </button>
        {problem && <p>{problem}</p>}
      </div>
    )
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return (
    <section className="ev-private-event" aria-label="Confirm private event">
      <strong>Private event · {channel}</strong>
      <p>This creates a real private event on YouTube. You stay off air.</p>
      <div>
        {thumbnail && <img src={thumbnail} alt="Event thumbnail" />}
        <strong>{title}</strong>
        <p>
          {madeForKids ? 'Made for kids' : 'Not made for kids'}
          {category && ' · ' + category.name}
        </p>
        {!thumbnail && <p>No thumbnail</p>}
        <p>{latency === 'ultraLow' ? 'Ultra-low' : 'Low'} latency · DVR on</p>
      </div>
      <details>
        <summary>
          Description · {listing?.tags.length ?? 0} {listing?.tags.length === 1 ? 'tag' : 'tags'}
        </summary>
        <p>{description || 'No description'}</p>
        <p>{tags || 'No tags'}</p>
      </details>
      <label>
        Start date and time
        <input type="datetime-local" value={when.time} onChange={(e) => review({ ...when, time: e.target.value })} />
      </label>
      <label>
        Time zone
        <select value={when.zone} onChange={(e) => review({ ...when, zone: e.target.value })}>
          <option value="">
            {localZone}
            {start && !when.zone ? ' · UTC' + offset(-new Date(start).getTimezoneOffset()) : ''}
          </option>
          <OffsetChoices />
        </select>
      </label>
      {!valid && <p role="alert">Choose a valid future start time.</p>}
      <div className="ev-private-actions">
        <button type="button" onClick={() => review()}>
          Cancel
        </button>
        <button type="button" disabled={disabled || !!problem || !valid} onClick={create}>
          Create private event
        </button>
      </div>
    </section>
  )
}
