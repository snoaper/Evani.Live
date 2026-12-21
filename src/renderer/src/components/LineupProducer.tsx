import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (props.disabled) setOpen(false)
  }, [props.disabled])
  return (
    <>
      <button className="lp-open" type="button" disabled={props.disabled} onClick={() => setOpen(true)}>
        <Mic /> Talk to Producer
      </button>
      {open && !props.disabled && createPortal(<Conversation {...props} close={() => setOpen(false)} />, document.body)}
    </>
  )
}

const shots = { camera: 'Camera only', studio: 'Studio layout', link: 'Show window' }
function count(n: number, label: string) {
  return n + ' ' + label + (n === 1 ? '' : 's')
}
function Conversation({ current, withheld, request, build, apply, replacing, close }: Props & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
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
  const [proposal, review] = useState<LineupProposal>()
  const [imported, setImported] = useState(false)
  const active = voice !== 'idle'
  const alive = useRef(false)
  const sending = useRef(false)
  const [initial] = useState(() => JSON.stringify(current))
  const changed = initial !== JSON.stringify(current)
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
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
      dialog.close()
    }
  }, [])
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
    if (call.current || sending.current || changed) return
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
    if (sending.current || changed) return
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
      setImported(!!local)
      review(next)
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
    <dialog
      className="lp-dialog"
      aria-label="Lineup Producer"
      ref={modal}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        dismiss()
      }}
    >
      <div className="lp-head">
        <div>
          <small>OFF AIR</small>
          <h2>{proposal ? 'Review lineup' : 'Talk to Producer'}</h2>
        </div>
        <button type="button" onClick={dismiss}>
          {active ? 'End & close' : 'Close'}
        </button>
      </div>
      {changed && <p role="alert">The outline changed. Reopen Producer to use your latest edits.</p>}
      {proposal ? (
        <>
          <div className="lp-scroll" key="review">
            <p className="lp-count">
              {imported ? 'From file' : 'Producer draft'} · {proposal.segments.length} segments ·{' '}
              {proposal.segments.reduce((sum, row) => sum + row.minutes, 0)} min
            </p>
            <h3>{proposal.title}</h3>
            <p>{proposal.description}</p>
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
            <p>
              {replacing ? 'Replaces the current title, description and segments. ' : ''}Your date stays in place. Check
              links in rehearsal. Nothing is scheduled.
            </p>
            <button type="button" onClick={() => review(undefined)}>
              Back
            </button>
            <button
              type="button"
              className="lp-primary"
              disabled={changed}
              onClick={() => {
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
          <div className="lp-scroll" key="brief">
            {current.title && <h3>{current.title}</h3>}
            {current.segments.length > 0 ? (
              <>
                <details className="lp-context">
                  <summary>
                    {count(current.segments.length, 'segment')}
                    {current.segments.every((s) => s.minutes) &&
                      ' · ' + current.segments.reduce((n, s) => n + (s.minutes || 0), 0) + ' min'}
                    {' · ' +
                      count(current.segments.filter((s) => s.script?.trim()).length, 'script') +
                      ' · ' +
                      count(current.segments.filter((s) => s.link).length, 'link')}
                  </summary>
                  <ol>
                    {current.segments.map((row, i) => (
                      <li key={i}>
                        <strong>
                          {i + 1}. {row.topic}
                        </strong>
                        {row.minutes ? ' · ' + row.minutes + ' min' : ''}
                        {current.selected === i + 1 ? ' · Selected' : ''}
                      </li>
                    ))}
                  </ol>
                </details>
                <p>Tell Producer what you want to change. You can review the new lineup before applying it.</p>
              </>
            ) : (
              <p>
                Talk through one show or type your idea. Producer will suggest a running order, timings, shots, links
                and a script for each segment.
              </p>
            )}
            {withheld && (
              <p role="alert">
                Producer skips sensitive text and invalid or private links. Check these fields before replacing your
                lineup.
              </p>
            )}
            <p className="lp-help lp-privacy">
              Starting a call shares your mic and a copy of this lineup with OpenAI, including unsaved edits, private
              scripts, shots, timing, links, notes and any conversation shown here. No screen or camera video.
            </p>
            <div className="lp-mic">
              <button
                type="button"
                disabled={!!pending || (!active && (!ready || changed))}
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
                    ? 'Voice unavailable. Check your API key in Computer settings or type below.'
                    : 'Mic audio to GPT-Live · $' + PLANNER_RATE.toFixed(2) + '/min · $' + PLANNER_LIMIT + ' limit'}
              </span>
            </div>
            {active && (
              <div className="lp-live" aria-live="polite">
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
                  disabled={!!pending}
                  rows={5}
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
                rows={5}
                disabled={!!pending}
                value={notes}
                placeholder="What are we testing? Paste the exact links you want to open and any details I must mention."
                maxLength={40000}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            {active && <p className="lp-help">Edits here go to Build lineup or your next call.</p>}
            <p className="lp-help">
              Build lineup ends the call and sends the conversation, brief, full lineup and any saved speaking guide to
              your Codex subscription. Links stay closed until you choose to open them.
            </p>
            {!!pending && (
              <p className="lp-count" role="status">
                {pending}
              </p>
            )}
            {!!error && <p role="alert">{error}</p>}
          </div>
          <div className="lp-foot">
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
            <button type="button" disabled={!!pending || active || changed} onClick={() => file.current?.click()}>
              Open lineup file
            </button>
            <button
              type="button"
              className="lp-primary"
              disabled={!!pending || !subject || changed || voice === 'connecting'}
              onClick={() => void prepare()}
            >
              Build lineup
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}
