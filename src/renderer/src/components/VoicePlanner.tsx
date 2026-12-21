import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  latestReadback,
  plannerDrafts,
  proposedStart,
  PLANNER_LIMIT,
  PLANNER_RATE,
  PLANNER_SECONDS,
  type PlannerDraft,
} from '../../../shared/plannerDrafts'
import { startPlannerPeer, type PlannerPeer } from '../../../shared/plannerPeer'
import type { PlannerRequestFn } from '../../../shared/plannerIPC'
import { TOPIC_LENGTH, TOPIC_LIMIT } from '../../../shared/liveProducer'
import type { ThumbnailTools } from '../../../shared/producerThumbnails'
import { useProducerArtwork } from './ProducerArtwork'
import './voicePlanner.css'

type Speaker = 'you' | 'producer'
type Line = { speaker: Speaker; text: string }
type Draft = {
  title: string
  topics: string
  when: string
  saved?: boolean
  thumbnail?: string
}
type Props = {
  request: PlannerRequestFn
  save: (draft: PlannerDraft, at: number) => Promise<string | void>
  available?: boolean
  day?: string
  thumbnails?: ThumbnailTools
}
type Call = {
  id: string
  peer?: PlannerPeer
  heartbeat?: ReturnType<typeof setInterval>
}

function producerText(lines: Line[], partial = '') {
  const text = lines.filter((l) => l.speaker === 'producer').map((l) => l.text)
  if (partial) text.push(partial)
  return text.join(' ')
}

function suggestedDay(day: string | undefined, index: number) {
  const d = day ? new Date(day + 'T19:00') : new Date()
  d.setHours(19, 0, 0, 0)
  if (d.getTime() <= Date.now()) {
    d.setTime(Date.now())
    d.setDate(d.getDate() + 1)
    d.setHours(19, 0, 0, 0)
  }
  d.setDate(d.getDate() + index)
  const pad = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T19:00'
}

function Mic() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <rect x="9" y="2" width="6" height="13" rx="3" />
      <path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3M9 22h6" />
    </svg>
  )
}

export function VoicePlanner({ request, save, available = true, day, thumbnails }: Props) {
  const [open, setOpen] = useState(false)
  const [ready, setReady] = useState<boolean>()
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected'>('idle')
  const [cost, setCost] = useState(0)
  const [message, setMessage] = useState('')
  const [rows, setRows] = useState<Draft[]>([])
  const [saving, setSaving] = useState(false)
  const [lines, setLines] = useState<Line[]>([])
  const [partial, setPartial] = useState({ you: '', producer: '' })
  const [drafting, setDrafting] = useState(false)
  const summaryStarts = useRef<number[]>([])
  const summaryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const completed = useRef<Line[]>([])
  const call = useRef<Call | undefined>(undefined)
  const modal = useRef<HTMLDialogElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const active = status !== 'idle'
  const heard = lines.some((l) => l.speaker === 'you') || !!partial.you
  const assistant = producerText(lines, partial.producer)
  const proposed = plannerDrafts(assistant.slice(summaryStarts.current.at(-1) ?? 0))
  const busy = useRef(false)
  const artwork = useProducerArtwork(
    thumbnails,
    proposed,
    status === 'connected',
    (title, image) => {
      const match = rows.filter((r) => !r.saved && r.title === title)
      if (saving || match.length !== 1) throw Error('The draft changed. Make thumbnails again for the saved show.')
      patch(rows.indexOf(match[0]), { thumbnail: image })
    },
    (state) => call.current?.peer?.artwork(state),
  )
  const onVoice = useRef(artwork.voice)
  onVoice.current = artwork.voice
  const applying = useRef(false)
  applying.current = artwork.saving
  function release() {
    const current = call.current
    if (!current) return
    clearTimeout(summaryTimer.current)
    clearInterval(current.heartbeat)
    current.peer?.close()
    call.current = undefined
    void request({ type: 'stop', id: current.id }).catch(() => {})
  }
  function finish(msg = '') {
    release()
    setStatus('idle')
    setDrafting(false)
    setMessage(msg)
    const { plans, previous } = latestReadback(producerText(completed.current), summaryStarts.current)
    if (previous && !msg) setMessage('The new readback was incomplete. Review the last complete plans below.')
    if (plans.length) {
      const pictures = artwork.selected.current
      setRows((old) => {
        const kept = old
          .filter((x) => x.title || x.topics)
          .map((r) => {
            const image = pictures.get(r.title)
            return !r.saved && image && plans.some((p) => p.title === r.title && p.topics.join('\n') === r.topics)
              ? { ...r, thumbnail: image }
              : r
          })
        const fresh = plans.filter(
          (p) =>
            !kept.some(
              (x) => (!x.saved || !pictures.has(p.title)) && x.title === p.title && x.topics === p.topics.join('\n'),
            ),
        )
        return [
          ...kept,
          ...fresh.map((p, i) => ({
            title: p.title,
            thumbnail: pictures.get(p.title),
            topics: p.topics.join('\n'),
            when:
              proposedStart(p.topics) ??
              (p.topics.some((t) => /^proposed time\b/i.test(t)) ? '' : suggestedDay(day, kept.length + i)),
          })),
        ]
      })
    } else if (completed.current.length && !msg && !artwork.engaged) {
      setMessage('No full plan came through. Use the conversation below to fill in a draft.')
      addDraft()
    }
    completed.current = []
  }
  function close() {
    if (busy.current || artwork.saving) return
    artwork.cancel()
    finish()
    setOpen(false)
  }
  function addDraft() {
    setRows((old) => [...old, { title: '', topics: '', when: suggestedDay(day, old.length) }])
  }
  useEffect(() => {
    if (!open) return
    const el = modal.current!
    el.showModal()
    let alive = true
    function check() {
      if (call.current) return
      void request({ type: 'ready' })
        .then((r) => {
          if (alive) setReady(!!r.ready)
        })
        .catch(() => {
          if (alive) setReady(false)
        })
    }
    check()
    const poll = setInterval(check, 8000)
    return () => {
      alive = false
      clearInterval(poll)
      el.close()
      release()
    }
  }, [open])
  useEffect(() => {
    if (!available && call.current) finish('Voice planning stopped because the studio is busy.')
  }, [available])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [lines, partial])
  useEffect(() => {
    if (drafting && proposed.length) setDrafting(false)
  }, [proposed.length])
  async function begin() {
    if (call.current || busy.current || !available || artwork.saving) return
    artwork.begin()
    const c: Call = { id: crypto.randomUUID() }
    call.current = c
    setMessage('')
    setStatus('connecting')
    setCost(0)
    let hostError = ''
    try {
      const result = await request({ type: 'begin', id: c.id })
      if (c !== call.current) {
        if (result.active) void request({ type: 'stop', id: c.id }).catch(() => {})
        return
      }
      if (!result.active) return finish(result.error || 'Could not open voice planning.')
      setLines([])
      summaryStarts.current = []
      completed.current = []
      setPartial({ you: '', producer: '' })
      let lastCheck = Date.now()
      c.heartbeat = setInterval(async () => {
        if (c !== call.current) return
        if (Date.now() - lastCheck > 8500) return finish('Lost the connection to the studio.')
        try {
          const check = await request({ type: 'check', id: c.id })
          if (c !== call.current) return
          if (!check.active) return finish('Voice planning ended.')
          lastCheck = Date.now()
          setCost(check.cost || 0)
        } catch {
          if (c === call.current) finish('Lost the connection to the studio.')
        }
      }, 2000)
      c.peer = startPlannerPeer({
        async exchange(sdp) {
          if (c !== call.current) throw Error()
          const result = await request({ type: 'offer', id: c.id, sdp })
          if (!result.answer || c !== call.current) {
            hostError = result.error || ''
            throw Error()
          }
          return result.answer
        },
        hostLine(text, beganAt) {
          if (c === call.current && !applying.current) onVoice.current(text, beganAt)
        },
        transcript(speaker, text, final) {
          if (c !== call.current) return
          if (final) {
            completed.current = [...completed.current, { speaker, text }]
            setLines(completed.current)
          }
          setPartial((prev) => ({ ...prev, [speaker]: final ? '' : text }))
        },
        status(state, note) {
          if (c !== call.current) return
          if (state === 'error' || state === 'closed') finish(hostError || note)
          else setStatus(state)
        },
      })
    } catch {
      if (c === call.current) finish('Could not reach the studio. Try again.')
    }
  }
  function patch(index: number, changes: Partial<Draft>) {
    setRows((old) => old.map((row, i) => (i === index ? { ...row, ...changes } : row)))
  }
  async function saveOne(index: number) {
    const row = rows[index]
    if (row.saved || busy.current || active) return
    const at = new Date(row.when)
    const topics = row.topics
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
    const title = row.title.trim()
    if (!title || /[<>]/.test(title)) return setMessage('Enter a title without angle brackets.')
    if (
      !Number.isFinite(at.getTime()) ||
      at.getTime() <= Date.now() ||
      at.getHours() !== Number(row.when.slice(11, 13))
    )
      return setMessage('Choose a valid future start time.')
    if (!topics.length || topics.length > TOPIC_LIMIT || topics.some((t) => t.length > TOPIC_LENGTH))
      return setMessage('Add 1–' + TOPIC_LIMIT + ' agenda topics, each up to ' + TOPIC_LENGTH + ' characters.')
    busy.current = true
    setSaving(true)
    setMessage('')
    try {
      const warning = await save({ title, topics, thumbnail: row.thumbnail }, at.getTime())
      patch(index, { saved: true })
      setMessage(warning || 'Draft saved locally. You can schedule it from your calendar.')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Check the calendar before trying again.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  function summarize() {
    // Include a pending caption even before its line is committed.
    summaryStarts.current.push(assistant.length)
    setDrafting(true)
    call.current?.peer?.summarize()
    clearTimeout(summaryTimer.current)
    summaryTimer.current = setTimeout(() => setDrafting(false), 20000)
  }
  return (
    <>
      <button
        className="vp-open"
        type="button"
        disabled={!available}
        onClick={() => setOpen(true)}
        title="Plan with Producer"
      >
        <Mic /> Producer
      </button>
      {open &&
        createPortal(
          <dialog
            className={'ev-vp' + (artwork.wide ? ' vp-wide' : '')}
            aria-labelledby="vp-heading"
            ref={modal}
            onCancel={(e) => {
              e.preventDefault()
              close()
            }}
          >
            <div className="vp-head">
              <div className="vp-icon">
                <Mic />
              </div>
              <div>
                <h2 id="vp-heading">Plan with Producer</h2>
                <p>Audio only · GPT-Live 1.2</p>
              </div>
              <button
                type="button"
                className="vp-x"
                aria-label="Close Producer"
                disabled={saving || artwork.saving}
                onClick={close}
              >
                ×
              </button>
            </div>
            <div className="vp-body">
              {!active && !rows.length && !lines.length && (
                <div className="vp-intro">
                  <h3>What are we streaming next?</h3>
                  <p>
                    Talk through an idea, then ask for up to three shows. Review each title, time and private agenda
                    before saving.
                  </p>
                </div>
              )}
              <div className="vp-session">
                {active ? (
                  <div className="vp-status" role="status">
                    <i />
                    {status === 'connected' ? 'Talking with Producer' : 'Connecting…'}
                    <span>
                      ${cost.toFixed(2)} / ${PLANNER_LIMIT}
                    </span>
                  </div>
                ) : (
                  <p>
                    Starting shares your microphone with OpenAI. About ${PLANNER_RATE.toFixed(2)}/min, up to{' '}
                    {PLANNER_SECONDS / 60} minutes per call. Evani keeps no recording.
                  </p>
                )}
                <div className="vp-actions">
                  {active ? (
                    <>
                      <button
                        type="button"
                        className="vp-primary"
                        onClick={summarize}
                        disabled={!heard || status !== 'connected' || drafting}
                      >
                        {drafting ? 'Preparing plans…' : 'Draft my shows'}
                      </button>
                      <button type="button" onClick={() => finish()}>
                        End conversation
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="vp-primary"
                        disabled={!ready || !available || saving || artwork.saving}
                        onClick={begin}
                      >
                        <Mic /> Talk to Producer
                      </button>
                      <button type="button" disabled={saving} onClick={addDraft}>
                        Add draft
                      </button>
                    </>
                  )}
                </div>
                {!active && thumbnails && (
                  <p>Ask for three thumbnails by voice. Codex uses your ChatGPT subscription and the show title.</p>
                )}
                {!active && ready === false && (
                  <p className="vp-note">
                    To talk off air, connect an OpenAI API key and leave any guest room. You can still add a draft.
                  </p>
                )}
                {active && (
                  <p>
                    {proposed.length
                      ? proposed.length + ' ready to review. End the conversation after Producer finishes speaking.'
                      : 'Finish brainstorming, then choose Draft my shows. Wait for the readback before ending.'}
                  </p>
                )}
              </div>
              {artwork.panel}
              {message && (
                <p className="vp-message" role="status">
                  {message}
                </p>
              )}
              {(active || lines.length > 0) && (
                <details open={active} className="vp-talk">
                  <summary>Conversation</summary>
                  <div ref={scroll}>
                    {lines.map((l, i) => (
                      <p key={i}>
                        <b>{l.speaker === 'you' ? 'You' : 'Producer'}</b> {l.text}
                      </p>
                    ))}
                    {partial.you && (
                      <p>
                        <b>You</b> {partial.you}
                      </p>
                    )}
                    {partial.producer && (
                      <p>
                        <b>Producer</b> {partial.producer}
                      </p>
                    )}
                    {!lines.length && !partial.you && !partial.producer && <p>Your conversation will appear here.</p>}
                  </div>
                </details>
              )}
              {!active &&
                rows.map((row, i) => (
                  <div className="vp-draft" key={i}>
                    <div className="vp-actions">
                      <h3>{row.saved ? 'Saved · ' + row.title : 'Stream ' + (i + 1) + ' of ' + rows.length}</h3>
                      {!row.saved && (
                        <button
                          type="button"
                          className="vp-remove"
                          disabled={saving}
                          onClick={() => setRows((old) => old.filter((_, n) => n !== i))}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {row.thumbnail && <img className="vp-chosen" src={row.thumbnail} alt="Chosen draft thumbnail" />}
                    {!row.saved && (
                      <>
                        <label>
                          Stream title
                          <input
                            maxLength={100}
                            value={row.title}
                            disabled={saving}
                            onChange={(e) => patch(i, { title: e.target.value })}
                          />
                        </label>
                        <label>
                          Private agenda · one topic per line
                          <textarea
                            rows={3}
                            value={row.topics}
                            disabled={saving}
                            onChange={(e) => patch(i, { topics: e.target.value })}
                          />
                        </label>
                        <label>
                          Suggested start · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                          <input
                            type="datetime-local"
                            value={row.when}
                            disabled={saving}
                            onChange={(e) => patch(i, { when: e.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="vp-primary"
                          disabled={saving || !available || artwork.saving}
                          onClick={() => void saveOne(i)}
                        >
                          Save draft
                        </button>
                      </>
                    )}
                  </div>
                ))}
              <p>Save drafts before leaving. Publishing a thumbnail changes only the chosen YouTube event.</p>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
