import { useEffect, useRef, useState, type PointerEvent, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { Teleprompter } from './Teleprompter'
import { DemoHost, DemoMic } from './DemoArt'
import './dynamicWorkspace.css'

type Shot = 'Desktop' | 'Just me' | 'Break'
type Mic = 'A' | 'B'
type Desk = {
  title: string
  active: Mic
  reveal: boolean
  pos: { x: number; y: number }
}
const intro =
  'Could you hear the difference between a budget microphone and a studio microphone? Today we’re putting two of them to the test. I’ve matched their levels, turned off noise reduction and hidden the prices. Listen for the background noise, then tell me which one you’d keep.'
const examples = [
  ['Check', 'Chris, mention you matched the volume. A louder mic can sound better just because it’s louder.'],
  ['Chat', 'Chat wants to hear the room noise. Leave five seconds of silence on each mic.'],
  ['Try this', 'Ask for a vote before you reveal the prices. Then see who sticks with the $39 mic.'],
]
function Desktop({
  desk,
  change,
  wallpaper,
}: {
  desk: Desk
  change?: (value: Partial<Desk>) => void
  wallpaper?: string
}) {
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  function down(e: PointerEvent<HTMLElement>) {
    if (!change) return
    const wrapper = e.currentTarget.parentElement!.parentElement!.getBoundingClientRect()
    drag.current = {
      x: e.clientX - desk.pos.x * wrapper.width,
      y: e.clientY - desk.pos.y * wrapper.height,
      w: wrapper.width,
      h: wrapper.height,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent<HTMLElement>) {
    const d = drag.current
    if (!d || !change) return
    change({
      pos: {
        x: Math.min(0.228, Math.max(0.012, (e.clientX - d.x) / d.w)),
        y: Math.min(0.205, Math.max(0.02, (e.clientY - d.y) / d.h)),
      },
    })
  }
  return (
    <div
      className="dw-screen"
      style={wallpaper ? { backgroundImage: 'url(' + wallpaper + ')' } : undefined}
      inert={!change}
    >
      <section className="dw-app" style={{ left: desk.pos.x * 100 + '%', top: desk.pos.y * 100 + '%' }}>
        <header onPointerDown={down} onPointerMove={move} onLostPointerCapture={() => (drag.current = null)}>
          <b>
            <i />
            <i />
            <i />
          </b>
          <span>Sound check</span>
          <span>⠿</span>
        </header>
        <input
          aria-label="Demo desktop title"
          spellCheck={false}
          value={desk.title}
          maxLength={42}
          readOnly={!change}
          onChange={(e) => change?.({ title: e.target.value })}
        />
        <div className="dw-pair">
          {(['A', 'B'] as const).map((m) => (
            <button
              key={m}
              aria-label={'Select microphone ' + m}
              aria-pressed={desk.active === m}
              onClick={() => change?.({ active: m })}
            >
              <DemoMic variant={m} />
              <span>
                Mic {m} {desk.reveal && <em>{m === 'A' ? '$39' : '$249'}</em>}
              </span>
            </button>
          ))}
        </div>
        <div className="dw-foot">
          <span>Selected · Mic {desk.active}</span>
          <button onClick={() => change?.({ reveal: !desk.reveal })}>
            {desk.reveal ? 'Hide prices' : 'Reveal prices'}
          </button>
        </div>
      </section>
    </div>
  )
}

// A local rehearsal, deliberately independent of the capture graph, device
// permissions, API credentials, live commands and window automation.
export function DynamicWorkspace({ close, wallpaper }: { close?: () => void; wallpaper?: string }) {
  const [desk, setDesk] = useState<Desk>({
    title: 'The blind mic test',
    active: 'A',
    reveal: false,
    pos: { x: 0.12, y: 0.107 },
  })
  const [shot, cut] = useState<Shot>('Desktop')
  const [monitor, show] = useState(true)
  const [script, showScript] = useState(true)
  const [draft, setDraft] = useState(intro)
  const [hints, showHints] = useState(true)
  const ref = useRef<HTMLDialogElement>(null)
  const workspace = useRef<HTMLDivElement>(null)
  const [locked, setLocked] = useState(false)
  const [again, setAgain] = useState(false)
  const lastEscape = useRef<number | null>(null)
  const unlockTime = useRef(-Infinity)
  const interval = 700
  function inside(target: EventTarget | null) {
    return target instanceof Node && workspace.current?.contains(target)
  }
  function guard(event: SyntheticEvent) {
    if (!locked || inside(event.target)) return
    event.preventDefault()
    event.stopPropagation()
  }
  function enter() {
    if (!locked) setLocked(true)
  }
  useEffect(() => {
    if (!locked) return
    const area = workspace.current!
    if (!inside(document.activeElement)) area.focus({ preventScroll: true })
    let timer: ReturnType<typeof setTimeout>
    const clear = () => {
      clearTimeout(timer)
      lastEscape.current = null
      setAgain(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return
        const now = performance.now()
        if (lastEscape.current !== null && now - lastEscape.current <= interval) {
          clear()
          unlockTime.current = now
          setLocked(false)
          return
        }
        lastEscape.current = now
        setAgain(true)
        clearTimeout(timer)
        timer = setTimeout(clear, interval)
        return
      }
      if (lastEscape.current !== null) clear()
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
      const controls = Array.from(area.querySelectorAll<HTMLElement>('input:enabled,button:enabled'))
      const index = controls.findIndex((el) => el === document.activeElement)
      if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
        event.preventDefault()
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus()
      }
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', clear)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', clear)
    }
  }, [locked])
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const updated = (patch: Partial<Desk>) => setDesk((old) => ({ ...old, ...patch }))
  function program() {
    if (shot === 'Just me') return <DemoHost />
    if (shot === 'Break') return <div className="dw-break">Be right back</div>
    return <Desktop desk={desk} wallpaper={wallpaper} />
  }
  return createPortal(
    <dialog
      className="dw"
      data-locked={locked}
      onPointerDownCapture={guard}
      onMouseDownCapture={guard}
      onClickCapture={guard}
      onContextMenuCapture={guard}
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape' && e.repeat) e.preventDefault()
      }}
      ref={ref}
      aria-label="Dynamic workspace demo"
      onCancel={(e) => {
        e.preventDefault()
        if (!locked && performance.now() - unlockTime.current > interval) close?.()
      }}
    >
      <main>
        <header className="dw-bar">
          <b>
            <svg
              viewBox="0 0 36 30"
              width="32"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3 13v5m7-11v16m8-20v24m8-18v12m7-9v5" />
            </svg>
            Evani Live
          </b>
          <span>Dynamic demo</span>
          <small role="status" className="dw-focus">
            {locked
              ? again
                ? 'Press Esc again to unlock'
                : 'Workspace locked · Double-tap Esc to unlock'
              : 'Offline · Simulated desktop'}
          </small>
          <div inert={locked}>
            <button aria-pressed={hints} onClick={() => showHints(!hints)}>
              Cues
            </button>
            <button aria-pressed={script} onClick={() => showScript(!script)}>
              Teleprompter
            </button>
            <button
              aria-pressed={monitor}
              onClick={() => show(!monitor)}
              title="Hide the viewer preview when monitoring on another PC"
            >
              Viewer preview
            </button>
            {close && <button onClick={close}>Exit demo</button>}
          </div>
        </header>
        {hints && (
          <ul className="dw-cues">
            {examples.map(([kind, text]) => (
              <li key={kind}>
                <b>{kind}</b>
                {text}
              </li>
            ))}
          </ul>
        )}
        {script && (
          <div inert={locked} style={{ display: 'contents' }}>
            <Teleprompter identity="demo" initial={draft} onSave={setDraft} onClose={() => showScript(false)} />
          </div>
        )}
        <div className="dw-body">
          <section className="dw-desktop" aria-label="Interactive example desktop">
            <div className="dw-wrap">
              <header>
                <b>Your workspace</b>
                <span>16:9 · 1920 × 1080 source</span>
              </header>
              <div
                ref={workspace}
                className="dw-capture"
                tabIndex={-1}
                onPointerDownCapture={(e) => {
                  if (e.button === 0 && e.isPrimary) enter()
                }}
                onClickCapture={enter}
              >
                <Desktop desk={desk} change={updated} wallpaper={wallpaper} />
              </div>
              <p>
                {locked
                  ? 'Edit the title, drag the window or reveal the prices.'
                  : 'Click inside to lock the workspace. Double-tap Esc to unlock.'}
              </p>
            </div>
          </section>
          {monitor && (
            <aside aria-label="Viewer preview">
              <header>
                <b>What viewers see</b>
                <span>{shot}</span>
              </header>
              <div className="dw-viewer" aria-hidden="true">
                {program()}
              </div>
              <p>1920 × 1080 · 30 fps</p>
              <div className="dw-tall">
                <div className="dw-phone" aria-hidden="true">
                  {program()}
                </div>
                <div>
                  <b>Phone</b>
                  <p>
                    1080 × 1920
                    <br />
                    {shot === 'Desktop' ? 'Fit to width' : 'Full frame'}
                  </p>
                </div>
              </div>
            </aside>
          )}
        </div>
        <footer className="dw-controls" inert={locked}>
          <strong>Show viewers</strong>
          {(['Desktop', 'Just me', 'Break'] as const).map((s) => (
            <button key={s} onClick={() => cut(s)} aria-pressed={shot === s}>
              {s}
            </button>
          ))}
          <small>{shot === 'Desktop' ? 'Viewers see your edits' : 'Keep working privately'}</small>
        </footer>
      </main>
    </dialog>,
    document.body,
  )
}
