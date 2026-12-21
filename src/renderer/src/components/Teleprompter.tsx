import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import './teleprompter.css'
import { createVoiceFollower } from '../../../shared/teleprompterVoice'
import { unsafeScript, type ScriptRequest } from '../../../shared/speakingProfile'

export type ReaderInput = (text: string, boundary: boolean) => void
type Props = {
  identity: string
  initial?: string
  onSave?: (value: string) => void
  onClose?: () => void
  host?: { current: ReaderInput | null }
  listening?: boolean
  waiting?: string
  account?: string
  rewrite?: ScriptRequest
  guided?: { paused: boolean; autoPlay: boolean; title: string }
}
const storage = 'evani-teleprompter-v1:'
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

function read(key: string) {
  try {
    return localStorage.getItem(storage + key)
  } catch {
    return null
  }
}

function Icon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  )
}

// Keep the script and playback position private to the selected show.
// The reader is DOM text only, separate from the program canvas and audio.
export function Teleprompter(props: Props) {
  return <Reader key={(props.guided ? 'guided:' : 'manual:') + props.identity} {...props} />
}

function Reader({
  identity,
  initial = '',
  onSave,
  onClose,
  host,
  listening,
  waiting,
  account,
  rewrite,
  guided,
}: Props) {
  const local = !!identity && identity !== 'demo'
  const localScript = local && !guided
  const scriptKey = 'script:' + identity
  function setting(key: string, fallback: number, min: number, max: number) {
    const n = local ? Number(read(key)) : NaN
    return n >= min && n <= max ? n : fallback
  }
  const [script, setScript] = useState(() => (localScript ? read(scriptKey) : null) ?? initial)
  const [position, setPosition] = useState(() => setting('marker', 50, 2, 98))
  const [speed, setSpeed] = useState(() => setting('speed', 150, 60, 240))
  const [voice, setVoice] = useState(() => local && read('pace') === 'voice')
  const demo = identity === 'demo'
  const sampleSpeech = useRef<ReaderInput | null>(null)
  const follower = useRef<ReturnType<typeof createVoiceFollower> | null>(null)
  // The host's Play/Pause choice survives a temporary hold on this segment.
  // Only a fresh identity can request autoplay, never a parent re-render.
  const [playing, setPlaying] = useState(() => !!guided?.autoPlay && !!script.trim())
  const suspended = !!guided?.paused
  const running = playing && !suspended
  const [notice, setNotice] = useState('')
  const track = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const resumeEditor = useRef(false)
  const generation = useRef(0)
  const [rewriting, setRewriting] = useState(false)
  const [proposal, setProposal] = useState('')
  const [issue, setIssue] = useState('')
  function clearRewrite() {
    generation.current++
    setRewriting(false)
    setIssue('')
    setProposal('')
  }
  useLayoutEffect(() => {
    clearRewrite()
    return () => {
      generation.current++
    }
  }, [account])
  // A modal above a hidden reader would still trap focus. Keep its draft in
  // the mounted textarea and give it back when this same segment resumes.
  useLayoutEffect(() => {
    if (suspended && dialog.current?.open) {
      resumeEditor.current = true
      clearRewrite()
      dialog.current.close()
    } else if (!suspended && resumeEditor.current) {
      resumeEditor.current = false
      dialog.current?.showModal()
    }
  }, [suspended])
  async function personalize() {
    if (!rewrite || !editor.current || rewriting) return
    clearRewrite()
    const original = editor.current.value
    if (!original.trim()) return setIssue('Type or paste your script first.')
    if (original.length > 12000) return setIssue('Keep this draft under 12,000 characters for a rewrite.')
    if (unsafeScript(original)) return setIssue('Remove credentials and hidden control characters first.')
    const turn = generation.current
    setRewriting(true)
    try {
      const result = await rewrite(original)
      if (turn === generation.current && editor.current?.value === original) setProposal(result)
    } catch (e) {
      if (turn === generation.current) setIssue(e instanceof Error ? e.message : 'Could not rewrite this script.')
    } finally {
      if (turn === generation.current) setRewriting(false)
    }
  }
  const centers = useRef<number[]>([])
  const active = useRef<Element | null>(null)
  const elapsed = useRef(0) // measured in words so a speed change never skips text
  const words = useMemo(
    () =>
      (script.match(/\S+/gu) ?? []).map((word, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{word}</span>
        </Fragment>
      )),
    [script],
  )

  function save(key: string, value: string) {
    if (!local) return
    try {
      localStorage.setItem(storage + key, value)
    } catch {
      setNotice('Storage unavailable. Changes last until you close the teleprompter.')
    }
  }

  // The text origin and the marker share one full-width axis. Use each
  // rendered word's fractional center, including spaces and font kerning.
  function paint() {
    const row = line.current
    const points = centers.current
    if (!row || !points.length) return
    const at = clamp(elapsed.current - 0.5, 0, points.length - 1)
    const i = Math.floor(at)
    // Dwell on each word at the exact lens position, then ease to the next.
    const f = clamp((at - i - 0.25) * 2, 0, 1)
    const center = points[i] + ((points[i + 1] ?? points[i]) - points[i]) * f * f * (3 - 2 * f)
    row.style.transform = 'translate3d(' + -center + 'px,0,0)'
    const current = row.children[Math.round(at)]
    if (current !== active.current) {
      active.current?.removeAttribute('aria-current')
      current.setAttribute('aria-current', 'true')
      active.current = current
    }
  }

  useLayoutEffect(() => {
    elapsed.current = 0
  }, [words])

  useLayoutEffect(() => {
    if (suspended) return
    const row = line.current
    if (!row) return
    function measure() {
      if (!row) return
      const origin = row.getBoundingClientRect().left
      centers.current = Array.from(row.children, (word) => {
        const rect = word.getBoundingClientRect()
        return rect.left - origin + rect.width / 2
      })
      paint()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [words, suspended])

  useLayoutEffect(() => {
    if (!running || voice) return
    let frame: number, previous: number | undefined
    function step(time: number) {
      // A backgrounded tab must not skip the script on return.
      if (previous !== undefined) elapsed.current += (clamp(time - previous, 0, 100) * speed) / 60000
      previous = time
      paint()
      if (elapsed.current >= words.length) setPlaying(false)
      else frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [running, voice, speed, words])

  // Subscribe only during Play. No microphone, network or transcript history
  // belongs to the reader. A paused or reconnected peer starts a new phrase.
  useLayoutEffect(() => {
    if (!running || !voice || (!demo && (!host || !listening))) return
    const target = demo ? sampleSpeech : host!
    const receive: ReaderInput = (text, boundary) => {
      if (target.current !== receive) return
      const start = Math.floor(elapsed.current)
      const match = (follower.current ??= createVoiceFollower(script, start))
      const next = match.push(text, boundary)
      if (next <= start) return
      elapsed.current = Math.min(next + 0.5, words.length)
      paint()
      if (next === words.length) setPlaying(false)
    }
    target.current = receive
    return () => {
      if (target.current === receive) target.current = null
      follower.current = null
    }
  }, [running, voice, demo, listening, host, script, words])

  function pause() {
    setPlaying(false)
    if (elapsed.current > 0 && elapsed.current < words.length) {
      elapsed.current = Math.floor(elapsed.current) + 0.5
      paint()
    }
  }
  function restart() {
    follower.current = null
    elapsed.current = 0
    paint()
  }
  function play() {
    if (playing) return pause()
    if (elapsed.current >= words.length) restart()
    setPlaying(true)
  }

  function align(percent: number) {
    const next = clamp(percent, 2, 98)
    setPosition(next)
    save('marker', String(next))
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width) align(((e.clientX - rect.left) / rect.width) * 100)
  }
  function adjust(e: KeyboardEvent<HTMLDivElement>) {
    const step = ((e.shiftKey ? 10 : 1) * 100) / (track.current?.clientWidth || 1)
    const keys: Record<string, number> = {
      ArrowLeft: position - step,
      ArrowRight: position + step,
      ArrowUp: position + step,
      ArrowDown: position - step,
      Home: 2,
      End: 98,
    }
    if (!Object.hasOwn(keys, e.key)) return
    e.preventDefault()
    e.stopPropagation()
    align(keys[e.key])
  }

  return (
    <section
      className="ev-prompter"
      aria-label="Private teleprompter"
      data-follow={voice && running}
      hidden={suspended}
    >
      <div
        className="tp-track"
        ref={track}
        role="slider"
        aria-label="Camera alignment"
        aria-orientation="horizontal"
        aria-valuemin={2}
        aria-valuemax={98}
        aria-valuenow={Number(position.toFixed(2))}
        aria-valuetext={position.toFixed(1) + '% from the left'}
        tabIndex={0}
        onKeyDown={adjust}
        title="Drag the marker under your camera. Use the arrow keys to fine-tune it."
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag(e)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e)
        }}
      >
        <div className="tp-marker" style={{ left: position + '%' }} />
      </div>
      <div className="tp-window">
        {words.length ? (
          <div className="tp-line" ref={line} style={{ left: position + '%' }}>
            {words}
          </div>
        ) : (
          <div className="tp-empty">Choose Edit script to add your text.</div>
        )}
      </div>
      <div className="tp-bar">
        <strong className={guided ? 'tp-segment' : undefined} title={guided?.title}>
          {guided?.title.trim() || 'Teleprompter'}
        </strong>
        <button type="button" className="tp-play" disabled={!words.length} onClick={play}>
          <Icon path={playing ? 'M8 5v14M16 5v14' : 'M7 4v16l12-8Z'} />
          {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" aria-label="Restart" title="Restart" disabled={!words.length} onClick={restart}>
          <Icon path="M4 10a8 8 0 1 1 1.5 7M4 4v6h6" /> <span className="tp-restart">Restart</span>
        </button>
        <select
          aria-label="Teleprompter pace"
          className="tp-pace"
          value={voice ? 'voice' : 'wpm'}
          onChange={(event) => {
            pause()
            const pace = event.target.value
            setVoice(pace === 'voice')
            save('pace', pace)
          }}
        >
          <option value="wpm">Words per minute</option>
          <option value="voice">Follow my voice</option>
        </select>
        {voice ? (
          <div className="tp-listening">
            {demo ? (
              <>
                <span>Demo · Mic off</span>
                <button
                  type="button"
                  disabled={!playing}
                  onClick={() => {
                    const at = Math.floor(elapsed.current)
                    const phrase = script
                      .match(/\S+/gu)
                      ?.slice(at, at + 3)
                      .join(' ')
                    if (phrase) sampleSpeech.current?.(phrase, true)
                  }}
                >
                  Simulate phrase
                </button>
              </>
            ) : (
              <span role="status">
                {!listening ? waiting || 'Waiting for Producer' : playing ? 'Following your voice' : 'Ready to follow'}
              </span>
            )}
          </div>
        ) : (
          <label className="tp-speed">
            <input
              type="range"
              min="60"
              max="240"
              step="5"
              aria-label="Reading speed"
              value={speed}
              aria-valuetext={speed + ' words per minute'}
              onChange={(e) => {
                setSpeed(e.target.valueAsNumber)
                save('speed', e.target.value)
              }}
            />
            {speed} WPM
          </label>
        )}
        <div className="tp-help">Drag the marker under your camera</div>
        <button type="button" title="Center the reading marker" aria-label="Center" onClick={() => align(50)}>
          <Icon path="M12 3v18M4 7h4M16 7h4M2 12h6M16 12h6M4 17h4M16 17h4" /> <span className="tp-center">Center</span>
        </button>
        <button
          type="button"
          onClick={() => {
            pause()
            clearRewrite()
            editor.current!.value = script
            dialog.current!.showModal()
          }}
        >
          <Icon path="M4 20l5-1 12-12-4-4L5 15Z M14 6l4 4" />
          Edit script
        </button>
        {onClose && (
          <button type="button" aria-label="Close teleprompter" title="Close teleprompter" onClick={onClose}>
            <Icon path="M6 6l12 12M6 18 18 6" />
          </button>
        )}
      </div>
      {notice && <div role="status">{notice}</div>}
      <dialog className="tp-editor" aria-label="Edit teleprompter script" ref={dialog} onClose={clearRewrite}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const value = editor.current!.value
            if (guided && (value.length > 12000 || unsafeScript(value))) {
              setIssue('Use up to 12,000 characters and remove credentials and hidden controls.')
              return
            }
            setScript(value)
            onSave?.(value)
            if (localScript) save(scriptKey, value)
            restart()
            dialog.current!.close()
          }}
        >
          <label>
            Teleprompter script
            <textarea
              autoFocus
              maxLength={guided ? 12000 : undefined}
              ref={editor}
              onInput={clearRewrite}
              rows={proposal ? 4 : 7}
              placeholder="Type or paste what you want to say."
            />
          </label>
          <p>
            {guided
              ? 'Changes apply to this segment only.'
              : local
                ? 'Saved on this device for this show only.'
                : 'Changes stay in this preview.'}{' '}
            Line breaks appear as spaces.
          </p>
          {rewrite && (
            <section className="tp-rewrite" aria-label="Speak like me">
              {!proposal && (
                <>
                  <button type="button" onClick={() => void personalize()} disabled={rewriting}>
                    {rewriting ? 'Rewriting…' : 'Speak like me'}
                  </button>
                  <p>
                    Uses your Codex subscription. Sends this draft and your saved style guide. Replay transcripts stay
                    on this computer.
                  </p>
                </>
              )}
              {!!proposal && (
                <>
                  <strong>Suggested wording</strong>
                  <p className="tp-proposal">{proposal}</p>
                  <p>Check product names, details and claims before saving.</p>
                  <button
                    type="button"
                    className="tp-play"
                    onClick={() => {
                      editor.current!.value = proposal
                      clearRewrite()
                      editor.current!.focus()
                    }}
                  >
                    Use this draft
                  </button>{' '}
                  <button type="button" onClick={clearRewrite}>
                    Keep original
                  </button>
                </>
              )}
            </section>
          )}
          {!!issue && <p role="status">{issue}</p>}
          <div>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="submit" className="tp-play">
              Save script
            </button>
          </div>
        </form>
      </dialog>
    </section>
  )
}
