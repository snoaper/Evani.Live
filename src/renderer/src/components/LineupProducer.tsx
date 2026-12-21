import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  cleanLineupBrief,
  cleanLineupProposal,
  type BuildLineup,
  type LineupBrief,
  type LineupProposal,
} from '../../../shared/lineupProducer'
import { startLineupConversation } from '../../../shared/lineupConversation'
import type { PlannerRequestFn } from '../../../shared/plannerIPC'
import { PLANNER_LIMIT, PLANNER_RATE } from '../../../shared/plannerDrafts'
import './lineupProducer.css'

type Props = {
  dock: RefObject<HTMLDivElement | null>
  // Local edit identity also catches changes to fields filtered from current.
  revision: unknown
  current: Omit<LineupBrief, 'notes'>
  withheld?: boolean
  disabled?: boolean
  replacing?: boolean
  request: PlannerRequestFn
  build: BuildLineup
  apply: (proposal: LineupProposal) => void
}

function Mic() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      width="17"
      height="17"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <rect x="9" y="2" width="6" height="13" rx="3" />
      <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
    </svg>
  )
}

export function LineupProducer(props: Props) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (props.disabled) setHost(null)
  }, [props.disabled])
  function close() {
    setHost(null)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <button
        ref={trigger}
        className="lp-open"
        type="button"
        aria-expanded={!!host}
        disabled={props.disabled}
        onClick={() => (host ? close() : setHost(props.dock.current))}
      >
        <Mic /> {host ? 'Close Producer' : 'Talk to Producer'}
      </button>
      {host && !props.disabled && createPortal(<Conversation {...props} close={close} />, host)}
    </>
  )
}

const shots = { camera: 'Camera only', studio: 'Studio layout', link: 'Show window' }
function count(n: number, label: string) {
  return n + ' ' + label + (n === 1 ? '' : 's')
}
function Conversation({
  current,
  revision,
  withheld,
  request,
  build,
  apply,
  replacing,
  close,
}: Props & { close: () => void }) {
  const file = useRef<HTMLInputElement>(null)
  const live = useRef<HTMLDivElement>(null)
  const call = useRef<ReturnType<typeof startLineupConversation> | undefined>(undefined)
  const [ready, setReady] = useState<boolean>()
  const [voice, setVoice] = useState<'idle' | 'connecting' | 'connected'>('idle')
  const [cost, setCost] = useState(0)
  const [notes, setNotes] = useState('')
  const transcript = useRef('')
  const [conversation, showConversation] = useState('')
  const [partial, update] = useState({ you: '', producer: '' })
  const [error, warn] = useState('')
  const [pending, setPending] = useState('')
  const [result, review] = useState<{
    proposal: LineupProposal
    revision: unknown
    from: Props['current']
    imported: boolean
  }>()
  const proposal = result?.proposal
  // Navigation is allowed throughout review. Never overwrite an edit made
  // after generation (or a local file read) started.
  const changed =
    !!result &&
    (result.revision !== revision ||
      result.from.title !== current.title ||
      result.from.description !== current.description ||
      result.from.start !== current.start ||
      result.from.timezone !== current.timezone ||
      JSON.stringify(result.from.segments) !== JSON.stringify(current.segments))
  const active = voice !== 'idle'
  const alive = useRef(false)
  const sending = useRef(false)
  useLayoutEffect(() => {
    alive.current = true
    void request({ type: 'ready' })
      .then((r) => {
        if (alive.current) setReady(!!r.ready)
      })
      .catch(() => {
        if (alive.current) setReady(false)
      })
    return () => {
      alive.current = false
      call.current?.stop()
    }
  }, [])
  useEffect(() => {
    call.current?.update(current)
  }, [current])
  useLayoutEffect(() => {
    if (live.current) live.current.scrollTop = live.current.scrollHeight
  }, [partial, conversation])
  function stop() {
    call.current?.stop()
    call.current = undefined
    setVoice('idle')
    update({ you: '', producer: '' })
  }
  function dismiss() {
    stop()
    close()
  }
  function briefForProducer() {
    return cleanLineupBrief({ ...current, notes: [transcript.current, notes.trim()].filter(Boolean).join('\n\n') })
  }
  function talk() {
    if (call.current || sending.current) return
    warn('')
    let context: LineupBrief | undefined
    try {
      if (
        current.segments.length ||
        current.title.trim() ||
        current.description.trim() ||
        notes.trim() ||
        transcript.current.trim()
      )
        context = briefForProducer()
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Check the current lineup before starting a conversation.')
      return
    }
    setVoice('connecting')
    setCost(0)
    call.current = startLineupConversation(
      request,
      {
        status(state, message) {
          if (!alive.current) return
          if (state === 'closed') {
            call.current = undefined
            setVoice('idle')
            if (message) warn(message)
          } else setVoice(state)
        },
        cost: setCost,
        transcript(speaker, text, final) {
          if (!alive.current) return
          if (final) {
            const line = (speaker === 'you' ? 'Host — ' : 'Producer — ') + text
            transcript.current = [transcript.current, line].filter(Boolean).join('\n')
            showConversation(transcript.current)
          }
          update((old) => ({ ...old, [speaker]: final ? '' : text }))
        },
      },
      context,
    )
  }
  // Both actions use the current draft. Import stays entirely local.
  async function prepare(local?: File) {
    if (sending.current) return
    sending.current = true
    stop()
    warn('')
    setPending(local ? 'Reading lineup…' : 'Writing your scripts and arranging the show…')
    try {
      let next: LineupProposal
      if (local) {
        if (local.size > 1048576) throw Error('Choose a lineup JSON file smaller than 1 MB.')
        const raw = JSON.parse(await local.text())
        next = cleanLineupProposal(raw, { title: 'Local lineup', description: '', notes: '', segments: [] })
      } else {
        const brief = briefForProducer()
        next = cleanLineupProposal(await build(brief), brief)
      }
      if (!alive.current) return
      review({ proposal: next, revision, from: current, imported: !!local })
    } catch (error) {
      if (alive.current)
        warn(
          error instanceof SyntaxError
            ? 'That file is not a valid JSON lineup.'
            : error instanceof Error
              ? error.message
              : 'Could not prepare your lineup.',
        )
    } finally {
      sending.current = false
      if (alive.current) setPending('')
    }
  }
  const subject = !!(
    notes.trim() ||
    current.title.trim() ||
    current.description.trim() ||
    current.segments.length ||
    conversation.includes('Host — ') ||
    partial.you
  )
  return (
    <section
      className="lp-panel"
      aria-label="Lineup Producer"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          dismiss()
        }
      }}
    >
      {proposal ? (
        <>
          <div className="lp-review" key="review" tabIndex={0} aria-label="Proposed lineup">
            <div className="lp-listing">
              <strong className="lp-count">Review lineup</strong>
              <p>
                {result.imported ? 'From file' : 'Producer draft'} · {count(proposal.segments.length, 'segment')} ·{' '}
                {proposal.segments.reduce((sum, row) => sum + row.minutes, 0)} min
              </p>
              <h3>{proposal.title}</h3>
              <p>{proposal.description}</p>
            </div>
            <ol>
              {proposal.segments.map((row, i) => (
                <li key={i}>
                  <div className="lp-row">
                    <strong>
                      {String(i + 1).padStart(2, '0')}　{row.topic}
                    </strong>
                    <span>
                      {shots[row.shot]} · {row.minutes} min
                    </span>
                  </div>
                  {row.link && (
                    <p className="lp-url" dir="ltr">
                      {row.link}
                    </p>
                  )}
                  <details open={i === 0}>
                    <summary>Private script</summary>
                    <p>{row.script}</p>
                  </details>
                </li>
              ))}
            </ol>
          </div>
          <div className="lp-foot">
            {changed ? (
              <p role="alert">
                The lineup changed. Go back and {result.imported ? 'open the file' : 'build'} again to review it against
                your edits.
              </p>
            ) : (
              <p>
                {replacing ? 'Replaces the current title, description and segments. ' : ''}Your date stays in place.
                Check links in rehearsal. Nothing is scheduled.
              </p>
            )}
            <button type="button" onClick={() => review(undefined)}>
              Back
            </button>
            <button
              type="button"
              className="lp-primary"
              disabled={changed}
              onClick={() => {
                if (changed) return
                apply(proposal)
                dismiss()
              }}
            >
              Use lineup
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="lp-bar" key="brief">
            <div className="lp-context">
              <strong>Producer</strong>
              {current.selected ? (
                <span title={current.segments[current.selected - 1]?.topic}>
                  {String(current.selected).padStart(2, '0')} · {current.segments[current.selected - 1]?.topic}
                </span>
              ) : (
                <span>{current.title || 'Plan a show'}</span>
              )}
              {!!current.segments.length && (
                <small>
                  {count(current.segments.length, 'segment')}
                  {current.segments.every((s) => s.minutes) &&
                    ' · ' + current.segments.reduce((n, s) => n + (s.minutes || 0), 0) + ' min'}
                  {' · ' +
                    count(current.segments.filter((s) => s.script?.trim()).length, 'script') +
                    ' · ' +
                    count(current.segments.filter((s) => s.link).length, 'link')}
                </small>
              )}
            </div>
            <div className="lp-mic">
              <button
                type="button"
                className={active ? 'lp-end' : 'lp-start'}
                disabled={!!pending || (!active && !ready)}
                onClick={active ? stop : talk}
              >
                <Mic />
                {voice === 'connecting' ? 'Cancel connection' : active ? 'End conversation' : 'Start conversation'}
              </button>
              <span role="status">
                {active
                  ? voice === 'connecting'
                    ? 'Connecting…'
                    : 'Listening · $' + cost.toFixed(2)
                  : ready === false
                    ? 'Voice unavailable. Check your API key or type instead.'
                    : '$' + PLANNER_RATE.toFixed(2) + '/min · $' + PLANNER_LIMIT + ' limit'}
              </span>
            </div>
            <div className="lp-inputs">
              {active && (
                <div ref={live} className="lp-live" role="log" aria-label="Conversation">
                  {conversation
                    .split('\n')
                    .filter(Boolean)
                    .slice(-3)
                    .map((text, index) => (
                      <p key={index}>{text}</p>
                    ))}
                  {partial.you && <p>Host — {partial.you}</p>}
                  {partial.producer && <p>Producer — {partial.producer}</p>}
                  {!conversation && !partial.you && !partial.producer && <p>The conversation will appear here.</p>}
                </div>
              )}
              {conversation && !active && (
                <label>
                  Conversation
                  <textarea
                    rows={2}
                    disabled={!!pending}
                    value={conversation}
                    onChange={(e) => {
                      transcript.current = e.target.value
                      showConversation(e.target.value)
                    }}
                  />
                </label>
              )}
              <label>
                Show brief and links
                <textarea
                  rows={2}
                  disabled={!!pending}
                  value={notes}
                  placeholder={
                    active
                      ? 'Add notes for Build lineup or your next call…'
                      : current.segments.length
                        ? 'What would you like to change?'
                        : 'Describe the show and paste any links…'
                  }
                  maxLength={40000}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
            </div>
            <div className="lp-actions">
              <input
                hidden
                ref={file}
                type="file"
                accept=".json,application/json"
                aria-label="Local lineup file"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void prepare(f)
                }}
              />
              <button type="button" disabled={!!pending || active} onClick={() => file.current?.click()}>
                Open lineup file
              </button>
              <button
                type="button"
                className="lp-primary"
                disabled={!!pending || !subject || voice === 'connecting'}
                onClick={() => void prepare()}
              >
                Build lineup
              </button>
              <button type="button" onClick={dismiss}>
                {active ? 'End & close' : 'Close'}
              </button>
            </div>
          </div>
          {!!pending && (
            <p className="lp-count" role="status">
              {pending}
            </p>
          )}
          {!!error && <p role="alert">{error}</p>}
          {withheld && (
            <p role="alert">
              Producer skips sensitive text and invalid or private links. Check these fields before replacing your
              lineup.
            </p>
          )}
          <div className="lp-help">
            <span>
              Voice shares your mic, lineup, scripts, notes and transcript with OpenAI, then follows your selection and
              short script excerpts.
            </span>
            <span>Build lineup ends the call and sends the draft, conversation and speaking guide to Codex.</span>
          </div>
        </>
      )}
    </section>
  )
}
