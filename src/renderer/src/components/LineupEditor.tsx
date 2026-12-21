import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { agendaLink } from '../../../shared/agendaLinks'
import { TOPIC_LENGTH, TOPIC_LIMIT } from '../../../shared/liveProducer'
import { unsafeScript } from '../../../shared/speakingProfile'
import { LINEUP_SCRIPT_LIMIT, validateLineup, type LineupSegment } from '../../../shared/windowsLineup'
import { api } from '../util'
import './lineupEditor.css'

type Props = { pid: string; planId?: string; title: string; close(): void }
const shots = {
  '@keep': 'Keep current shot',
  '@original': 'Return to original scene',
  '@link': 'Show this link',
  '@camera': 'Camera',
  '@screen': 'Screen or window',
}
const shotName = (s: LineupSegment) => shots[(s.target || '@keep') as keyof typeof shots]
const stamp = (rows: LineupSegment[]) => JSON.stringify(rows)

// The lineup is a separate local document. Never copy scripts or shot
// assignments into a plan's public fields, playlist or agenda page.
export function LineupEditor({ pid, planId, title, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const topic = useRef<HTMLInputElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const [rows, setRows] = useState<LineupSegment[]>([])
  const [index, select] = useState(0)
  const [saved, setSaved] = useState<{ revision: string; snapshot: string }>()
  const [busy, setBusy] = useState('Loading lineup…')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [rehearsing, rehearse] = useState(false)
  const [ask, confirm] = useState<'remove' | 'discard'>()
  const [opened, setOpened] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [refresh, reload] = useState(0)
  const dirty = saved && saved.snapshot !== stamp(rows)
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
        setRows(result.segments)
        select(0)
        setSaved({ revision: result.revision, snapshot: stamp(result.segments) })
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
  }, [pid, planId, refresh])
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
    setRows(next)
    go(to)
  }
  function patch(fields: Partial<LineupSegment>) {
    change(
      rows.map((s, i) => (i === index ? { ...s, ...fields } : s)),
      index,
    )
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
  async function save() {
    if (busy || !saved) return
    const segments = validatedSegments()
    if (!segments) return
    setBusy('Saving lineup…')
    setError('')
    setNotice('')
    try {
      const result = await api.lineup({ op: 'save', planId, revision: saved.revision, segments })
      if (!result.ok) return setError(result.error)
      setRows(result.segments)
      setSaved({ revision: result.revision, snapshot: stamp(result.segments) })
      setNotice(
        planId
          ? 'Saved on this PC. Choose “Load today’s plan” in Live Studio before streaming.'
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
        event.preventDefault()
        if (ask) confirm(undefined)
        else leave()
      }}
    >
      <header>
        <div>
          <span className="lu-kicker">Off air · {planId ? 'Planned stream' : 'Project default'}</span>
          <h2 id="lu-title">
            Lineup <span>{title}</span>
          </h2>
        </div>
        <button type="button" aria-label="Close lineup" disabled={!!busy} onClick={leave}>
          ×
        </button>
      </header>
      {saved && (
        <fieldset disabled={!!busy || !!ask} className="lu-work">
          <section aria-label="Agenda order" className="lu-order">
            <div className="lu-bar">
              <strong>Agenda · {rows.length}</strong>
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
            {!row ? (
              <div className="lu-empty">
                <h3>What opens the show?</h3>
                <p>Give each segment a topic, then add a shot, a link or a few lines to read.</p>
                <button type="button" className="lu-main" onClick={add}>
                  Add first segment
                </button>
              </div>
            ) : rehearsing ? (
              <>
                <div className="lu-bar">
                  <strong>
                    Rehearsal · {index + 1} of {rows.length}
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
                <div className="lu-script">
                  <strong>Private script</strong>
                  <p>{row.script?.trim() || 'No script for this segment.'}</p>
                </div>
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
              </>
            ) : (
              <>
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
                <label>
                  Topic
                  <input
                    ref={topic}
                    type="text"
                    maxLength={TOPIC_LENGTH}
                    value={row.topic}
                    onChange={(e) => patch({ topic: e.target.value })}
                    placeholder="What are we covering?"
                  />
                </label>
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
                <label>
                  Private script · Optional
                  <textarea
                    rows={6}
                    maxLength={LINEUP_SCRIPT_LIMIT}
                    value={row.script || ''}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => patch({ script: e.target.value || undefined })}
                    placeholder="Your teleprompter lines for this segment"
                  />
                </label>
                <p>
                  Scripts stay on this PC, separate from the agenda page and YouTube. Keep passwords and keys out of
                  this lineup.
                </p>
              </>
            )}
          </section>
        </fieldset>
      )}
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
                  className="lu-main"
                  disabled={!!busy || (!rows.length && !dirty)}
                  onClick={() => void save()}
                >
                  Save lineup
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
