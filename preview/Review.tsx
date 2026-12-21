import { Discovery, isDual, type DiscoveryOptions } from './Discovery'
import { studioHeaders } from './windowId'
import { OpeningPoll } from '../src/renderer/src/components/BroadcastControls'
import { LevelMeter } from '../src/renderer/src/components/LevelMeter'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { introTime } from './introPlayback'
import type { IntroClip } from './introStore'
import type { CalendarEvent } from './calendarTypes'
import { GoLiveButton } from '../src/renderer/src/components/GoLiveButton'
import { AutoSeo, useListingReview, type ListingWriter } from '../src/renderer/src/components/AutoSeo'
import type { StreamListing } from '../src/shared/liveSeo'
import { PRIVACY_NAME, type LivePrivacy } from '../src/shared/liveStream'

interface Props {
  categoryId?: string
  formatCheck?: ReactNode
  lineup?: string
  channel?: string
  discovery?: DiscoveryOptions
  scheduled?: CalendarEvent
  onDetach?: () => void
  intro?: IntroClip | null
  original: StreamListing
  localWriter?: boolean
  thumbnail: string
  privacy: LivePrivacy
  changePrivacy: (value: LivePrivacy) => void
  audience: string
  startWithPoll: boolean
  changePoll: (checked: boolean) => void
  setAudience: (value: string) => void
  source: string
  quality: string
  latency: 'low' | 'ultraLow'
  micLevel: number | null
  desktopLevel: number | null
  mic: boolean
  desktop: boolean
  desktopStatus?: string
  camera: boolean
  busy: boolean
  starting: boolean
  onBack: () => void
  onEdit: () => void
  onConnect: () => void
  onRecord: () => void
  onGoLive: (listing: StreamListing, playIntro: boolean, verticalStreamId?: string) => void
}
const writeOnMac: ListingWriter = async (brief, signal) => {
  const res = await fetch('/seo', {
    method: 'POST',
    headers: studioHeaders,
    body: JSON.stringify(brief),
    signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
  })
  return res.ok ? res.json() : null
}
const meterLabel = (level: number | null) => (level === null ? '…' : Math.round(level * 60 - 60) + ' dB')
const localTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
const latencyName = { normal: 'Normal', low: 'Low', ultraLow: 'Ultra-low' }

function ScheduledDetails({ event, busy, onDetach }: { event: CalendarEvent } & Pick<Props, 'busy' | 'onDetach'>) {
  const start = Date.parse(event.start)
  return (
    <section aria-label="Selected YouTube event" style={{ overflowWrap: 'anywhere', lineHeight: 1.3 }}>
      <div id="ev-scheduled-summary">
        {event.instant ? (
          <strong style={{ color: 'var(--mint)', display: 'block' }}>Stream now</strong>
        ) : (
          <time dateTime={event.start} style={{ color: 'var(--mint)', display: 'block' }}>
            {Number.isFinite(start) ? localTime.format(start) : 'Start time unavailable'}
          </time>
        )}
        <strong>{event.title}</strong>
      </div>
      <div
        role="region"
        aria-label="Event description"
        tabIndex={0}
        style={{ maxHeight: '3lh', overflowY: 'auto', whiteSpace: 'pre-wrap', color: '#b9c3cf', fontSize: 12 }}
      >
        {event.description || 'No description'}
      </div>
      <div className="ev-line" style={{ flexWrap: 'wrap', gap: '0 6px' }}>
        <small title="YouTube video ID">ID · {event.id}</small>
        {onDetach && (
          <button type="button" disabled={busy} onClick={onDetach} style={{ color: 'var(--mint)', fontSize: 12 }}>
            Use a new stream instead
          </button>
        )}
      </div>
    </section>
  )
}

// Keep scheduled events out of the draft editor entirely. Even mounting the
// listing hook would generate suggestions for a different, unscheduled stream.
export function Review(p: Props) {
  const event = p.scheduled
  const key = JSON.stringify([
    p.discovery?.accountRevision,
    p.discovery?.channelId,
    p.channel,
    event?.id,
    event?.version,
    event?.bound,
    event?.canUse,
  ])
  return event ? <ReviewPanel key={key} {...p} /> : <NewStreamReview key={key} {...p} />
}

function NewStreamReview(p: Props) {
  const review = useListingReview(p.original, p.localWriter ? writeOnMac : undefined)
  return <ReviewPanel {...p} review={review} />
}

function ReviewPanel(p: Props & { review?: ReturnType<typeof useListingReview> }) {
  const { scheduled, review } = p
  const panel = useRef<HTMLElement>(null)
  const mode = p.discovery?.mode ?? 'off'
  const dual = isDual(mode)
  const custom = mode === 'custom'
  const portrait = mode === 'portrait'
  const [assignment, setAssignment] = useState<{ mode: typeof mode; confirmed: boolean; id?: string }>()
  // A format can also change outside Review. Never reuse consent after switching back.
  if (assignment && assignment.mode !== mode) setAssignment(undefined)
  const confirmed = assignment?.mode === mode && assignment.confirmed
  const verticalStreamId = custom && assignment?.mode === mode ? assignment.id : undefined
  const formatReady = scheduled ? !(dual || scheduled.bound) || (confirmed && (!custom || !!verticalStreamId)) : !dual
  const [skipId, setSkipId] = useState<string>()
  const [creating, setCreating] = useState(false)
  const busy = p.busy || creating
  const playIntro = !!p.intro?.enabled && p.intro.id !== skipId
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
    panel.current?.focus({ preventScroll: true })
  }, [])
  const unavailable = p.intro === undefined || (p.intro?.enabled && p.intro.unavailable)
  const privacy = scheduled?.privacy ?? p.privacy
  const latency = scheduled ? scheduled.latency : p.latency
  const dvr = scheduled ? scheduled.dvr : true
  const kids = scheduled ? scheduled.madeForKids : p.audience === 'kids'
  const listing = scheduled ? { title: scheduled.title, description: scheduled.description, tags: [] } : review?.listing
  const eligible = scheduled
    ? scheduled.canUse &&
      scheduled.autoStart &&
      kids !== null &&
      (scheduled.instant ? !!scheduled.bound : Number.isFinite(Date.parse(scheduled.start)))
    : review?.ready && p.audience
  const ready = eligible && formatReady && !busy && !unavailable
  const audienceHint = p.audience ? '' : 'Choose who the stream is made for.'
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Review stream"
      className="ev-checkout ev-review-panel"
      onKeyDown={(e) => {
        if (!busy && e.key === 'Escape' && e.target === e.currentTarget) p.onBack()
      }}
    >
      <header>
        {scheduled ? (
          <h2 style={{ fontSize: 'clamp(16px, 1.4vw, 19px)' }}>
            {scheduled.instant ? 'YouTube Studio event' : 'Scheduled YouTube event'}
          </h2>
        ) : (
          <h2>Review stream</h2>
        )}
        <button onClick={p.onBack} aria-label="Close review" disabled={busy}>
          ×
        </button>
      </header>
      <div className="ev-review-scroll">
        {scheduled && <ScheduledDetails event={scheduled} busy={p.busy} onDetach={p.onDetach} />}
        {review && !review.open && (
          <button
            className="ev-review-title"
            onClick={() => review.setOpen(true)}
            disabled={busy}
            aria-label="Edit stream details"
          >
            {p.thumbnail && <img src={p.thumbnail} alt="Stream thumbnail" />}
            <b>{review.fields.title.trim() || 'Add a title to go live'}</b>
          </button>
        )}
        {review && <AutoSeo review={review} busy={busy} onDetails={p.onEdit} />}
        {!review?.open && (
          <>
            <div className="ev-check-list">
              {!!p.lineup && <div style={{ whiteSpace: 'normal' }}>{p.lineup}</div>}
              <div className="ev-review-source">
                <span title={p.source}>{p.source}</span>
                <span>Camera {p.camera ? 'on' : 'off'}</span>
              </div>
              <div style={scheduled ? { whiteSpace: 'normal' } : undefined}>
                {p.quality} · {latency ? latencyName[latency] + ' latency' : 'Latency unknown'} · DVR{' '}
                {dvr === null ? 'unknown' : dvr ? 'on' : 'off'}
              </div>
              <div className="ev-review-meter">
                Mic
                <LevelMeter test="review-mic" level={p.micLevel} />
                <span>{p.mic ? meterLabel(p.micLevel) : 'Off'}</span>
              </div>
              <div className="ev-review-meter">
                Desktop
                <LevelMeter test="review-desktop" label="Desktop level" level={p.desktopLevel} />
                <span>{p.desktop ? meterLabel(p.desktopLevel) : 'Off'}</span>
              </div>
              {p.desktopStatus && (
                <div className="ev-audio-status" title={p.desktopStatus}>
                  {p.desktopStatus}
                </div>
              )}
            </div>
            {p.channel && (
              <>
                {unavailable ? (
                  <small role="alert">Check Intro video in Settings before going live.</small>
                ) : (
                  p.intro?.enabled && (
                    <label className="ev-review-intro" title={p.intro.name}>
                      <input
                        type="checkbox"
                        checked={playIntro}
                        disabled={p.busy}
                        onChange={(e) => setSkipId(e.currentTarget.checked ? undefined : p.intro?.id)}
                      />
                      <span>
                        Play intro first · {introTime(p.intro.duration)} · {p.intro.name}
                      </span>
                    </label>
                  )
                )}
                {scheduled ? (
                  <>
                    <div className="ev-line">
                      Audience
                      <span>{kids === null ? 'Unknown' : kids ? 'Made for kids' : 'Not made for kids'}</span>
                    </div>
                    {!eligible && <small role="alert">This event is unavailable. Check it in the calendar.</small>}
                    {scheduled.autoStop === true && (
                      <small role="status">
                        Turn off Auto-stop in{' '}
                        <a
                          href={
                            'https://studio.youtube.com/video/' + encodeURIComponent(scheduled.id) + '/livestreaming'
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          YouTube Studio
                        </a>{' '}
                        to keep this event open if the encoder disconnects. Refresh Schedules when done.
                      </small>
                    )}
                  </>
                ) : (
                  <>
                    <label className="ev-line">
                      Visibility
                      <select
                        disabled={busy}
                        value={p.privacy}
                        onChange={(e) => p.changePrivacy(e.target.value as LivePrivacy)}
                      >
                        {(['private', 'unlisted', 'public'] as const).map((v) => (
                          <option key={v} value={v}>
                            {PRIVACY_NAME[v]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="ev-line">
                      Audience
                      <select disabled={busy} value={p.audience} onChange={(e) => p.setAudience(e.target.value)}>
                        <option value="">Choose audience</option>
                        <option value="general">Not made for kids</option>
                        <option value="kids">Made for kids</option>
                      </select>
                    </label>
                    <div className="ev-audience-note" role="status">
                      {audienceHint}
                    </div>
                  </>
                )}
                {p.discovery && (
                  <Discovery
                    key={JSON.stringify([mode, privacy, p.audience])}
                    {...p.discovery}
                    creating={creating}
                    onCreating={setCreating}
                    channel={p.channel}
                    formatCheck={p.formatCheck}
                    draft={
                      review
                        ? {
                            listing: review.ready ? (review.listing ?? undefined) : undefined,
                            thumbnail: p.thumbnail,
                            categoryId: p.categoryId ?? '',
                            latency: p.latency,
                            audience: p.audience,
                          }
                        : undefined
                    }
                    disabled={p.busy}
                    event={scheduled}
                    privacy={privacy}
                    confirmed={confirmed}
                    confirm={(value) => setAssignment({ mode, confirmed: value, id: verticalStreamId })}
                    verticalStreamId={verticalStreamId}
                    chooseVertical={(id) => setAssignment({ mode, confirmed: false, id })}
                    eligible={!!eligible}
                  />
                )}
                <OpeningPoll checked={p.startWithPoll} onChange={p.changePoll} kids={kids !== false} busy={p.busy} />
              </>
            )}
            {!p.channel && custom && p.formatCheck}
            {!p.channel && (
              <button className="ev-yt-connect" onClick={p.onConnect} disabled={p.busy}>
                Connect YouTube
              </button>
            )}
            <button className="ev-record-local" disabled={busy} onClick={p.onRecord}>
              {custom || portrait ? 'Start local recording · 9:16 only' : 'Start local recording'}
            </button>
            <small>Keep this tab visible. Break keeps audio on.</small>
          </>
        )}
      </div>
      {!review?.open && p.channel && (
        <div className="ev-review-action">
          <div className="ev-destination" id="ev-destination">
            <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true">
              <rect width="20" height="14" rx="4" fill="#ff273c" />
              <path d="M8 4 14 7 8 10Z" fill="white" />
            </svg>
            <span title={p.channel}>YouTube · {p.channel}</span>
            <strong data-privacy={privacy}>{PRIVACY_NAME[privacy]}</strong>
          </div>
          {scheduled && eligible && formatReady && <small>Go live starts this event now.</small>}
          {dual && !scheduled && (
            <small>{custom && p.formatCheck ? 'Test locally above. ' : ''}Select an event to stream on YouTube.</small>
          )}
          {scheduled && eligible && !formatReady && (
            <small role="status">
              {custom && !verticalStreamId
                ? 'Select the separate vertical key above.'
                : 'Confirm the Studio setup above to continue.'}
            </small>
          )}
          {portrait && <small className="ev-output-summary">Vertical only · 9:16</small>}
          {dual && scheduled && formatReady && (
            <small className="ev-output-summary">
              {custom ? 'Two encoders · Widescreen + custom 9:16' : 'One encoder · YouTube creates 9:16'}
            </small>
          )}
          <GoLiveButton
            disabled={!ready}
            aria-busy={p.starting}
            aria-describedby={scheduled ? 'ev-scheduled-summary ev-destination' : 'ev-destination'}
            onClick={() => {
              if (!ready || !listing) return
              if (verticalStreamId) p.onGoLive(listing, playIntro, verticalStreamId)
              else p.onGoLive(listing, playIntro)
            }}
          />
        </div>
      )}
    </aside>
  )
}
