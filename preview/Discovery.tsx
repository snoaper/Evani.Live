import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { StreamListing } from '../src/shared/liveSeo'
import { youtubeEventId } from '../src/shared/youtubeEventId'
import { PrivateEvent } from './PrivateEvent'
import { PRIVACY_NAME, type LivePrivacy } from '../src/shared/liveStream'
import type { CalendarEvent, CalendarResponse } from './calendarTypes'
import { request } from './channel'
import type { Vertical } from './preferences'
import './discovery.css'

export const isDual = (mode: Vertical) => mode === 'fit' || mode === 'center' || mode === 'custom'

// A failure refreshing Shorts can accompany a complete set of upcoming live
// events. Keep those events, but never accept another account's snapshot.
export function studioEvents(result: CalendarResponse, revision?: string) {
  if (!('snapshot' in result) || !revision || result.snapshot.accountRevision !== revision) throw Error()
  const events = [...(result.snapshot.instant ?? []), ...result.snapshot.events]
  if (!events.length && result.snapshot.warning) throw Error()
  return events
}

type Picker = { mode: Vertical; change: (value: Vertical) => void; disabled: boolean }
export const formatName = {
  custom: 'Wide + custom 9:16',
  fit: 'Wide + YouTube Fit',
  center: 'Wide + YouTube Crop',
  portrait: 'Vertical only · Custom',
  off: 'Widescreen only',
} satisfies Record<Vertical, string>
export function FormatPicker({ mode, change, disabled }: Picker) {
  return (
    <label className="ev-line">
      Formats
      <select value={mode} disabled={disabled} onChange={(e) => change(e.currentTarget.value as Vertical)}>
        {Object.entries(formatName).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}
export type DiscoveryOptions = Omit<Picker, 'disabled'> & {
  channelId?: string
  accountRevision?: string
  select: (event: CalendarEvent) => void
}
type Props = DiscoveryOptions & {
  channel?: string
  draft?: {
    listing?: StreamListing
    categoryId: string
    thumbnail: string
    audience: string
    latency: 'low' | 'ultraLow'
  }
  formatCheck?: ReactNode
  creating: boolean
  onCreating: (value: boolean) => void
  disabled: boolean
  event?: CalendarEvent
  privacy: LivePrivacy
  confirmed: boolean
  confirm: (value: boolean) => void
  eligible: boolean
  verticalStreamId?: string
  chooseVertical: (id?: string) => void
}

type StreamOption = { id: string; title: string }

function setupIssue(row: CalendarEvent, privacy: LivePrivacy, kids?: boolean | null) {
  if (row.privacy !== privacy) return 'Visibility differs. Choose a ' + PRIVACY_NAME[privacy].toLowerCase() + ' event.'
  if (row.madeForKids == null) return 'Set the audience in Studio.'
  if (kids != null && kids !== row.madeForKids) return 'The audience differs. Check the audience in Review and Studio.'
  if (!row.autoStart) return 'Enable Auto-start in Studio.'
  if (!row.canUse || (row.instant && !row.bound)) return 'Check the main encoder key in Studio.'
  return ''
}

function VerticalKey({
  event,
  accountRevision,
  disabled,
  verticalStreamId,
  chooseVertical,
}: Pick<Props, 'accountRevision' | 'disabled' | 'verticalStreamId' | 'chooseVertical'> & { event: CalendarEvent }) {
  const [reload, setReload] = useState(0)
  const [options, setOptions] = useState<StreamOption[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!accountRevision) return
    let stale = false
    request('verticalOptions', { accountRevision, scheduled: { id: event.id, version: event.version } })
      .then(({ options }: { options: StreamOption[] }) => {
        if (!stale) setOptions(options.filter((item) => item.id && item.title.trim()))
      })
      .catch(() => {
        if (!stale) setError(true)
      })
    return () => {
      stale = true
    }
  }, [accountRevision, event.id, event.version, reload])

  if (!accountRevision) return <p role="alert">Check your YouTube connection to load stream keys.</p>
  const loading = !options && !error
  const titles = options?.map((item) => item.title.trim())
  const duplicate = (title: string) => titles?.indexOf(title.trim()) !== titles?.lastIndexOf(title.trim())
  return (
    <div className="ev-vertical-key">
      <div className="ev-find">
        <label htmlFor="ev-vertical-choice">Vertical stream key</label>
        <button
          type="button"
          disabled={disabled || loading}
          onClick={() => {
            chooseVertical()
            setOptions(undefined)
            setError(false)
            setReload((count) => count + 1)
          }}
        >
          {loading ? 'Loading…' : 'Refresh keys'}
        </button>
      </div>
      <select
        id="ev-vertical-choice"
        value={verticalStreamId ?? ''}
        disabled={disabled || !options?.length}
        onChange={(e) => chooseVertical(options?.find((item) => item.id === e.currentTarget.value)?.id)}
      >
        <option value="">Choose by name</option>
        {options?.map(({ id, title }) => (
          <option value={id} key={id} disabled={duplicate(title)}>
            {title}
          </option>
        ))}
      </select>
      {error && <p role="alert">Couldn’t load keys. Check the channel and refresh.</p>}
      {options?.length === 0 && (
        <p role="status">
          No idle vertical keys found. Create a separate reusable RTMP key in Studio, assign it to the vertical encoder,
          then refresh keys.
        </p>
      )}
      {titles?.some(duplicate) && <p role="status">Give duplicate keys unique names in Studio, then refresh keys.</p>}
    </div>
  )
}

export function Discovery({
  channel,
  draft,
  formatCheck,
  creating,
  onCreating,
  mode,
  change,
  disabled,
  event,
  privacy,
  channelId,
  accountRevision,
  select,
  confirmed,
  confirm,
  eligible,
  verticalStreamId,
  chooseVertical,
}: Props) {
  const [results, setResults] = useState<CalendarEvent[]>()
  const [keyRevision, setKeyRevision] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [link, setLink] = useState('')
  const [byLink, setByLink] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const blocked = disabled || loading || creating
  useEffect(() => {
    if (error || results) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [error, results])
  useEffect(() => {
    setLoading(false)
    return () => pending.current?.abort()
  }, [mode, disabled, accountRevision, privacy, event?.id])
  const kids = draft?.audience ? draft.audience === 'kids' : undefined
  const dual = isDual(mode)
  const custom = mode === 'custom'
  const portrait = mode === 'portrait'
  const studio = event
    ? 'https://studio.youtube.com/video/' + encodeURIComponent(event.id) + '/livestreaming'
    : channelId
      ? 'https://studio.youtube.com/channel/' + encodeURIComponent(channelId) + '/livestreaming'
      : 'https://studio.youtube.com/'
  async function find(raw?: string) {
    if (blocked) return
    setResults(undefined)
    setNote('')
    const id = raw === undefined ? event?.id : youtubeEventId(raw)
    if (!accountRevision) return setError('Reconnect YouTube to check your channel.')
    if (raw !== undefined && !id) return setError('Use a YouTube watch or Studio link, or the 11-character video ID.')
    pending.current?.abort()
    const requestController = new AbortController()
    pending.current = requestController
    if (event) chooseVertical()
    setLoading(true)
    setError('')
    try {
      const result: CalendarResponse = await request(
        'calendar',
        id ? { action: 'findEvent', accountRevision, id } : { action: 'findEvents', accountRevision },
        requestController.signal,
      )
      if (requestController.signal.aborted) return
      if ('error' in result) return setError(result.error)
      if (id) {
        if (!('event' in result) || result.event.id !== id) throw Error()
        if (!event) return setResults([result.event])
        const issue = setupIssue(result.event, privacy, event.madeForKids)
        if (issue) return setError(issue)
        setKeyRevision((value) => value + 1)
        select(result.event)
      } else {
        const events = studioEvents(result, accountRevision)
        setResults(events)
        if (!events.length) setByLink(true)
      }
    } catch {
      if (!requestController.signal.aborted)
        setError('Could not refresh Studio. Check the connected channel and try again.')
    } finally {
      if (!requestController.signal.aborted) setLoading(false)
    }
  }
  return (
    <section className="ev-discovery" aria-label="YouTube discovery">
      <FormatPicker mode={mode} change={change} disabled={blocked} />
      {privacy !== 'public' ? (
        <p>{PRIVACY_NAME[privacy]} streams are outside public discovery.</p>
      ) : event && !event.instant ? (
        <p>Scheduled streams support reminders, but YouTube excludes them from the vertical live feed.</p>
      ) : (
        <p>
          {dual
            ? 'Stream now can reach the Shorts feed.'
            : 'YouTube handles recommendations and subscriber notifications.'}
        </p>
      )}
      {portrait && (
        <p>
          <strong>Only your 9:16 layout goes live.</strong> Turn off Vertical canvas in YouTube Studio.
        </p>
      )}
      {dual && (
        <>
          <p>
            {custom ? (
              <>
                <strong>Two feeds.</strong> Evani sends widescreen and your custom 9:16 layout to the same event.
              </>
            ) : (
              <>
                <strong>One feed.</strong> Evani sends widescreen. YouTube creates 9:16 when you enable it in Studio.
                Choose Wide + custom 9:16 to send both from this Mac.
              </>
            )}
          </p>
          {custom && formatCheck}
          <div className="ev-find">
            <a href={studio} target="_blank" rel="noopener noreferrer">
              YouTube Studio ↗
            </a>
            <button type="button" disabled={blocked} onClick={() => find()}>
              {loading ? 'Checking…' : event ? 'Refresh event' : 'Find stream'}
            </button>
          </div>
          <details open={!!event}>
            <summary>YouTube setup</summary>
            <p>
              {!event && 'In Studio, open Stream → '}
              <strong>Vertical canvas</strong> →{' '}
              {custom
                ? 'Encoder. Assign a second key just for 9:16. If Encoder is missing, choose YouTube Fit or Crop.'
                : 'Edit layout → ' + (mode === 'fit' ? 'Fit to phone width.' : 'Center crop.')}{' '}
              {event
                ? 'Refresh event after changes in Studio.'
                : 'Set the audience and Auto-start, then find this event here.'}
            </p>
          </details>
          <div ref={feedback} aria-live="polite">
            {error && <p role="alert">{error}</p>}
            {results?.length === 0 && (
              <p>
                No upcoming or Stream now events found on <strong>{channel}</strong>. Find stream checks existing events
                only.
              </p>
            )}
            {note && <p>{note}</p>}
            {results?.map((row) => {
              const issue = setupIssue(row, privacy, kids)
              return (
                <button
                  type="button"
                  className="ev-found"
                  key={row.id}
                  disabled={blocked || !!issue}
                  onClick={() => select(row)}
                >
                  <strong>{row.title}</strong>
                  <span>
                    {row.instant ? 'Stream now' : new Date(row.start).toLocaleString()} · {PRIVACY_NAME[row.privacy]} ·{' '}
                    {row.id}
                  </span>
                  {issue && <span>{issue}</span>}
                </button>
              )
            })}
          </div>
          {!event && (
            <>
              <details open={byLink} onToggle={(e) => setByLink(e.currentTarget.open)}>
                <summary>Use YouTube link or ID</summary>
                <div className="ev-find ev-find-link">
                  <input
                    aria-label="YouTube stream link or video ID"
                    placeholder="Watch link or video ID"
                    maxLength={2048}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={blocked}
                    value={link}
                    onChange={(e) => {
                      setLink(e.currentTarget.value)
                      setError('')
                      setNote('')
                      setResults(undefined)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void find(link)
                      }
                    }}
                  />
                  <button type="button" disabled={blocked || !link.trim()} onClick={() => find(link)}>
                    Check link
                  </button>
                </div>
              </details>
              {privacy === 'private' && channel && accountRevision && draft && (
                <PrivateEvent
                  key={mode}
                  {...draft}
                  channel={channel}
                  accountRevision={accountRevision}
                  disabled={disabled || loading}
                  onCreating={onCreating}
                  onCreated={(created, warning) => {
                    setResults([created])
                    setLink('')
                    setByLink(false)
                    setError('')
                    setNote(warning || 'Private event created. Select it below to review the setup.')
                  }}
                />
              )}
            </>
          )}
        </>
      )}
      {custom && event && eligible && !error && (
        <VerticalKey
          key={keyRevision}
          event={event}
          accountRevision={accountRevision}
          disabled={disabled || loading}
          verticalStreamId={verticalStreamId}
          chooseVertical={chooseVertical}
        />
      )}
      {event && (event.bound || dual) && (
        <label className="ev-confirm-format">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={disabled || !eligible || (dual && (loading || !!error)) || (custom && !verticalStreamId)}
            onChange={(e) => confirm(e.currentTarget.checked)}
          />
          <span>
            {custom ? (
              <>
                I assigned this separate key to Vertical canvas → Encoder for event <strong>{event.id}</strong>.
                {event.bound && ' Use its assigned main key for widescreen.'}
              </>
            ) : (
              <>
                {dual ? 'I enabled Vertical canvas and matched the layout in Studio. ' : ''}
                {event.bound ? 'Use its assigned stream key.' : ''}
              </>
            )}
          </span>
        </label>
      )}
    </section>
  )
}
