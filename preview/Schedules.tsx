import { VoicePlanner } from '../src/renderer/src/components/VoicePlanner'
import type { ThumbnailTools } from '../src/shared/producerThumbnails'
import { TOPIC_LIMIT, TOPIC_LENGTH } from '../src/shared/liveProducer'
import { agendaText, moveAgenda, planVoice, storeAgenda } from './planVoice'
import { scheduleExtras, thumbnailChange, thumbnailTargets } from './calendarThumbnails'
import { generateThumbnails } from './thumbnailClient'
import { memo, useEffect, useRef, useState } from 'react'
import { PRIVACY_NAME, LIVE_PRIVACIES, type LivePrivacy } from '../src/shared/liveStream'
import { listingProblem } from '../src/shared/liveSeo'
import { request } from './channel'
import type {
  CalendarDraft,
  CalendarEvent,
  CalendarFields,
  CalendarRequest,
  CalendarResponse,
  CalendarSnapshot,
  CalendarShort,
} from './calendarTypes'
import { dateKey, localDay, localStart, monthGrid, suggestedStart, timeKey } from './calendarDates'
import './schedules.css'

const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const when = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
const paths = {
  calendar:
    'M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 17h2',
  next: 'm9 6 6 6-6 6',
  prev: 'm15 6-6 6 6 6',
  plus: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18 18 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
}
export function CalendarIcon({ name = 'calendar' }: { name?: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
type Item = CalendarDraft | CalendarEvent
const online = (item: Item): item is CalendarEvent => 'watchUrl' in item
type Entry = Item | CalendarShort
const isShort = (item: Entry): item is CalendarShort => 'status' in item
const onDay = (item: Entry) => dateKey(new Date(item.start))
const kind = (item: Item) => (online(item) ? 'YouTube' : 'Draft')
const shortStatus = {
  planned: 'Planned on this Mac',
  uploading: 'Uploading to YouTube',
  scheduled: 'Scheduled on YouTube',
  published: 'Published on YouTube',
  review: 'Needs review in YouTube Studio',
}

export function calendarEntries(snapshot: CalendarSnapshot | undefined, connected: boolean): Entry[] {
  // A watch link does not turn a Short into a live event. Keep channel-specific
  // entries hidden during an account change, just like the stream list.
  const entries = snapshot?.drafts ?? []
  const channelItems = connected && snapshot ? [...snapshot.events, ...(snapshot.shorts ?? [])] : []
  return [...entries, ...channelItems].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}

export function daySummary(list: Entry[]) {
  const shorts = list.filter(isShort)
  const streams = list.length - shorts.length
  const review = shorts.filter((s) => s.status === 'review').length
  return [
    (streams || !shorts.length) && streams + (streams === 1 ? ' stream' : ' streams'),
    shorts.length && shorts.length + (shorts.length === 1 ? ' Short' : ' Shorts'),
    review && review + ' needing review',
  ]
    .filter(Boolean)
    .join(', ')
}

export function ShortCard({
  item,
  compact,
  pick,
}: {
  item: CalendarShort
  compact: boolean
  pick: (day: string) => void
}) {
  const date = new Date(item.start)
  const link =
    (item.status === 'scheduled' || item.status === 'published') &&
    item.watchUrl &&
    /^https:\/\/www\.youtube\.com\/(?:watch\?v=|shorts\/)[a-zA-Z0-9_-]{11}$/.test(item.watchUrl)
  const body = (
    <>
      <span className="sc-line">
        <strong>
          {compact && shortDay.format(date) + ' · '}
          {timeKey(date)}
        </strong>
        <span className="sc-type">Short</span>
      </span>
      <b>{item.title}</b>
      <small>{shortStatus[item.status]}</small>
    </>
  )
  return (
    <article className="sc-card" data-short={item.status}>
      {compact ? (
        <button className="sc-item" title={'View ' + item.title} onClick={() => pick(onDay(item))}>
          {body}
        </button>
      ) : (
        <div className="sc-item">
          {body}
          {link && (
            <a href={item.watchUrl} target="_blank" rel="noopener noreferrer">
              Open on YouTube ↗
            </a>
          )}
        </div>
      )}
    </article>
  )
}

type Details = { title: string; description: string; thumbnail: string; tags: string; categoryId: string }
type Props = {
  channel?: string
  accountRevision?: string
  revision?: number
  details: Details
  selection?: CalendarEvent
  back: (known?: CalendarEvent[]) => void
  review: (event: CalendarEvent) => void
}
type Form = Omit<CalendarFields, 'start'> & { day: string; time: string; extras: boolean; item?: Item; agenda?: string }
function initial(day: string, item?: Item): Form {
  const d = item ? new Date(item.start) : suggestedStart(day)
  return {
    day: dateKey(d),
    time: timeKey(d),
    title: item?.title ?? '',
    agenda: item && !online(item) ? agendaText(item.id) : undefined,
    description: item?.description ?? '',
    privacy: item?.privacy ?? 'public',
    madeForKids: item?.madeForKids ?? null,
    extras: false,
    item,
  }
}
async function send(input: CalendarRequest): Promise<CalendarResponse> {
  try {
    return await request('calendar', input)
  } catch {
    return {
      error:
        input.action === 'list'
          ? 'Unable to load the calendar. Try Refresh.'
          : 'Could not confirm the change. Refresh the calendar before trying again.',
    }
  }
}

function useDraftImage(draft?: CalendarDraft) {
  const [loaded, setLoaded] = useState<{ version: string; image?: string; error?: string }>()
  const version = draft?.hasThumbnail && draft.version
  const id = draft?.id
  useEffect(() => {
    if (!id || !version) {
      setLoaded(undefined)
      return
    }
    let active = true
    void send({ action: 'draftThumbnail', id, version }).then((result) => {
      if (active)
        setLoaded(
          'thumbnail' in result
            ? { version, image: result.thumbnail }
            : { version, error: 'Could not load the thumbnail. Reopen this draft or replace its picture in Producer.' },
        )
    })
    return () => {
      active = false
    }
  }, [id, version])
  return version && loaded?.version === version ? loaded : undefined
}

export const Schedules = memo(function Schedules({
  channel,
  revision,
  accountRevision,
  details,
  selection,
  back,
  review,
}: Props) {
  const [day, select] = useState(() => (selection && !selection.instant ? onDay(selection) : dateKey(new Date())))
  const [today, setToday] = useState(() => dateKey(new Date()))
  const [snapshot, setSnapshot] = useState<CalendarSnapshot>()
  const [form, setForm] = useState<Form>()
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const [confirm, setConfirm] = useState<'publish' | 'remove'>()
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [syncError, setSyncError] = useState('')
  const [highlight, setHighlight] = useState('')
  const reads = useRef(0)
  const writing = useRef(false)
  const side = useRef<HTMLElement>(null)
  const selected = localDay(day)
  const grid = monthGrid(selected)
  const connected = !!channel && channel === snapshot?.channel && accountRevision === snapshot.accountRevision
  const items = calendarEntries(snapshot, connected)
  const days = new Map<string, Entry[]>()
  for (const item of items) {
    const key = onDay(item)
    const group = days.get(key)
    if (group) group.push(item)
    else days.set(key, [item])
  }
  const agenda = days.get(day) ?? []
  const next = items.filter((v) => onDay(v) !== day && Date.parse(v.start) > Date.now()).slice(0, 5)
  const original = form?.item
  const scheduled = original && online(original) ? original : undefined
  const start = form ? localStart(form.day, form.time, original?.start) : ''
  const artwork = useDraftImage(scheduled ? undefined : original)
  const needsImage = !scheduled && original?.hasThumbnail && !artwork?.image
  const studioImage = !original?.hasThumbnail && details.thumbnail
  const hasExtras = !!(studioImage || details.tags || details.categoryId)
  const extras = !scheduled && form ? scheduleExtras(details, form.extras && hasExtras, artwork?.image) : undefined
  const allowRemote = connected && !snapshot.warning && !syncError && !reading
  const revisionChanged = revision !== undefined && snapshot !== undefined && revision > snapshot.revision
  const thumbnails: ThumbnailTools = {
    targets: thumbnailTargets(snapshot, connected && !snapshot.warning && !syncError),
    generate: generateThumbnails,
    async apply(target, image) {
      if (writing.current) throw Error('Wait for the current change to finish.')
      if (target.kind === 'youtube' && reading) throw Error('Wait for the calendar to finish refreshing.')
      const request = thumbnailChange(snapshot, allowRemote, target, image)
      // The modal owns its controls. A global busy state would also end the
      // private voice call while the host applies this thumbnail.
      writing.current = true
      setConfirm(undefined)
      ++reads.current
      setReading(false)
      try {
        const result = await send(request)
        if ('error' in result) throw Error(result.error)
        if ('draft' in result) {
          const draft = result.draft
          setSnapshot((s) => s && { ...s, drafts: s.drafts.map((d) => (d.id === draft.id ? draft : d)) })
          setForm((f) => (f?.item?.id === draft.id && f.item.version === target.version ? { ...f, item: draft } : f))
        } else if (!('event' in result)) throw Error('Check the stream in Schedules before trying again.')
      } finally {
        writing.current = false
      }
    },
  }
  async function refresh() {
    if (writing.current) return
    const seq = ++reads.current
    setReading(true)
    const result = await send({ action: 'list' })
    if (seq !== reads.current) return
    setReading(false)
    if ('snapshot' in result) {
      setSnapshot(result.snapshot)
      setSyncError('')
    } else setSyncError('error' in result ? result.error : 'Update the local studio to use Schedules.')
  }
  useEffect(() => {
    setConfirm(undefined)
    void refresh()
    return () => {
      ++reads.current
    }
  }, [accountRevision, channel])
  useEffect(() => {
    if (revisionChanged && !busy && !reading && !syncError) void refresh()
  }, [revisionChanged, revision, busy, reading, syncError])
  useEffect(() => {
    const timer = setInterval(() => setToday(dateKey(new Date())), 30000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    if (dirty || busy) window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, busy])
  function move(change: () => void) {
    if (writing.current) return
    function go() {
      setDirty(false)
      setForm(undefined)
      setConfirm(undefined)
      setLeaving(null)
      setStatus('')
      setError('')
      setHighlight('')
      change()
    }
    if (dirty) {
      setLeaving(() => go)
      side.current?.scrollTo(0, 0)
    } else go()
  }
  function focusPanel() {
    requestAnimationFrame(() => {
      side.current?.scrollTo(0, 0)
      if (window.innerWidth <= 760) side.current?.scrollIntoView({ block: 'start' })
      side.current?.querySelector<HTMLInputElement>('input[name=title]')?.focus({ preventScroll: true })
    })
  }
  function edit(key: string, item?: Item) {
    move(() => {
      const f = initial(key, item)
      select(f.day)
      setForm(f)
      focusPanel()
    })
  }
  function pick(key: string) {
    if (key.length !== 10 || key < '1000-01-01') return
    if (days.has(key) || key < today)
      move(() => {
        select(key)
        focusPanel()
      })
    else edit(key)
  }
  function month(delta: number) {
    if ((delta > 0 && day >= '9999-12-01') || (delta < 0 && day < '1000-02-01')) return
    move(() => select(dateKey(new Date(selected.getFullYear(), selected.getMonth() + delta, 1, 12))))
  }
  function patch(changes: Partial<Form>) {
    setForm((f) => f && { ...f, ...changes })
    setDirty(true)
    setError('')
    setStatus('')
    setConfirm(undefined)
    setLeaving(null)
  }
  function check(publish: boolean) {
    if (!form || !start || form.day.length !== 10 || +form.day.slice(0, 4) < 1000)
      return 'Choose a valid date and local time.'
    const topics =
      form.agenda
        ?.split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean) || []
    if (topics.length > TOPIC_LIMIT || topics.some((t) => t.length > TOPIC_LENGTH))
      return 'Use up to ' + TOPIC_LIMIT + ' private topics of up to ' + TOPIC_LENGTH + ' characters each.'
    if (publish && Date.parse(start) <= Date.now()) return 'Choose a start time in the future.'
    if (publish && !scheduled && form.madeForKids === null) return 'Choose who the stream is made for.'
    if (publish && !allowRemote) return 'Refresh the calendar and check the connected channel.'
    if (publish && needsImage) return artwork?.error || 'Wait for the draft thumbnail to load.'
    return listingProblem({
      title: form.title,
      description: form.description,
      tags: publish && form.extras ? details.tags : '',
    })
  }
  async function save(action: 'publish' | 'save' | 'remove') {
    if (writing.current || !form || !snapshot) return
    const problem = action !== 'remove' && check(action === 'publish')
    if (problem) {
      setError(problem)
      setConfirm(undefined)
      return
    }
    if (action !== 'save' && confirm !== action) {
      setError('')
      setConfirm(action)
      side.current?.scrollTo(0, 0)
      return
    }
    const fields: CalendarFields = {
      title: form.title,
      description: form.description,
      privacy: form.privacy,
      madeForKids: form.madeForKids,
      start,
    }
    const ref = original ? { id: original.id, version: original.version } : undefined
    const input: CalendarRequest =
      action === 'publish'
        ? {
            action: scheduled ? 'update' : 'create',
            fields,
            ...ref,
            accountRevision: snapshot.accountRevision,
            confirm: 'SCHEDULE',
            extras,
          }
        : action === 'remove' && ref
          ? { action: 'remove', ...ref }
          : { action: 'save', fields, ...ref }
    writing.current = true
    setBusy(true)
    setError('')
    ++reads.current
    setReading(false)
    const result = await send(input)
    writing.current = false
    setBusy(false)
    setConfirm(undefined)
    if ('error' in result) {
      setError(result.error)
      return
    }
    let agendaNote = ''
    if (original && !scheduled) {
      try {
        if (form.agenda !== undefined && !('removed' in result)) {
          storeAgenda(
            original.id,
            form.agenda
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter(Boolean),
          )
        }
        if ('removed' in result || 'event' in result)
          moveAgenda(original.id, 'event' in result ? result.event.id : undefined)
      } catch {
        agendaNote = ' Could not update your private agenda. Check Agenda in the studio.'
      }
    }
    const saved = 'draft' in result ? result.draft : 'event' in result ? result.event : null
    setDirty(false)
    setForm(undefined)
    setLeaving(null)
    setSnapshot({
      ...snapshot,
      drafts: [...snapshot.drafts.filter((d) => d.id !== original?.id), ...('draft' in result ? [result.draft] : [])],
      events:
        'event' in result
          ? [...snapshot.events.filter((e) => e.id !== result.event.id), result.event]
          : snapshot.events,
    })
    if (saved) select(onDay(saved))
    setHighlight(saved?.id ?? '')
    setStatus(
      'event' in result
        ? (scheduled ? 'Updated on YouTube.' : 'Scheduled on YouTube.') + ' ' + (result.warning ?? '') + agendaNote
        : 'draft' in result
          ? 'Draft saved on this Mac.' + agendaNote
          : 'Local draft removed.' + agendaNote,
    )
    side.current?.scrollTo(0, 0)
  }
  async function copy(event: CalendarEvent) {
    try {
      await navigator.clipboard.writeText(event.watchUrl)
      setStatus('YouTube link copied.')
    } catch {
      setStatus(event.watchUrl)
    }
  }
  const plan = () => edit(day < today ? today : day)
  const buttonsDisabled = busy || !!leaving
  const dateTitle = dayName.format(selected)
  function card(item: Entry, compact = false) {
    if (isShort(item)) return <ShortCard key={'short-' + item.id} item={item} compact={compact} pick={pick} />
    return (
      <article className="sc-card" key={item.id} data-online={online(item)} data-highlight={item.id === highlight}>
        <button
          className="sc-item"
          onClick={() => (compact && online(item) ? pick(onDay(item)) : edit(onDay(item), item))}
          title={(compact && online(item) ? 'View ' : 'Edit ') + item.title}
        >
          <span className="sc-line">
            <strong>
              {compact && shortDay.format(new Date(item.start)) + ' · '}
              {timeKey(new Date(item.start))}
            </strong>
            <span className="sc-type">{kind(item)}</span>
          </span>
          <b>{item.title}</b>
          <small>
            {PRIVACY_NAME[item.privacy]}
            {item.hasThumbnail && ' · Thumbnail'}
            {!compact && ' · Edit details'}
          </small>
        </button>
        {online(item) && !compact && (
          <>
            <div className="sc-actions">
              <button onClick={() => void copy(item)}>
                <CalendarIcon name="copy" /> Copy link
              </button>
              {item.canUse && (
                <button className="sc-primary" onClick={() => review(item)}>
                  Review stream
                </button>
              )}
            </div>
            {!item.canUse && <small>Check the encoder and audience in YouTube Studio to start this event.</small>}
          </>
        )}
      </article>
    )
  }

  return (
    <main className="ev-schedule" aria-label="Stream and Shorts calendar">
      <header className="sc-top">
        <button
          onClick={() =>
            move(() =>
              back(connected && !snapshot.warning ? [...snapshot.events, ...(snapshot.instant ?? [])] : undefined),
            )
          }
          disabled={busy}
          className="sc-back"
        >
          <CalendarIcon name="back" /> Studio
        </button>
        <h1>Schedules</h1>
        <span className="sc-channel">{channel ? 'YouTube · ' + channel : 'YouTube disconnected'}</span>
        <button
          disabled={busy || reading}
          aria-label="Refresh calendar"
          title="Refresh calendar"
          className="sc-icon"
          onClick={() => void refresh()}
        >
          <CalendarIcon name="refresh" />
        </button>
        <VoicePlanner
          request={planVoice}
          thumbnails={thumbnails}
          day={day}
          available={!busy && !!snapshot}
          save={async ({ title, topics, thumbnail }, at) => {
            if (writing.current) throw Error('Wait for the current change to finish.')
            writing.current = true
            ++reads.current
            setReading(false)
            const saved = await send({
              action: 'save',
              thumbnail,
              fields: {
                title,
                description: '',
                start: new Date(at).toISOString(),
                privacy: 'private',
                madeForKids: null,
              },
            })
            writing.current = false
            if (!('draft' in saved))
              throw Error('error' in saved ? saved.error : 'Check the calendar before trying again.')
            setSnapshot((s) => s && { ...s, drafts: [...s.drafts, saved.draft] })
            if (!form) {
              select(onDay(saved.draft))
              setHighlight(saved.draft.id)
            }
            try {
              storeAgenda(saved.draft.id, topics)
            } catch {
              return 'The stream was saved locally but storage for the private agenda was unavailable.'
            }
          }}
        />
        <button disabled={buttonsDisabled} className="sc-primary" onClick={plan}>
          <CalendarIcon name="plus" /> Plan stream
        </button>
      </header>
      {(syncError || snapshot?.warning) && (
        <div className="sc-warning" role="alert">
          {syncError || snapshot?.warning}
        </div>
      )}
      <div className="sc-body">
        <section className="sc-month" aria-label="Month">
          <div className="sc-nav">
            <h2 aria-live="polite">{monthName.format(selected)}</h2>
            <button disabled={buttonsDisabled} onClick={() => move(() => select(today))}>
              Today
            </button>
            <button
              className="sc-icon"
              aria-label="Previous month"
              disabled={buttonsDisabled}
              onClick={() => month(-1)}
            >
              <CalendarIcon name="prev" />
            </button>
            <button className="sc-icon" aria-label="Next month" disabled={buttonsDisabled} onClick={() => month(1)}>
              <CalendarIcon name="next" />
            </button>
          </div>
          <div className="sc-grid" style={{ gridTemplateRows: '32px repeat(' + grid.length / 7 + ', minmax(0,1fr))' }}>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((s) => (
              <span className="sc-weekday" key={s}>
                {s}
              </span>
            ))}
            {grid.map((date) => {
              const key = dateKey(date)
              const list = days.get(key) ?? []
              return (
                <button
                  key={key}
                  className="sc-day"
                  data-outside={date.getMonth() !== selected.getMonth()}
                  data-past={key < today}
                  aria-pressed={key === day}
                  aria-current={key === today ? 'date' : undefined}
                  aria-label={dayName.format(date) + ', ' + daySummary(list)}
                  disabled={buttonsDisabled}
                  title={
                    list
                      .map(
                        (v) =>
                          timeKey(new Date(v.start)) +
                          (isShort(v) ? ' Short · ' + shortStatus[v.status] + ' · ' : ' ') +
                          v.title,
                      )
                      .join('\n') || dayName.format(date)
                  }
                  onClick={() => pick(key)}
                >
                  <span className="sc-number">{date.getDate()}</span>
                  {list.slice(0, 2).map((item) => (
                    <span
                      className="sc-chip"
                      key={(isShort(item) ? 'short-' : 'stream-') + item.id}
                      data-online={!isShort(item) && online(item)}
                      data-short={isShort(item) ? item.status : undefined}
                    >
                      <strong>
                        {isShort(item) && item.status === 'review' && '! '}
                        {timeKey(new Date(item.start))}
                      </strong>{' '}
                      {isShort(item) && 'Short · '}
                      {item.title}
                    </span>
                  ))}
                  {list.length > 2 && <span className="sc-more">+{list.length - 2}</span>}
                </button>
              )
            })}
          </div>
          <footer className="sc-key">
            <span className="sc-type" data-online="true">
              Stream
            </span>
            <span className="sc-type">Local draft</span>
            <span className="sc-type" data-short="true">
              Short
            </span>
            <span>
              <CalendarIcon name="clock" />
              {timezone}
            </span>
          </footer>
        </section>
        <aside className="sc-side" aria-label="Stream and Shorts planning" ref={side}>
          {leaving && (
            <div className="sc-discard" role="alert">
              Discard unsaved changes?
              <div className="sc-actions">
                <button onClick={() => setLeaving(null)}>Keep editing</button>
                <button className="sc-danger" onClick={leaving}>
                  Discard
                </button>
              </div>
            </div>
          )}
          {form ? (
            <div className="sc-fields">
              <div className="sc-line">
                <h2>{scheduled ? 'Edit YouTube stream' : original ? 'Edit draft' : 'Plan a stream'}</h2>
                <button onClick={() => move(() => {})} disabled={busy} className="sc-icon" aria-label="Close editor">
                  <CalendarIcon name="close" />
                </button>
              </div>
              {confirm ? (
                <div className="sc-confirm">
                  <h3>
                    {confirm === 'remove'
                      ? 'Remove this local draft?'
                      : scheduled
                        ? 'Update this event?'
                        : 'Schedule on YouTube?'}
                  </h3>
                  <strong>{form.title}</strong>
                  {confirm === 'publish' && (
                    <>
                      <p>
                        {channel} · {PRIVACY_NAME[form.privacy]}
                      </p>
                      <p>{when.format(new Date(start))}</p>
                      <p>
                        {form.madeForKids === null
                          ? 'Audience unchanged'
                          : form.madeForKids
                            ? 'Made for kids'
                            : 'Not made for kids'}
                      </p>
                      {extras?.thumbnail && (
                        <img
                          alt="Thumbnail to publish on YouTube"
                          src={extras.thumbnail}
                          style={{ width: '100%', borderRadius: 6 }}
                        />
                      )}
                      {form.extras && hasExtras && <p>Include selected studio details</p>}
                      <small>
                        {scheduled ? 'This keeps the existing YouTube link.' : 'Scheduling creates a watch page.'} You
                        still start the broadcast in Review.
                      </small>
                    </>
                  )}
                  <div className="sc-actions">
                    <button disabled={busy} onClick={() => setConfirm(undefined)}>
                      Back
                    </button>
                    <button
                      className={confirm === 'remove' ? 'sc-danger' : 'sc-primary'}
                      disabled={busy || (confirm === 'publish' && (!allowRemote || needsImage))}
                      onClick={() => void save(confirm)}
                    >
                      {busy
                        ? 'Saving…'
                        : confirm === 'remove'
                          ? 'Remove draft'
                          : scheduled
                            ? 'Confirm update'
                            : 'Confirm schedule'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <fieldset disabled={buttonsDisabled}>
                    <label>
                      Title
                      <input
                        name="title"
                        placeholder="What are you streaming?"
                        maxLength={100}
                        value={form.title}
                        onChange={(e) => patch({ title: e.target.value })}
                      />
                    </label>
                    {!original && details.title && (
                      <button
                        className="sc-text"
                        onClick={() => patch({ title: details.title, description: details.description })}
                      >
                        Use studio title and description
                      </button>
                    )}
                    <div className="sc-date">
                      <label>
                        Date
                        <input
                          type="date"
                          min="1000-01-01"
                          max="9999-12-31"
                          value={form.day}
                          onChange={(e) => {
                            const day = e.target.value
                            patch({ day })
                            if (day && day.length === 10 && +day.slice(0, 4) >= 1000) select(day)
                          }}
                        />
                      </label>
                      <label>
                        Start time
                        <input type="time" value={form.time} onChange={(e) => patch({ time: e.target.value })} />
                      </label>
                    </div>
                    <small>
                      {timezone}
                      {start
                        ? ' · ' +
                          new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })
                            .formatToParts(new Date(start))
                            .find((v) => v.type === 'timeZoneName')?.value
                        : ''}
                    </small>
                    <label>
                      Description
                      <textarea
                        rows={3}
                        maxLength={5000}
                        value={form.description}
                        placeholder="What should viewers know?"
                        onChange={(e) => patch({ description: e.target.value })}
                      />
                    </label>
                    {form.agenda !== undefined && (
                      <label>
                        Private agenda · stays on this Mac
                        <textarea
                          rows={3}
                          value={form.agenda}
                          placeholder="One topic per line"
                          onChange={(e) => patch({ agenda: e.target.value })}
                        />
                      </label>
                    )}
                    <label>
                      Visibility
                      <select value={form.privacy} onChange={(e) => patch({ privacy: e.target.value as LivePrivacy })}>
                        {LIVE_PRIVACIES.map((v) => (
                          <option key={v} value={v}>
                            {PRIVACY_NAME[v]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Audience
                      <select
                        disabled={!!scheduled}
                        value={form.madeForKids === null ? '' : form.madeForKids ? 'kids' : 'general'}
                        onChange={(e) =>
                          patch({ madeForKids: e.target.value === '' ? null : e.target.value === 'kids' })
                        }
                      >
                        <option value="">{scheduled ? 'Set in YouTube Studio' : 'Choose audience'}</option>
                        <option value="general">Not made for kids</option>
                        <option value="kids">Made for kids</option>
                      </select>
                    </label>
                    {needsImage && <small role="status">{artwork?.error || 'Loading draft thumbnail…'}</small>}
                    {artwork?.image && (
                      <div className="sc-check">
                        <img alt="Draft thumbnail" src={artwork.image} />
                        <small>Producer thumbnail included when you schedule on YouTube.</small>
                      </div>
                    )}
                    {!scheduled && hasExtras && (
                      <label className="sc-check">
                        <input
                          type="checkbox"
                          checked={form.extras}
                          onChange={(e) => patch({ extras: e.target.checked })}
                        />
                        {studioImage && <img alt="Studio thumbnail" src={studioImage} />}
                        <span>
                          Include studio{' '}
                          {[studioImage && 'thumbnail', details.tags && 'tags', details.categoryId && 'category']
                            .filter(Boolean)
                            .join(', ')}{' '}
                          on YouTube
                        </span>
                      </label>
                    )}
                  </fieldset>
                  {!connected && <small>Ask Codex to connect YouTube. You can save local drafts now.</small>}
                  {error && (
                    <div className="sc-error" role="alert">
                      {error}
                    </div>
                  )}
                  <button
                    className="sc-primary"
                    disabled={buttonsDisabled || !allowRemote || needsImage}
                    onClick={() => void save('publish')}
                  >
                    {scheduled ? 'Update on YouTube' : 'Schedule on YouTube'}
                  </button>
                  {!scheduled && (
                    <div className="sc-actions">
                      <button disabled={buttonsDisabled || !snapshot} onClick={() => void save('save')}>
                        Save draft
                      </button>
                      {original && (
                        <button disabled={buttonsDisabled} className="sc-danger" onClick={() => void save('remove')}>
                          Remove draft
                        </button>
                      )}
                    </div>
                  )}
                  {form.extras && hasExtras && <small>Studio extras apply when you schedule on YouTube.</small>}
                </>
              )}
            </div>
          ) : (
            <>
              <h2>{dateTitle}</h2>
              {status && (
                <p role="status" className="sc-status">
                  {status}
                </p>
              )}
              {reading && <small role="status">Syncing calendar…</small>}
              {agenda.map((item) => card(item))}
              {!agenda.length && (
                <div className="sc-empty">
                  <CalendarIcon />
                  <strong>Nothing planned</strong>
                  {day >= today && (
                    <button onClick={plan} className="sc-text">
                      <CalendarIcon name="plus" />
                      Plan for this day
                    </button>
                  )}
                </div>
              )}
              {next.length > 0 && (
                <>
                  <h3>Up next</h3>
                  {next.map((item) => card(item, true))}
                </>
              )}
              <div className="sc-help">
                <strong>Plan with Codex</strong>
                <p>For streams, share the title, date, time, audience and visibility.</p>
                <p>Ask Codex to schedule your Shorts with a random gap of 18–24 hours between releases.</p>
                <small>
                  Scheduled streams support reminders. For the vertical live feed, use Stream now in Review.
                </small>
              </div>
            </>
          )}
        </aside>
      </div>
    </main>
  )
})
