import { useState } from 'react'
import { PRIVACY_NAME, type LivePrivacy } from '../src/shared/liveStream'
import type { CalendarEvent, CalendarResponse } from './calendarTypes'
import { request } from './channel'
import type { Vertical } from './preferences'
import './discovery.css'

type Picker = { mode: Vertical; change: (value: Vertical) => void; disabled: boolean }
export function FormatPicker({ mode, change, disabled }: Picker) {
  return (
    <label className="ev-line">
      Formats
      <select value={mode} disabled={disabled} onChange={(e) => change(e.currentTarget.value as Vertical)}>
        <option value="fit">Wide + vertical · Fit</option>
        <option value="center">Wide + vertical · Crop</option>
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
}: Props) {
  const [results, setResults] = useState<CalendarEvent[]>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const dual = mode !== 'off'
  const studio = event
    ? 'https://studio.youtube.com/video/' + encodeURIComponent(event.id) + '/livestreaming'
    : channelId
      ? 'https://studio.youtube.com/channel/' + encodeURIComponent(channelId) + '/livestreaming'
      : 'https://studio.youtube.com/'
  async function find() {
    setResults(undefined)
    setLoading(true)
    setError('')
    try {
      const result: CalendarResponse = await request('calendar', { action: 'list' })
      if (
        !('snapshot' in result) ||
        result.snapshot.warning ||
        !accountRevision ||
        result.snapshot.accountRevision !== accountRevision
      )
        throw Error()
      setResults([...(result.snapshot.instant ?? []), ...result.snapshot.events])
    } catch {
      setError('Could not refresh Studio. Check the connected channel and try again.')
    } finally {
      setLoading(false)
    }
  }
  return (
    <section className="ev-discovery" aria-label="YouTube discovery">
      <FormatPicker mode={mode} change={change} disabled={disabled} />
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
      {dual && (
        <>
          <div className="ev-find">
            <a href={studio} target="_blank" rel="noopener noreferrer">
              YouTube Studio ↗
            </a>
            {!event && (
              <button type="button" disabled={disabled || loading} onClick={() => void find()}>
                {loading ? 'Checking…' : 'Find stream'}
              </button>
            )}
          </div>
          <p>
            {!event && 'In Studio, open Stream → '}
            <strong>Vertical canvas</strong> → Edit layout → {mode === 'fit' ? 'Fit to phone width' : 'Center crop'}.{' '}
            {event ? '' : 'Set the audience and Auto-start. Selecting an event uses its own listing.'}
          </p>
          {!event && (
            <div aria-live="polite">
              {error && <p>{error}</p>}
              {results?.length === 0 && (
                <p>
                  No waiting events found. Finish setup in Studio and try again, or choose Widescreen only for a new
                  stream here.
                </p>
              )}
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
      {event && (event.bound || dual) && (
        <label className="ev-confirm-format">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={disabled}
            onChange={(e) => confirm(e.currentTarget.checked)}
          />
          <span>
            {dual ? 'I checked Vertical canvas for this event. ' : ''}
            {event.bound ? 'Use its assigned stream key.' : ''}
          </span>
        </label>
      )}
    </section>
  )
}
