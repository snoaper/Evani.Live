import { useEffect, useRef, useState } from 'react'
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
export function FormatPicker({ mode, change, disabled }: Picker) {
  return (
    <label className="ev-line">
      Formats
      <select value={mode} disabled={disabled} onChange={(e) => change(e.currentTarget.value as Vertical)}>
        <option value="custom">Wide + custom 9:16</option>
        <option value="fit">Wide + YouTube Fit</option>
        <option value="center">Wide + YouTube Crop</option>
        <option value="portrait">Vertical only · Custom</option>
        <option value="off">Widescreen only</option>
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

function VerticalKey({
  accountRevision,
  disabled,
  verticalStreamId,
  chooseVertical,
}: Pick<Props, 'accountRevision' | 'disabled' | 'verticalStreamId' | 'chooseVertical'>) {
  const [reload, setReload] = useState(0)
  const [options, setOptions] = useState<StreamOption[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!accountRevision) return
    let stale = false
    request('verticalOptions', { accountRevision })
      .then(({ options }: { options: StreamOption[] }) => {
        if (!stale) setOptions(options.filter((item) => item.id && item.title.trim()))
      })
      .catch(() => {
        if (!stale) setError(true)
      })
    return () => {
      stale = true
    }
  }, [accountRevision, reload])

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
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    setLoading(false)
    return () => pending.current?.abort()
  }, [mode])
  const dual = isDual(mode)
  const custom = mode === 'custom'
  const portrait = mode === 'portrait'
  const studio = event
    ? 'https://studio.youtube.com/video/' + encodeURIComponent(event.id) + '/livestreaming'
    : channelId
      ? 'https://studio.youtube.com/channel/' + encodeURIComponent(channelId) + '/livestreaming'
      : 'https://studio.youtube.com/'
  async function find() {
    pending.current?.abort()
    const requestController = new AbortController()
    pending.current = requestController
    if (event) chooseVertical()
    setResults(undefined)
    setLoading(true)
    setError('')
    try {
      const result: CalendarResponse = await request('calendar', { action: 'list' }, requestController.signal)
      if (requestController.signal.aborted) return
      const events = studioEvents(result, accountRevision)
      if (event) {
        const fresh = events.find((item) => item.id === event.id)
        if (!fresh?.canUse) {
          setError('This event is no longer ready. Check its audience, encoder and Auto-start in Studio, then refresh.')
          return
        }
        setKeyRevision((value) => value + 1)
        select(fresh)
      } else setResults(events)
    } catch {
      if (!requestController.signal.aborted)
        setError('Could not refresh Studio. Check the connected channel and try again.')
    } finally {
      if (!requestController.signal.aborted) setLoading(false)
    }
  }
  return (
    <section className="ev-discovery" aria-label="YouTube discovery">
      <FormatPicker mode={mode} change={change} disabled={disabled || loading} />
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
          <div className="ev-find">
            <a href={studio} target="_blank" rel="noopener noreferrer">
              YouTube Studio ↗
            </a>
            <button type="button" disabled={disabled || loading} onClick={find}>
              {loading ? 'Checking…' : event ? 'Refresh event' : 'Find stream'}
            </button>
          </div>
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
          {error && <p role="alert">{error}</p>}
          {!event && (
            <div aria-live="polite">
              {results?.length === 0 && <p>No waiting events found. Finish setup in Studio and try again.</p>}
              {results?.map((row) => (
                <button
                  type="button"
                  className="ev-found"
                  key={row.id}
                  disabled={disabled || !row.canUse}
                  onClick={() => select(row)}
                >
                  <strong>{row.title}</strong>
                  <span>
                    {row.instant ? 'Stream now' : new Date(row.start).toLocaleString()} · {PRIVACY_NAME[row.privacy]} ·{' '}
                    {row.id}
                  </span>
                  {!row.canUse && <span>Check the audience, encoder and Auto-start in Studio.</span>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {custom && event && eligible && !error && (
        <VerticalKey
          key={keyRevision}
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
