import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { agendaLink } from '../../../shared/agendaLinks'
import type { LineupProposal } from '../../../shared/lineupProducer'
import { lineupSnapshot } from '../../../shared/lineupSnapshot'
import { TOPIC_LENGTH, TOPIC_LIMIT } from '../../../shared/liveProducer'
import { canReschedule, type PlannedStream, type PlanYtState } from '../../../shared/liveShow'
import { unsafeScript } from '../../../shared/speakingProfile'
import {
  LINEUP_MINUTES_LIMIT,
  LINEUP_SCRIPT_LIMIT,
  validateLineup,
  validateLineupShow,
  type LineupSegment,
  type LineupShow,
} from '../../../shared/windowsLineup'
import { api } from '../util'
import { LineupProducer } from './LineupProducer'
import { estimatedStarts, localInput, localStart } from './lineupTime'
import './lineupEditor.css'

type Props = {
  pid: string
  planId?: string
  newShow?: LineupShow
  eventState?: PlanYtState
  onSaved(plan: PlannedStream, review: boolean): void
  close(): void
}
const shots = {
  '@keep': 'Keep current shot',
  '@original': 'Return to original scene',
  '@link': 'Show this link',
  '@camera': 'Camera',
  '@screen': 'Screen or window',
}
const shotName = (s: LineupSegment) => shots[(s.target || '@keep') as keyof typeof shots]
const producerShots = { studio: '@original', camera: '@camera', link: '@link' }
const showFields = (show: LineupShow) => ({
  title: show.title,
  description: show.description,
  when: show.at ? localInput(show.at) : '',
})
const stamp = (rows: LineupSegment[], fields: ReturnType<typeof showFields>) => JSON.stringify([rows, fields])

// The lineup is a separate local document. Never copy scripts or shot
// assignments into a plan's public fields, playlist or agenda page.
export function LineupEditor({ pid, planId, newShow, eventState, onSaved, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const producerDock = useRef<HTMLDivElement>(null)
  const topic = useRef<HTMLInputElement>(null)
  const date = useRef<HTMLInputElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const [rows, setRows] = useState<LineupSegment[]>([])
  const [fields, setFields] = useState({ title: '', description: '', when: '' })
  const [undo, setUndo] = useState<{ rows: LineupSegment[]; fields: typeof fields; index: number }>()
  const [index, select] = useState(0)
  const [saved, setSaved] = useState<{
    revision: string
    snapshot: string
    id?: string
    at?: number
    linked: boolean
  }>()
  const [busy, setBusy] = useState('Loading lineup…')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [rehearsing, rehearse] = useState(false)
  const [ask, confirm] = useState<'remove' | 'discard'>()
  const [opened, setOpened] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [refresh, reload] = useState(0)
  const dirty = saved && saved.snapshot !== stamp(rows, fields)
  const producerDisabled = !saved || !!busy || !!ask || rehearsing
  const replacing = !!(
    fields.title.trim() ||
    fields.description.trim() ||
    rows.some(
      (s) =>
        s.topic.trim() ||
        s.script?.trim() ||
        s.link?.trim() ||
        s.minutes !== undefined ||
        (s.target && s.target !== '@keep'),
    )
  )
  const at = localStart(fields.when, saved?.at)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const { current, withheld } = useMemo(
    () => lineupSnapshot('windows', fields, rows, index, at ? fields.when : undefined),
    [fields, rows, index, at],
  )
  // Selecting a segment leaves the draft intact. Editing any field, even
  // one withheld from Producer, invalidates a pending replacement.
  const revision = useMemo(() => ({ rows, fields }), [rows, fields])
  const { starts, total } = estimatedStarts(rows, at)
  const needsDate = !!saved?.id || !!newShow
  const reviewLabel = saved?.linked
    ? canReschedule(eventState || 'unknown')
      ? 'Review new event'
      : 'Review YouTube update'
    : 'Review YouTube schedule'
  const row = rows[index]
  const link = row?.link && !unsafeScript(row.link) ? agendaLink(row.link) : ''
  const hasShots = rows.some((s) => ['@camera', '@screen', '@link'].includes(s.target || ''))
  const untested = new Set(
    rows.filter((s) => s.target === '@link' && s.link && !checked.includes(s.link)).map((s) => s.link),
  )

  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  useEffect(() => {
    let current = true
    setBusy('Loading lineup…')
    setError('')
    void api
      .lineup({ op: 'load', planId })
      .then((result) => {
        if (!current) return
        if (!result.ok) return setError(result.error)
        // A new calendar day starts empty. Never copy or replace the
        // project's undated private draft when creating a separate plan.
        const initial = showFields(newShow ?? result.show)
        const segments = newShow ? [] : result.segments
        setUndo(undefined)
        setRows(segments)
        setFields(initial)
        select(0)
        setSaved({
          revision: result.revision,
          snapshot: stamp(segments, initial),
          id: result.planId || planId,
          at: newShow?.at ?? result.show.at,
          linked: !!result.plan?.broadcastId,
        })
      })
      .catch(() => {
        if (current) setError('Could not open this lineup. Try again.')
      })
      .finally(() => {
        if (current) setBusy('')
      })
    void api
      .segmentWindow('status')
      .then((s) => {
        if (current) setOpened(s.open)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [pid, planId, newShow, refresh])
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [index, rows.length, rehearsing])

  function leave() {
    if (busy) return
    if (dirty) confirm('discard')
    else close()
  }
  function focusTopic() {
    requestAnimationFrame(() => topic.current?.focus())
  }
  function go(to: number) {
    select(to)
    confirm(undefined)
    setNotice('')
    setError('')
  }
  function change(next: LineupSegment[], to: number) {
    setUndo(undefined)
    setRows(next)
    go(to)
  }
  function applyDraft({ title, description, segments }: LineupProposal) {
    if (producerDisabled) return
    const show = validateLineupShow({ title, description })
    if (!show.ok) return setError(show.error)
    if (!show.show.title || !segments.length || segments.some(({ shot }) => !Object.hasOwn(producerShots, shot)))
      return setError('Check the proposed title and segments before applying this draft.')
    const next = validateLineup(
      segments.map(({ topic, minutes, script, link, shot }) => ({
        topic,
        minutes,
        script,
        link,
        target: producerShots[shot],
      })),
    )
    if (!next.ok) return setError(next.error)
    setUndo({ rows, fields, index })
    setRows(next.segments)
    setFields({ ...fields, ...show.show })
    go(0)
    setNotice('Producer draft applied. Review and edit before saving.')
  }
  function undoDraft() {
    if (!undo || producerDisabled) return
    setFields(undo.fields)
    change(undo.rows, undo.index)
  }
  function patch(fields: Partial<LineupSegment>) {
    change(
      rows.map((s, i) => (i === index ? { ...s, ...fields } : s)),
      index,
    )
  }
  function editShow(change: Partial<typeof fields>) {
    setUndo(undefined)
    setFields({ ...fields, ...change })
    setError('')
    setNotice('')
  }
  function add() {
    change([...rows, { topic: '', target: '@keep' }], rows.length)
    focusTopic()
  }
  function move(delta: number) {
    const to = index + delta
    if (to < 0 || to >= rows.length) return
    const next = rows.slice()
    next.splice(to, 0, ...next.splice(index, 1))
    change(next, to)
  }
  function remove() {
    change(
      rows.filter((_, i) => i !== index),
      Math.max(0, Math.min(index, rows.length - 2)),
    )
  }
  function validatedSegments() {
    const validity = validateLineup(rows)
    if (validity.ok) return validity.segments
    const at = rows.findIndex((s) => !validateLineup([s]).ok)
    if (at >= 0) select(at)
    setError(validity.error)
  }
  async function save(review = false) {
    if (busy || !saved) return
    if (date.current?.validity.badInput || (!at && (fields.when || review || needsDate))) {
      date.current?.focus()
      return setError('Choose a valid local date and time.')
    }
    const details = validateLineupShow(
      { title: fields.title, description: fields.description, ...(at && { at }) },
      needsDate,
    )
    if (!details.ok) return setError(details.error)
    const segments = validatedSegments()
    if (!segments) return
    setBusy('Saving lineup…')
    setError('')
    setNotice('')
    try {
      const result = await api.lineup({
        op: 'save',
        planId: saved.id,
        revision: saved.revision,
        segments,
        show: details.show,
      })
      if (!result.ok) return setError(result.error)
      const updated = showFields(result.show)
      setUndo(undefined)
      setRows(result.segments)
      setFields(updated)
      setSaved({
        revision: result.revision,
        snapshot: stamp(result.segments, updated),
        id: result.planId,
        at: result.show.at,
        linked: !!result.plan?.broadcastId,
      })
      if (result.plan) onSaved(result.plan, review)
      setNotice(
        result.plan
          ? result.plan.broadcastId
            ? 'Saved in Planner. Review the event to send your changes to YouTube.'
            : 'Saved in Planner. Choose “Load today’s plan” in Live Studio before streaming.'
          : 'Saved on this PC for streams without a loaded plan.',
      )
    } catch {
      setError('Save could not be confirmed. Reopen this lineup to check it.')
    } finally {
      setBusy('')
    }
  }
  async function preview(op: 'preview' | 'show' | 'close') {
    if (busy || (op === 'preview' && !link)) return
    setBusy(op === 'preview' ? 'Loading the link…' : 'Updating show window…')
    setError('')
    setNotice('')
    try {
      const result = await api.segmentWindow(op, op === 'preview' ? link : undefined)
      setOpened(result.open)
      if (result.error) return setError(result.error)
      if (op === 'preview' || op === 'close') void api.liveRefresh(pid).catch(() => {})
      if (op === 'preview') {
        if (!result.ready) return setError('Check that the show window is open and visible.')
        setChecked((old) => (old.includes(link) ? old : [...old, link]))
        setNotice('Loaded in the muted show window. Bring it forward to check the page.')
      } else if (op === 'close') {
        setChecked([])
        setNotice('Show window closed. Preview a link again to prepare it for the stream.')
      }
    } catch {
      setError('Could not update the show window. Check the link and try again.')
    } finally {
      setBusy('')
    }
  }
  const linkTools = (row?.link || row?.target === '@link' || opened) && (
    <div className="lu-links">
      {(row?.link || row?.target === '@link') && (
        <button type="button" disabled={!link} onClick={() => void preview('preview')}>
          Preview link
        </button>
      )}
      {opened && (
        <>
          <button type="button" onClick={() => void preview('show')}>
            Bring window forward ↗
          </button>
          <button type="button" onClick={() => void preview('close')}>
            Close window
          </button>
        </>
      )}
    </div>
  )
  const shotHint =
    row?.target === '@link'
      ? 'Preview a public HTTPS page before the show. Leave the muted show window open and approve it in Director.'
      : row?.target === '@camera' || row?.target === '@screen'
        ? 'During the stream, approve the source in Director and assign it to this segment in Agenda.'
        : row?.target === '@original'
          ? 'Return to your starting scene when this segment begins.'
          : 'Leave the picture as it is.'

  return createPortal(
    <dialog
      ref={dialog}
      className="ev-lineup"
      aria-labelledby="lu-title"
      data-test="lineup-editor"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (ask) confirm(undefined)
        else leave()
      }}
    >
      <header>
        <div>
          <span className="lu-kicker">
            Off air ·{' '}
            {saved?.linked
              ? 'Linked to YouTube'
              : saved?.id
                ? 'Planned stream'
                : newShow
                  ? 'New plan'
                  : 'Project draft'}
          </span>
          <h2 id="lu-title">
            Lineup <span>{rehearsing && fields.title}</span>
          </h2>
        </div>
        <div className="lu-producer-controls">
          {undo && (
            <button type="button" disabled={producerDisabled} onClick={undoDraft}>
              Undo draft
            </button>
          )}
          <LineupProducer
            dock={producerDock}
            revision={revision}
            request={api.planVoice}
            build={api.buildLineup}
            current={current}
            withheld={withheld}
            replacing={replacing}
            disabled={producerDisabled}
            apply={applyDraft}
          />
        </div>
        <button type="button" className="lu-close" aria-label="Close lineup" disabled={!!busy} onClick={leave}>
          ×
        </button>
      </header>
      {saved && (
        <fieldset disabled={!!busy || !!ask} className="lu-work">
          <section aria-label="Stream details" className="lu-show">
            <label>
              Stream title
              <input
                type="text"
                data-test="lu-title"
                maxLength={100}
                value={fields.title}
                placeholder="Name your stream"
                onChange={(e) => editShow({ title: e.target.value })}
              />
            </label>
            <label>
              Date and time · {timezone || 'Local'}
              <input
                type="datetime-local"
                data-test="lu-start"
                ref={date}
                value={fields.when}
                required={needsDate}
                onChange={(e) => editShow({ when: e.target.value })}
              />
            </label>
            <label>
              Description
              <textarea
                data-test="lu-description"
                maxLength={5000}
                rows={2}
                value={fields.description}
                placeholder="What is this stream about?"
                onChange={(e) => editShow({ description: e.target.value })}
              />
            </label>
            <p>
              {withheld ? (
                <span role="alert">
                  Producer skips sensitive text and invalid or private links. Check these fields before replacing your
                  lineup.
                </span>
              ) : saved.linked ? (
                'Saving changes your local plan. Review the event before updating YouTube.'
              ) : at || needsDate ? (
                'Save to Planner, then review the title, description and time before scheduling on YouTube.'
              ) : (
                'Add a date to save a plan in Planner. Leave it blank for an unscheduled stream.'
              )}
            </p>
          </section>
          <section aria-label="Agenda order" className="lu-order">
            <div className="lu-bar">
              <strong>
                Agenda · {rows.length}
                {total ? ' · ' + total + ' min' : ''}
              </strong>
              {!rehearsing && rows.length > 0 && (
                <button type="button" disabled={rows.length >= TOPIC_LIMIT} onClick={add}>
                  + Add segment
                </button>
              )}
            </div>
            <ol>
              {rows.map((entry, i) => (
                <li key={i}>
                  <button
                    type="button"
                    ref={index === i ? selected : undefined}
                    aria-current={index === i ? 'step' : undefined}
                    onClick={() => go(i)}
                  >
                    <span>{String(i + 1).padStart(2, '0')}</span>
                    <div>
                      {(starts[i] || !!entry.minutes) && (
                        <div className="lu-time" data-test="lu-time">
                          {[starts[i], entry.minutes ? entry.minutes + ' min' : ''].filter(Boolean).join(' · ')}
                        </div>
                      )}
                      <strong>{entry.topic.trim() || 'Untitled segment'}</strong>
                      <small>
                        {shotName(entry)}
                        {entry.script?.trim() ? ' · Script' : ''}
                      </small>
                    </div>
                  </button>
                </li>
              ))}
            </ol>
            {hasShots && (
              <p>Source approvals last one stream. In Dynamic, run Check setup before starting the lineup.</p>
            )}
          </section>
          <section
            className="lu-edit"
            key={index + '-' + rehearsing}
            aria-label={rehearsing ? 'Rehearsal' : 'Edit segment'}
          >
            {row && (
              <div className="lu-script">
                <div className="lu-bar">
                  <label htmlFor="lu-script">Private script</label>
                  <span>
                    {[starts[index], row.minutes && row.minutes + ' min', shotName(row)].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <textarea
                  id="lu-script"
                  data-test="lu-script"
                  maxLength={LINEUP_SCRIPT_LIMIT}
                  value={row.script || ''}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => patch({ script: e.target.value || undefined })}
                  placeholder="What do you want to say?"
                />
                {rows[index + 1]?.topic && (
                  <div className="lu-next">
                    <strong>Up next</strong>
                    <span>{rows[index + 1].topic}</span>
                  </div>
                )}
              </div>
            )}
            {!row ? (
              <div className="lu-empty">
                <h3>What opens the show?</h3>
                <p>Give each segment a topic, then add a shot, a link or a few lines to read.</p>
                <button type="button" className="lu-main" onClick={add}>
                  Add first segment
                </button>
              </div>
            ) : rehearsing ? (
              <div className="lu-controls">
                <div className="lu-bar">
                  <strong>
                    Rehearsal · {index + 1} of {rows.length}
                    {starts[index] && ' · ' + starts[index]}
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      rehearse(false)
                      focusTopic()
                    }}
                  >
                    Edit segment
                  </button>
                </div>
                <article className="lu-cue">
                  <span className="lu-kicker">{shotName(row)}</span>
                  <h3>{row.topic}</h3>
                  <p>{shotHint}</p>
                  {row.link && <span className="lu-url">{row.link}</span>}
                  {linkTools}
                </article>
                <div className="lu-bar">
                  <button type="button" disabled={!index} onClick={() => go(index - 1)}>
                    ← Previous
                  </button>
                  {index + 1 < rows.length ? (
                    <button type="button" className="lu-main" onClick={() => go(index + 1)}>
                      Next segment →
                    </button>
                  ) : (
                    <button type="button" onClick={() => go(0)}>
                      Restart rehearsal
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="lu-controls">
                <div className="lu-bar">
                  <strong>Segment {index + 1}</strong>
                  <div className="lu-move">
                    <button type="button" aria-label="Move segment up" disabled={!index} onClick={() => move(-1)}>
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label="Move segment down"
                      disabled={index === rows.length - 1}
                      onClick={() => move(1)}
                    >
                      ↓
                    </button>
                    <button type="button" onClick={() => confirm('remove')}>
                      Remove
                    </button>
                  </div>
                </div>
                <div className="lu-topic">
                  <label>
                    Topic
                    <input
                      ref={topic}
                      data-test="lu-topic"
                      type="text"
                      maxLength={TOPIC_LENGTH}
                      value={row.topic}
                      onChange={(e) => patch({ topic: e.target.value })}
                      placeholder="What are we covering?"
                    />
                  </label>
                  <label>
                    Minutes
                    <input
                      type="number"
                      min={1}
                      max={LINEUP_MINUTES_LIMIT}
                      step={1}
                      placeholder="Optional"
                      value={row.minutes ?? ''}
                      onChange={(e) => patch({ minutes: e.target.value === '' ? undefined : Number(e.target.value) })}
                    />
                  </label>
                </div>
                <p>Minutes estimate when the next segment starts. You advance each segment yourself.</p>
                <label>
                  Shot
                  <select
                    value={row.target || '@keep'}
                    onChange={(e) => patch({ target: e.target.value as LineupSegment['target'] })}
                  >
                    {Object.entries(shots).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <p>{shotHint}</p>
                <label>
                  HTTPS link {row.target === '@link' ? '· Required' : '· Optional'}
                  <input
                    type="url"
                    maxLength={2048}
                    value={row.link || ''}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => patch({ link: e.target.value || undefined })}
                    placeholder="https://example.com"
                  />
                </label>
                {linkTools}
                <p>
                  Voice and Build lineup share these scripts with Producer. Scripts stay off the agenda page and
                  YouTube. Keep passwords and keys out of this lineup.
                </p>
              </div>
            )}
          </section>
        </fieldset>
      )}
      <div ref={producerDock} className="lp-slot" />
      <footer>
        {ask ? (
          <>
            <strong>{ask === 'remove' ? 'Remove this segment and its script?' : 'Discard your lineup changes?'}</strong>
            <button type="button" onClick={() => confirm(undefined)}>
              Cancel
            </button>
            <button type="button" className="lu-danger" onClick={() => (ask === 'remove' ? remove() : close())}>
              {ask === 'remove' ? 'Remove segment' : 'Discard changes'}
            </button>
          </>
        ) : (
          <>
            <span role={error ? 'alert' : 'status'}>
              {error ||
                busy ||
                notice ||
                (rehearsing && untested.size
                  ? untested.size + (untested.size === 1 ? ' link to preview' : ' links to preview')
                  : dirty
                    ? 'Unsaved changes'
                    : 'Rehearse without switching live shots.')}
            </span>
            {saved ? (
              <>
                <button
                  type="button"
                  disabled={!!busy || !rows.length}
                  onClick={() => {
                    if (rehearsing) rehearse(false)
                    else if (validatedSegments()) {
                      go(0)
                      rehearse(true)
                    }
                  }}
                >
                  {rehearsing ? 'Back to editing' : 'Rehearse'}
                </button>
                <button
                  type="button"
                  className={at ? '' : 'lu-main'}
                  disabled={!!busy || (!rows.length && !dirty && !at)}
                  onClick={() => void save()}
                >
                  {at ? 'Save to Planner' : 'Save lineup'}
                </button>
                <button
                  type="button"
                  className={at ? 'lu-main' : ''}
                  disabled={!!busy || !at}
                  title={
                    at ? 'Save locally and review before sending anything to YouTube' : 'Choose a date and time first'
                  }
                  onClick={() => void save(true)}
                >
                  {reviewLabel}
                </button>
              </>
            ) : (
              !busy && (
                <button type="button" onClick={() => reload(refresh + 1)}>
                  Retry
                </button>
              )
            )}
          </>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
