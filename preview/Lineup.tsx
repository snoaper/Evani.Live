import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { TOPIC_LENGTH, TOPIC_LIMIT } from '../src/shared/liveProducer'
import { Teleprompter } from '../src/renderer/src/components/Teleprompter'
import { LineupProducer } from '../src/renderer/src/components/LineupProducer'
import type { LineupProposal } from '../src/shared/lineupProducer'
import { lineupSnapshot } from '../src/shared/lineupSnapshot'
import { planVoice } from './planVoice'
import { studioBuildLineup } from './speakingClient'
import {
  segmentTimes,
  checkSegments,
  lineupProblem,
  reorder,
  segmentShot,
  type Row,
  type RunSources,
  type Shot,
} from './showPlan'
import type { createShowWindow } from './showWindow'

import { useLineupSchedule, type PlannerProps } from './LineupSchedule'
type Props = PlannerProps & {
  initial: Row[]
  sources: RunSources
  showWindow: ReturnType<typeof createShowWindow>
  bind: (id: string) => void
  shareWindow: () => Promise<string | undefined>
  program: RefObject<HTMLCanvasElement | null>
  portrait?: RefObject<HTMLCanvasElement | null>
  mic: boolean
  preview: (shot: Shot | undefined) => void
  cancel: () => void
  rewrite: (text: string) => Promise<string>
}
const empty = (): Row => ({
  topic: '',
  target: 'studio',
  script: '',
  link: '',
})
const number = (i: number) => String(i + 1).padStart(2, '0')

function Monitor({ source, vertical = false }: { source: Props['program']; vertical?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')
    const paint = () => {
      if (ctx && source.current?.width) ctx.drawImage(source.current, 0, 0, canvas.width, canvas.height)
    }
    paint()
    const task = setInterval(paint, 50)
    return () => clearInterval(task)
  }, [source])
  return (
    <canvas
      aria-label={vertical ? 'Portrait preview' : 'Landscape preview'}
      ref={ref}
      width={vertical ? 540 : 960}
      height={vertical ? 960 : 540}
    />
  )
}

export function Lineup(p: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const producerDock = useRef<HTMLDivElement>(null)
  const drag = useRef(-1)
  const [rows, set] = useState<Row[]>(() => (p.initial.length ? p.initial : [empty()]))
  const [index, select] = useState(0)
  const [playing, play] = useState(false)
  const [msg, note] = useState('')
  const [report, check] = useState<string[]>([])
  const [picking, pick] = useState(false)
  const [discard, ask] = useState(false)
  const row = rows[index]
  const schedule = useLineupSchedule(p, rows)
  const revision = useMemo(
    () => ({ rows, ...schedule.listing }),
    [rows, schedule.listing.title, schedule.listing.description],
  )
  const { current, withheld } = useMemo(
    () => lineupSnapshot('mac', schedule.listing, rows, index, schedule.localStart),
    [schedule.listing.title, schedule.listing.description, schedule.localStart, rows, index],
  )
  const [backup, setBackup] = useState<{
    rows: Row[]
    index: number
    title: string
    description: string
    applied: Row[]
    listing: string
  }>()
  const canUndo = backup && backup.applied === rows && backup.listing === JSON.stringify(schedule.listing)
  function applyDraft({ title, description, segments }: LineupProposal) {
    const applied = segments.map(({ shot, ...details }) => ({ ...details, target: shot }))
    setBackup({ rows, index, ...schedule.listing, applied, listing: JSON.stringify({ title, description }) })
    schedule.replaceListing(title, description)
    set(applied)
    select(0)
    check([])
    note('')
  }
  function undoDraft() {
    if (!backup || !canUndo) return
    schedule.replaceListing(backup.title, backup.description)
    set(backup.rows)
    select(backup.index)
    setBackup(undefined)
    check([])
    note('')
  }
  const timing = segmentTimes(rows, schedule.start)
  const choices = [
    ['studio', 'Studio layout'],
    ['camera', 'Camera only'],
    ['link', 'Show window · link'],
    ...p.sources.screens.map((s) => [s.id, s.name]),
  ]
  const label = (target: string) => choices.find(([id]) => id === target)?.[1] || 'Choose a screen'
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      el.close()
      p.preview(undefined)
    }
  }, [])
  const [unavailable, missing] = useState('')
  const [scriptMode, showScript] = useState(false)
  const editingScript = !playing && (scriptMode || !!unavailable)
  useLayoutEffect(() => {
    try {
      const shot = segmentShot(row.target, p.sources)
      p.preview(shot)
      missing('')
    } catch (e) {
      p.preview(undefined)
      missing((e as Error).message)
    }
  }, [index, row.target, p.sources.camera, p.sources.screens, p.sources.stage])
  function change(patch: Partial<Row>) {
    set(rows.map((item, i) => (i === index ? { ...item, ...patch } : item)))
    check([])
    note('')
    ask(false)
  }
  function move(from: number, to: number) {
    if (playing || from < 0 || to < 0 || to >= rows.length) return
    set(reorder(rows, from, to))
    select(to)
    check([])
    note('')
  }
  function remove() {
    if (rows.length === 1) return
    set(rows.filter((_, i) => i !== index))
    select(Math.min(index, rows.length - 2))
    check([])
    note('')
  }
  function cancel() {
    if (schedule.busy) return
    if (
      !discard &&
      (schedule.changed || JSON.stringify(rows) !== JSON.stringify(p.initial.length ? p.initial : [empty()]))
    )
      return ask(true)
    p.cancel()
  }
  function test() {
    const checks: string[] = []
    const canvas = p.program.current
    if (!canvas?.width || !canvas.height || !canvas.getContext('2d')) checks.push('Check studio output.')
    else checks.push('Output · ' + canvas.width + ' × ' + canvas.height + (p.portrait?.current ? ' + portrait' : ''))
    checks.push(p.mic ? 'Mic enabled · check your meter' : 'Mic off · enable it before speaking.')
    const issues = checkSegments(rows, p.sources)
    checks.push(...issues)
    const ready = rows.length - issues.length
    checks.push(
      ready + ' of ' + rows.length + ' segments ready · ' + rows.filter((r) => r.script.trim()).length + ' scripted',
    )
    if (rows.some((r) => r.target === 'link'))
      checks.push('Open each game in rehearsal to check loading, controls and audio.')
    check(checks)
    note('')
  }
  function prepare() {
    try {
      p.showWindow.prepare(row.link)
      note('Share the Evani show window once, then return here. Check that the game is visible.')
    } catch (e) {
      note((e as Error).message)
    }
  }
  async function share() {
    if (!p.showWindow.ready()) return note('Open the show window first.')
    pick(true)
    try {
      const id = await p.shareWindow()
      if (!dialog.current?.open) return
      if (id) p.bind(id)
      note(id ? 'Verify the preview shows only your game.' : 'No new screen selected.')
      check([])
    } catch (e) {
      note(e instanceof Error ? e.message : 'Could not share the show window.')
    } finally {
      pick(false)
    }
  }
  function rehearse(i: number) {
    check([])
    if (i === rows.length) {
      play(false)
      note('Rehearsal complete. Save when you’re happy with the order.')
      return
    }
    const current = rows[i]
    try {
      const problem = lineupProblem(current)
      if (problem) throw Error(problem)
      segmentShot(current.target, p.sources)
      if (current.target === 'link') p.showWindow.show(current.link)
      select(i)
      note('')
      play(true)
    } catch (e) {
      play(false)
      select(i)
      note((e as Error).message)
    }
  }
  return createPortal(
    <dialog
      className="el-lineup"
      ref={dialog}
      aria-label="Show lineup"
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        cancel()
      }}
    >
      <header>
        <h1>Show lineup</h1>
        <span>Off air</span>
        {!discard && !playing && (
          <>
            <LineupProducer
              dock={producerDock}
              revision={revision}
              request={planVoice}
              build={(input) => studioBuildLineup(input, p.booking.channelName ? p.booking.accountRevision : undefined)}
              current={current}
              withheld={withheld}
              replacing={
                !!(
                  schedule.listing.title ||
                  schedule.listing.description ||
                  rows.some((r) => r.topic || r.script || r.link || r.minutes !== undefined || r.target !== 'studio')
                )
              }
              disabled={!schedule.canPlan || picking}
              apply={applyDraft}
            />
            {canUndo && (
              <button disabled={!schedule.canPlan || picking} onClick={undoDraft}>
                Undo draft
              </button>
            )}
          </>
        )}
        <div>
          {discard && <button onClick={() => ask(false)}>Keep editing</button>}
          <button disabled={schedule.busy} onClick={cancel}>
            {discard ? 'Discard changes' : 'Cancel'}
          </button>
          {!discard && schedule.controls}
        </div>
      </header>
      <div className="el-page">
        {schedule.fields}
        <div className="el-body" inert={schedule.busy}>
          <aside>
            <h2>
              Running order{' '}
              <span>
                {rows.length}
                {timing.total > 0 ? ' · ' + timing.total + ' min' : ''}
              </span>
            </h2>
            <ol>
              {rows.map((r, i) => (
                <li
                  key={i}
                  data-chosen={i === index}
                  draggable={!playing}
                  onDragStart={() => {
                    drag.current = i
                  }}
                  onDragEnd={() => {
                    drag.current = -1
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    move(drag.current, i)
                  }}
                >
                  <button
                    className="el-pick"
                    aria-current={index === i ? 'step' : undefined}
                    onClick={() => {
                      if (playing) return rehearse(i)
                      select(i)
                      note('')
                    }}
                  >
                    <b>{number(i)}</b>
                    <div>
                      <strong>{r.topic || 'New segment'}</strong>
                      <small>
                        {timing.labels[i] && <time>{timing.labels[i]} · </time>}
                        {label(r.target)}
                        {!!r.minutes && ' · ' + r.minutes + ' min'}
                        {r.script.trim() ? ' · Script' : ''}
                      </small>
                    </div>
                  </button>
                  {!playing && (
                    <div>
                      <button
                        disabled={!i}
                        aria-label={'Move segment ' + (i + 1) + ' up'}
                        onClick={() => move(i, i - 1)}
                      >
                        ↑
                      </button>
                      <button
                        disabled={i === rows.length - 1}
                        aria-label={'Move segment ' + (i + 1) + ' down'}
                        onClick={() => move(i, i + 1)}
                      >
                        ↓
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {!playing && (
              <button
                disabled={rows.length >= TOPIC_LIMIT}
                className="el-add"
                onClick={() => {
                  set([...rows, empty()])
                  select(rows.length)
                  note('')
                  check([])
                }}
              >
                + Add segment
              </button>
            )}
          </aside>
          <div className="el-work">
            <section>
              <div className="el-tools">
                <h2>
                  {playing ? 'Rehearsal' : 'Preview'} · {number(index)}
                </h2>
                {!playing && (
                  <div className="el-view" role="group" aria-label="Preview mode">
                    <button type="button" aria-pressed={editingScript} onClick={() => showScript(true)}>
                      Script
                    </button>
                    <button
                      type="button"
                      aria-pressed={!editingScript}
                      disabled={!!unavailable}
                      title={unavailable || 'Preview the selected shot'}
                      onClick={() => showScript(false)}
                    >
                      Picture
                    </button>
                  </div>
                )}
                <div>
                  {playing ? (
                    <>
                      <button onClick={() => play(false)}>Edit segment</button>
                      <button disabled={!index} onClick={() => rehearse(index - 1)}>
                        Back
                      </button>
                      <button className="el-main" onClick={() => rehearse(index + 1)}>
                        {index === rows.length - 1 ? 'Finish rehearsal' : 'Next'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button onClick={test}>Check show</button>
                      <button className="el-main" onClick={() => rehearse(0)}>
                        ▶ Rehearse
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="el-monitor">
                {editingScript ? (
                  <div className="el-readthrough">
                    <div>
                      <strong>
                        <svg
                          aria-hidden="true"
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinejoin="round"
                        >
                          <path d="M4 16 16.5 3.5a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4" />
                        </svg>
                        Private script
                      </strong>
                      <span>
                        {[timing.labels[index], row.minutes ? row.minutes + ' min' : '', label(row.target)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <textarea
                      key={index}
                      aria-label="Private script"
                      rows={8}
                      maxLength={12000}
                      value={row.script}
                      placeholder="What do you want to say?"
                      onFocus={() => showScript(true)}
                      onChange={(e) => change({ script: e.target.value })}
                    />
                    {rows[index + 1]?.topic && (
                      <div>
                        <strong>Up next</strong>
                        <span>{rows[index + 1].topic}</span>
                      </div>
                    )}
                  </div>
                ) : unavailable ? (
                  <p>{unavailable}</p>
                ) : (
                  <>
                    <Monitor source={p.program} />
                    {p.portrait && <Monitor source={p.portrait} vertical />}
                  </>
                )}
              </div>
              {editingScript && unavailable && <p>{unavailable}</p>}
              {playing && <h2>{row.topic}</h2>}
              {playing && !!row.script.trim() && (
                <Teleprompter
                  identity={'rehearsal:' + index}
                  initial={row.script}
                  guided={{ paused: false, autoPlay: true, title: row.topic }}
                  waiting="Voice following needs a live Producer"
                  rewrite={p.rewrite}
                  onSave={(script) => change({ script })}
                />
              )}
              {(!!msg || !!report.length) && (
                <div className="el-report" role="status">
                  {msg}
                  {report.map((text, i) => (
                    <div key={i}>{text}</div>
                  ))}
                </div>
              )}
            </section>
            {!playing && (
              <section className="el-details">
                <div className="el-tools">
                  <h2>Segment {number(index)}</h2>
                  <button disabled={rows.length === 1} onClick={remove}>
                    Remove
                  </button>
                </div>
                <div className="el-topic">
                  <label>
                    Topic
                    <input
                      maxLength={TOPIC_LENGTH}
                      value={row.topic}
                      onChange={(e) => change({ topic: e.target.value })}
                      placeholder="What are we doing?"
                    />
                  </label>
                  <label>
                    Minutes
                    <input
                      type="number"
                      min={1}
                      max={720}
                      step={1}
                      placeholder="—"
                      value={row.minutes ?? ''}
                      onChange={(e) => change({ minutes: e.target.value === '' ? undefined : e.target.valueAsNumber })}
                    />
                  </label>
                </div>
                <label>
                  Show on screen
                  <select value={row.target} onChange={(e) => change({ target: e.target.value })}>
                    {!choices.some(([id]) => id === row.target) && <option value={row.target}>Choose a screen</option>}
                    {choices.map(([id, text]) => (
                      <option key={id} value={id}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Web link
                  <input
                    type="url"
                    maxLength={2048}
                    value={row.link}
                    placeholder="https://"
                    onChange={(e) => {
                      const link = e.target.value
                      change({
                        link,
                        target: !row.link && link && row.target === 'studio' ? 'link' : row.target,
                      })
                    }}
                  />
                </label>
                {row.target === 'link' && (
                  <div className="el-link">
                    <div>
                      <button onClick={prepare}>Open show window</button>
                      <button disabled={picking} onClick={() => void share()}>
                        Share window
                      </button>
                    </div>
                    <p>
                      Use Full screen in the show window once. Share just that window. If a site blocks embedding, open
                      it separately and choose its shared screen above.
                    </p>
                  </div>
                )}
                {!editingScript && (
                  <label>
                    Private script
                    <textarea
                      rows={6}
                      maxLength={12000}
                      value={row.script}
                      onChange={(e) => change({ script: e.target.value })}
                      placeholder="What do you want to say?"
                    />
                  </label>
                )}
                <p>Scripts stay off screen. Rehearsal leaves live progress untouched.</p>
              </section>
            )}
          </div>
        </div>
      </div>
      <div ref={producerDock} className="lp-slot" />
    </dialog>,
    document.body,
  )
}
