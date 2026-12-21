import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LIVE_PRIVACIES, PRIVACY_NAME, type LivePrivacy } from '../src/shared/liveStream'
import { cleanAgenda, type ProducerAgenda } from '../src/shared/liveProducer'
import { unsafeScript } from '../src/shared/speakingProfile'
import { dateKey, suggestedStart, timeKey } from './calendarDates'
import { send, useDraftImage } from './calendarClient'
import {
  bookingRequest,
  initialStream,
  isEvent,
  startOf,
  writeBooking,
  type BookingContext,
  type LineupOrigin,
  type ReturnToCalendar,
  type StreamForm,
} from './lineupCalendar'
import { compileLineup, type Row, type Segment } from './showPlan'

export type PlannerProps = {
  booking: BookingContext
  origin?: LineupOrigin
  save: (agenda: ProducerAgenda, segments: Segment[], result?: ReturnToCalendar) => void
}
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
const dateLabel = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})

export function useLineupSchedule(p: PlannerProps, rows: Row[]) {
  const { booking, origin } = p
  const [context] = useState(booking)
  const [first] = useState(() => initialStream(context, origin))
  const [form, set] = useState(first)
  const [error, warn] = useState('')
  const [review, showReview] = useState(false)
  const [busy, saving] = useState(false)
  const writing = useRef(false)
  const modal = useRef<HTMLDialogElement>(null)
  const item = origin ? origin.item : context.selected
  const online = isEvent(item)
  const instant = online && item.instant
  const dated = !!(origin || form.day || form.time || (online && !instant))
  const start = startOf(form, item)
  const changed = JSON.stringify(form) !== JSON.stringify(first)
  const publicEdit =
    online &&
    (form.title !== first.title ||
      form.description !== first.description ||
      form.privacy !== first.privacy ||
      start !== startOf(first, item))
  const artwork = useDraftImage(online ? undefined : item)
  const picture = artwork?.image || (!item?.hasThumbnail && form.extras ? context.studio.thumbnail : '')
  const mismatch = booking.accountRevision !== context.accountRevision || booking.channelId !== context.channelId
  const extras = (!item?.hasThumbnail && context.studio.thumbnail) || context.studio.tags || context.studio.categoryId
  function patch(changes: Partial<StreamForm>) {
    warn('')
    set((old) => ({ ...old, ...changes }))
  }
  useLayoutEffect(() => {
    if (!review) return
    const el = modal.current!
    el.showModal()
    return () => el.close()
  }, [review])
  useEffect(() => {
    if (!busy) return
    const before = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [busy])
  function segments() {
    const only = rows[0]
    if (
      dated &&
      rows.length === 1 &&
      only &&
      !only.topic.trim() &&
      !only.link &&
      !only.script.trim() &&
      !only.minutes &&
      only.target === 'studio'
    )
      return { agenda: cleanAgenda({}), segments: [] }
    return compileLineup(rows)
  }
  function reviewSchedule() {
    if (writing.current) return
    warn('')
    try {
      segments()
      if (!start) throw Error('Choose a date and start time for this stream.')
      if (!form.title.trim()) throw Error('Give the stream a title first.')
      if (Date.parse(start) <= Date.now()) throw Error('Choose a future start time.')
      if (mismatch) throw Error('The channel changed. Reopen this lineup from Schedules.')
      showReview(true)
    } catch (e) {
      warn((e as Error).message)
    }
  }
  async function submit(publish = false) {
    if (writing.current || (publish && !review)) return
    warn('')
    try {
      const data = segments()
      if (mismatch) throw Error('The channel changed. Reopen this lineup from Schedules.')
      if (!publish && online) {
        if (publicEdit) throw Error('Use Review update to change the stream on YouTube.')
        p.save(data.agenda, data.segments, { item, message: 'Private lineup saved. The YouTube listing is unchanged.' })
        return
      }
      if (!dated && !publish) {
        if (changed && (unsafeScript(form.title) || unsafeScript(form.description)))
          throw Error('Remove credentials from your stream details.')
        if (changed) context.updateStudio(form.title.trim(), form.description.trim())
        p.save(data.agenda, data.segments)
        return
      }
      const input = bookingRequest(form, item, publish, context, artwork?.image)
      writing.current = true
      saving(true)
      const result = await writeBooking(input, send)
      p.save(data.agenda, data.segments, result)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      writing.current = false
      saving(false)
    }
  }
  const action = online ? 'Review update' : 'Schedule on YouTube'
  const controls = (
    <>
      {(!online || !publicEdit) && (
        <button
          disabled={busy}
          className={!dated || !context.channelName ? 'el-main' : ''}
          onClick={() => void submit()}
        >
          {busy && !review ? 'Saving…' : dated && !online ? 'Save draft' : 'Save lineup'}
        </button>
      )}
      {!instant && !!context.channelName && (
        <button className="el-main" disabled={busy} onClick={reviewSchedule}>
          {action}
        </button>
      )}
    </>
  )
  const fields = (
    <>
      <fieldset className="el-stream" aria-label="Stream details" disabled={busy || !!instant}>
        <label>
          Stream title
          <input
            placeholder="Give your stream a title"
            maxLength={100}
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
        </label>
        <label>
          What’s the stream about?
          <textarea
            rows={3}
            placeholder="Describe the show for viewers…"
            maxLength={5000}
            value={form.description}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </label>
        {!instant && (
          <div className="el-date">
            <label>
              Date
              <input
                type="date"
                min="1000-01-01"
                max="9999-12-31"
                value={form.day}
                onChange={(e) => {
                  const day = e.target.value
                  if (!day) return patch({ day: '', time: '' })
                  if (form.time || day.length !== 10) return patch({ day })
                  const when = suggestedStart(day)
                  patch({ day: dateKey(when), time: timeKey(when) })
                }}
              />
            </label>
            <label>
              Start time
              <input type="time" value={form.time} onChange={(e) => patch({ time: e.target.value })} />
            </label>
            <small>
              {timezone}
              {!context.channelName ? ' · Local drafts only' : ''}
            </small>
          </div>
        )}
      </fieldset>
      {!!error && !review && (
        <p className="el-error" role="alert">
          {error}
        </p>
      )}
      {review && (
        <dialog
          ref={modal}
          className="el-confirm"
          aria-label={action}
          onCancel={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (!busy) {
              showReview(false)
              warn('')
            }
          }}
        >
          <h2>{online ? 'Update this YouTube stream?' : 'Schedule on YouTube?'}</h2>
          <p>
            {context.channelName} · {dateLabel.format(new Date(start))}
          </p>
          <strong>{form.title}</strong>
          {form.description && <p className="el-description">{form.description}</p>}
          <fieldset disabled={busy}>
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
                disabled={online}
                value={form.madeForKids === null ? '' : form.madeForKids ? 'kids' : 'general'}
                onChange={(e) => patch({ madeForKids: e.target.value === '' ? null : e.target.value === 'kids' })}
              >
                <option value="">{online ? 'Set in YouTube Studio' : 'Choose audience'}</option>
                <option value="general">Not made for kids</option>
                <option value="kids">Made for kids</option>
              </select>
            </label>
            {!online && !!extras && (
              <label className="el-extra">
                <input type="checkbox" checked={form.extras} onChange={(e) => patch({ extras: e.target.checked })} />
                Include studio{' '}
                {[
                  !item?.hasThumbnail && context.studio.thumbnail && 'thumbnail',
                  context.studio.tags && 'tags',
                  context.studio.categoryId && 'category',
                ]
                  .filter(Boolean)
                  .join(', ')}
              </label>
            )}
            {picture && <img src={picture} alt="Thumbnail to publish" />}
          </fieldset>
          <p>
            {online ? 'Your watch link stays the same.' : 'This creates a watch page.'} Your private scripts and segment
            links stay on this Mac. The stream starts separately.
          </p>
          {(error || artwork?.error) && (
            <p className="el-error" role="alert">
              {error || artwork?.error}
            </p>
          )}
          <footer>
            <button
              disabled={busy}
              onClick={() => {
                showReview(false)
                warn('')
              }}
            >
              Back
            </button>
            <button
              disabled={
                busy ||
                !!(item?.hasThumbnail && !online && !artwork?.image) ||
                mismatch ||
                (!online && form.madeForKids === null)
              }
              onClick={() => void submit(true)}
              className="el-main"
            >
              {busy ? 'Saving…' : online ? 'Confirm update' : 'Confirm schedule'}
            </button>
          </footer>
        </dialog>
      )}
    </>
  )
  return {
    start,
    controls,
    fields,
    changed,
    busy,
    listing: { title: form.title, description: form.description },
    localStart: start ? form.day + 'T' + form.time : undefined,
    replaceListing: (title: string, description: string) => patch({ title, description }),
    canPlan: !busy && !review && !mismatch && !instant,
  }
}
