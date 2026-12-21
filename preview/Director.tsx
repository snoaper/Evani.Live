import { useLayoutEffect, useRef, useState } from 'react'
import { DirectorPolicy, type DirectorCommand, type DirectorMode } from '../src/shared/director'
import { drawDirectorGrid } from '../src/shared/directorGrid'
import { useDirectorSources } from './DirectorSources'
import { drawVideo } from './captureHealth'

export type StudioInputs = {
  camera?: HTMLVideoElement
  screens?: { id: string; name: string; video: HTMLVideoElement }[]
}
type Feed = ReturnType<typeof useDirectorSources>['feeds'][number]
type Preview = { kind: Feed['kind']; slot: number; image: HTMLVideoElement; drawn: () => void }
type Sample = { at: number; drawn: boolean }
const empty: NonNullable<StudioInputs['screens']> = []
const available = ({ video, valid }: Feed) =>
  valid() && !video.paused && !video.ended && !!video.srcObject && drawVideo(video, () => {})

// The encoder always reads the original program canvas. Only this extra,
// silent track may contain previews. No media elements are routed to audio.
export function producerPicture(program: HTMLCanvasElement, read: () => Preview[]) {
  const board = document.createElement('canvas')
  board.width = 960
  board.height = 540
  const ctx = board.getContext('2d', { alpha: false })
  if (!ctx) throw Error()
  function paint() {
    const feeds = read()
    if (feeds.length) {
      drawDirectorGrid(ctx!, program, feeds)
    } else {
      const ratio = Math.min(board.width / program.width, board.height / program.height)
      const w = program.width * ratio,
        h = program.height * ratio
      ctx!.clearRect(0, 0, board.width, board.height)
      ctx!.drawImage(program, (board.width - w) / 2, (board.height - h) / 2, w, h)
    }
  }
  paint()
  const track = board.captureStream(2).getVideoTracks()[0]
  if (!track) throw Error()
  const timer = setInterval(paint, 500)
  return {
    track,
    stop() {
      clearInterval(timer)
      track.stop()
    },
  }
}

export function useDirector(
  p: StudioInputs & {
    active: boolean
    safe: boolean
    frames: boolean
    identity: string
    hold: boolean
    onAir: boolean
    hideAgenda: () => void
    showing: boolean
  },
) {
  const [mode, setMode] = useState<DirectorMode>('off')
  const [selected, select] = useState<{ feed: Feed; auto: boolean }>()
  const [notice, note] = useState('')
  const [policy] = useState(() => new DirectorPolicy())
  const [seen] = useState(() => new Map<Feed, Sample>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sources = useDirectorSources({
    enabled: mode !== 'off' && p.safe,
    camera: p.camera,
    screens: p.screens || empty,
  })
  const allowed = p.active && p.safe && mode !== 'off' && (mode === 'voice' || p.frames)
  function fresh(feed: Feed) {
    const age = Date.now() - (seen.get(feed)?.at ?? -Infinity)
    return age >= 0 && age < 1800
  }
  const shot =
    allowed &&
    selected &&
    sources.feeds.includes(selected.feed) &&
    available(selected.feed) &&
    (!selected.auto || mode !== 'auto' || fresh(selected.feed))
      ? selected.feed
      : undefined
  function restore(text = '') {
    clearTimeout(timer.current)
    select(undefined)
    note(text)
  }
  function change(next: DirectorMode) {
    restore()
    seen.clear()
    setMode(next)
  }
  function manual() {
    p.hideAgenda()
    policy.manual()
    restore()
    if (mode === 'auto') setMode('voice')
  }
  useLayoutEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    [],
  )
  useLayoutEffect(() => {
    change('off')
  }, [p.identity])
  const wasLive = useRef(false)
  useLayoutEffect(() => {
    if (!p.safe || (wasLive.current && !p.onAir) || (p.onAir && p.hold) || (mode === 'auto' && !p.frames)) change('off')
    wasLive.current = p.onAir
  }, [p.onAir, p.safe, p.hold, p.frames, mode])
  useLayoutEffect(() => {
    if (selected && !shot) {
      // Editing a camera's backdrop hides its previous pixels. Leave the
      // camera approved for a fresh voice cut once the new effect is ready.
      if (allowed && sources.changingBackground(selected.feed)) change('voice')
      else change('off')
    }
    if (!allowed || !p.frames) seen.clear()
    for (const feed of seen.keys()) if (!sources.feeds.includes(feed)) seen.delete(feed)
  }, [selected, shot, sources.feeds, seen, allowed, p.frames])
  function pictures(): Preview[] {
    if (!allowed || !p.frames) return []
    // Only a tile successfully painted in this pass can authorize a new cut.
    // Live screens can be static. Cameras need advancing frames as well.
    for (const sample of seen.values()) sample.drawn = false
    return sources.feeds.filter(available).map((feed) => ({
      kind: feed.kind,
      slot: feed.slot,
      image: feed.video,
      drawn() {
        const at = feed.kind === 'screen' ? Date.now() : (feed.cameraAt?.() ?? -Infinity)
        seen.set(feed, { at, drawn: true })
      },
    }))
  }
  function direct(cmd: DirectorCommand) {
    if (!allowed || (p.showing && cmd.origin === 'auto')) return
    const cut = policy.accept(cmd, mode, (kind, slot) =>
      sources.feeds.some(
        (f) =>
          f.kind === kind &&
          f.slot === slot &&
          available(f) &&
          (cmd.origin === 'voice' || (seen.get(f)?.drawn && fresh(f))),
      ),
    )
    if (!cut) {
      if (cmd.origin === 'voice') note('Check the approved sources in Agenda.')
      return
    }
    clearTimeout(timer.current)
    if (cut.kind === 'hold') {
      setMode('voice')
      note('Shot held · automatic cuts off')
      return
    }
    p.hideAgenda()
    if (cut.kind === 'back') return restore()
    if (!('slot' in cut)) return
    const feed = sources.feeds.find((f) => f.kind === cut.kind && f.slot === cut.slot)
    if (!feed) return
    select({ feed, auto: cmd.origin === 'auto' })
    note(cut.temporary ? 'Returning in 5s' : '')
    if (cut.temporary) timer.current = setTimeout(() => restore(), 5000)
  }
  const name = shot && (shot.kind === 'camera' ? 'Camera ' : 'Screen ') + shot.slot
  const panel = (
    <section className="ep-sources ep-director" aria-label="Director settings">
      <b>Director</b>
      <div className="ep-actions">
        {(['off', 'voice', 'auto'] as const).map((m) => (
          <button key={m} aria-pressed={mode === m} disabled={m === 'auto' && !p.frames} onClick={() => change(m)}>
            {m === 'off' ? 'Off' : m === 'voice' ? 'Voice only' : 'Auto + voice'}
          </button>
        ))}
      </div>
      <p>
        {!p.frames
          ? 'Include video to enable automatic cuts. Voice uses only your mic.'
          : 'Producer sees the program and approved previews together. Only your mic is heard.'}
      </p>
      {mode !== 'off' && (
        <>
          {sources.panel}
          <p>
            Say “Just me”, “Camera two”, “Screen one” or “Back to screen”. “Zoom in on me for a second” returns after 5
            seconds.
          </p>
          {mode === 'auto' && <p>Automatic cuts can put any checked source on air. Say “Hold shot” to stop them.</p>}
        </>
      )}
    </section>
  )
  const status = mode !== 'off' && (
    <>
      <span>
        {mode === 'auto' ? 'Auto + voice' : 'Voice only'}
        {name && ' · ' + name}
        {notice && ' · ' + notice}
      </span>
      {shot && <button onClick={manual}>Back</button>}
      <button onClick={() => change('off')}>Director off</button>
    </>
  )
  return {
    mode: allowed ? mode : ('off' as const),
    panel,
    status,
    manual,
    direct,
    pictures,
    shot,
    name,
    off: () => change('off'),
  }
}
