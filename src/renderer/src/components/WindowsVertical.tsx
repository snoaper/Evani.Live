import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { VerticalPreview } from '../../../../preview/VerticalPreview'
import { cleanPortrait, defaultPortrait, paintScreen, type PortraitLayout } from '../../../../preview/portrait'
import { cameraGeometry, defaultCrop } from '../../../shared/cameraFrame'
import { cleanOrder, containRect, layoutPixels, screenBounds, type Rect } from '../../../shared/liveLayout'
import { PRIVACY_NAME, type LiveConfirm, type LiveVerticalChoice, type LiveVerticalEvents, type LiveVerticalOptions, type LiveView } from '../../../shared/liveStream'
import { youtubeEventId } from '../../../shared/youtubeEventId'
import { api } from '../util'
import { isCameraPair, pairNames } from './CameraPair'
import './windowsVertical.css'

type Mode = LiveVerticalChoice['mode']
const format = { off: 'Widescreen only', custom: 'Wide + custom 9:16', fit: 'Wide + YouTube Fit', center: 'Wide + YouTube Crop' }
const wide = 16 / 9

// Camera only can be an overlay filling the frame while a desktop remains attached.
const covered = (view: LiveView) => {
  const c = view.scene?.layout.camera
  return isCameraPair(view.scene) || (!!view.sourceId && !!c?.on && c.box.w === 1 && c.box.h === 1)
}

export function studioTime(at: number | null | undefined) {
  if (at === null) return 'Stream now'
  return at && Number.isFinite(at)
    ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : 'Scheduled stream'
}

export function VerticalStatus({ output, open }: { output: NonNullable<LiveView['vertical']>; open?: () => void }) {
  const status = output.mode !== 'custom'
    ? 'One feed. Check the 9:16 layout in Studio.'
    : output.receiving
      ? 'YouTube receiving 9:16. Verify the layout in Studio.'
      : '9:16 delivery unverified. Check Studio.'
  return (
    <p className={output.issue ? 'live-cam-stale' : 'ls-vertical-status'} role={output.issue ? 'alert' : 'status'} data-test="live-vertical-status">
      <span>{format[output.mode]} · {output.issue || status}</span>
      {open && <button className="small" type="button" onClick={open}>YouTube Studio ↗</button>}
    </p>
  )
}

// Read only this project's existing stage. No additional device, capture or decoder.
// The guide uses the same scene boxes, but represents banners and missing pictures with labels.
export function drawSceneGuide(ctx: CanvasRenderingContext2D, panel: Element, view: LiveView, custom: boolean) {
  const sc = view.scene
  if (!sc) return
  // The custom encoder stacks independent center crops. YouTube Fit and
  // Crop still use the side-by-side wide program. Never sample a desktop.
  if (isCameraPair(sc)) {
    const { width, height } = ctx.canvas
    const stacked = height > width
    const w = stacked ? width : width / 2
    const h = stacked ? height / 2 : height
    ctx.save()
    ctx.fillStyle = '#101821'
    ctx.fillRect(0, 0, width, height)
    pairNames(sc).forEach((name, i) => {
      const x = stacked ? 0 : i * w
      const y = stacked ? i * h : 0
      const slot = i ? 'live-stage-second-video' : 'live-stage-camera-video'
      const camera = panel.querySelector<HTMLCanvasElement>(`.live-stage-camera:not(.waiting) canvas[data-test="${slot}"]`)
      if (!camera?.width || !camera.height) {
        ctx.fillStyle = i ? '#2c3748' : '#203d42'
        ctx.fillRect(x, y, w, h)
        ctx.fillStyle = '#fff'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.font = '16px system-ui'
        ctx.fillText(name, x + w / 2, y + h / 2, w - 12)
        return
      }
      // The encoder stacks crops taken from each half of the 16:9 relay.
      // Off-air the canvases still contain the entire webcam frame.
      const tileAspect = sc.canvas.width / (2 * sc.canvas.height)
      const tileWidth = Math.min(camera.width, camera.height * tileAspect)
      const scale = Math.max(w / tileWidth, h / (tileWidth / tileAspect))
      const sw = w / scale, sh = h / scale
      ctx.save()
      if (camera.classList.contains('turned')) {
        ctx.translate(2 * x + w, 2 * y + h)
        ctx.scale(-1, -1)
      }
      ctx.drawImage(camera, (camera.width - sw) / 2, (camera.height - sh) / 2, sw, sh, x, y, w, h)
      ctx.restore()
    })
    ctx.restore()
    return
  }
  const { layout, canvas, screenAspect, cameraAspect } = sc
  const { width, height } = canvas
  const px = layoutPixels({ ...canvas, layout, screenAspect, cameraAspect })
  const camera = panel.querySelector<HTMLCanvasElement>('.live-stage-camera:not(.waiting) canvas[data-test="live-stage-camera-video"]')
  const mainCam = !view.sourceId && layout.camera.on
  const cameraOnly = custom && covered(view)
  const full = { x: 0, y: 0, w: width, h: height }

  function label(c: CanvasRenderingContext2D, box: Rect, name: string) {
    c.fillStyle = name === 'Camera' ? '#285961' : '#2c3748'
    c.fillRect(box.x, box.y, box.w, box.h)
    c.fillStyle = '#ffffff'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.font = Math.min(box.w / 5, box.h / 2, c.canvas.width * (c === ctx ? 0.06 : 0.11)) + 'px system-ui'
    c.fillText(name, box.x + box.w / 2, box.y + box.h / 2)
  }

  // Draw the same camera cutout on the wide canvas and the independent portrait layer.
  function drawCamera(c: CanvasRenderingContext2D, box: Rect) {
    if (!camera?.width || !camera.height) return label(c, box, 'Camera')
    const crop = mainCam ? defaultCrop : layout.camera.crop ?? defaultCrop
    const cutout = mainCam || !px.camera ? box : px.camera
    const media = cameraGeometry({ box: { x: 0, y: 0, w: 1, h: 1 }, crop }, camera.width / camera.height, cutout.w / cutout.h)
    const scale = Math.max(box.w / cutout.w, box.h / cutout.h)
    const w = cutout.w * scale
    const h = cutout.h * scale
    c.save()
    c.beginPath()
    const radius = !mainCam && layout.camera.crop ? crop.radius / 100 : 0
    c.roundRect(box.x, box.y, box.w, box.h, Math.min(box.w, box.h) * radius)
    c.clip()
    c.translate(box.x + (box.w - w) / 2 + w * media.x, box.y + (box.h - h) / 2 + h * media.y)
    c.scale(w * media.w, h * media.h)
    if (camera.classList.contains('turned')) {
      c.translate(1, 1)
      c.scale(-1, -1)
    }
    c.drawImage(camera, 0, 0, 1, 1)
    c.restore()
  }

  ctx.save()
  ctx.scale(ctx.canvas.width / width, ctx.canvas.height / height)
  ctx.fillStyle = layout.background
  ctx.fillRect(0, 0, width, height)
  for (const layer of custom ? ['screen', 'camera', 'banner'] : cleanOrder(layout.order)) {
    if (layer === 'screen' && !mainCam && !cameraOnly) {
      const r = screenBounds(px)
      const feed = panel.querySelector<HTMLCanvasElement>('canvas.live-stage-feed.on')
      const img = panel.querySelector<HTMLImageElement>('[data-test="ls-review-preview"] img')
      if (feed?.width && feed.height) ctx.drawImage(feed, r.x, r.y, r.w, r.h)
      else if (sc.screenThumb && img?.naturalWidth && img.naturalHeight) {
        const { w, h } = sc.screenCrop ?? { w: 1, h: 1 }
        ctx.drawImage(img, 0, 0, img.naturalWidth * w, img.naturalHeight * h, r.x, r.y, r.w, r.h)
      } else label(ctx, r, 'Screen')
    }
    if (layer === 'banner' && px.banner) label(ctx, px.banner, 'Banner')
    if (layer === 'camera' && (mainCam || cameraOnly)) drawCamera(ctx, containRect(cameraAspect, full))
    if (layer === 'camera' && !mainCam && px.camera && !custom) drawCamera(ctx, px.camera)
  }
  ctx.restore()
  return !mainCam && !cameraOnly && px.camera ? drawCamera : undefined
}

function PortraitGuide({ view, mode, layout, change, disabled }: {
  view: LiveView
  mode: Mode
  layout: PortraitLayout
  change: (layout: PortraitLayout, commit: boolean) => void
  disabled: boolean
}) {
  const guide = useRef<HTMLDivElement>(null)
  const source = useRef<HTMLCanvasElement>(null)
  const aspect = useRef(wide)
  const camera = !!view.sourceId && !!view.scene?.layout.camera.on && !covered(view)
  const custom = mode === 'custom'
  const current = useRef({ view, layout })
  const redraw = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    current.current = { view, layout }
    redraw.current?.()
  }, [view, layout])
  useEffect(() => {
    const panel = guide.current?.closest('.live-panel')
    if (!panel) return
    const program = document.createElement('canvas')
    program.width = 640
    program.height = 360
    const output = document.createElement('canvas')
    output.width = 270
    output.height = 480
    const ctx = program.getContext('2d')
    const portrait = output.getContext('2d')
    if (!ctx || !portrait) return
    source.current = custom ? output : program
    function paint() {
      if (!ctx || !panel || !portrait || document.hidden || !guide.current?.getClientRects().length) return
      const { view, layout } = current.current
      if (custom && isCameraPair(view.scene)) {
        drawSceneGuide(portrait, panel, view, true)
        return
      }
      const drawCamera = drawSceneGuide(ctx, panel, view, custom)
      if (!custom) return
      portrait.fillStyle = '#101821'
      portrait.fillRect(0, 0, output.width, output.height)
      paintScreen(portrait, program, wide, covered(view) ? { ...layout, crop: 0, y: 0.5 } : layout)
      const b = layout.camera
      drawCamera?.(portrait, { x: b.x * output.width, y: b.y * output.height, w: b.w * output.width, h: b.h * output.height })
    }
    redraw.current = paint
    paint()
    const timer = window.setInterval(paint, 100)
    return () => {
      redraw.current = null
      source.current = null
      window.clearInterval(timer)
    }
  }, [custom])
  return (
    <div ref={guide} className="ls-vertical-guide">
      <VerticalPreview canvas={source} mode={mode === 'center' ? 'center' : 'fit'}
        editor={custom && !covered(view) ? { layout, change, aspect, enabled: !disabled, camera } : undefined} />
    </div>
  )
}

// undefined is wide-only. null means a dual format was chosen but isn't ready for Go live.
export type VerticalAnswer = LiveVerticalChoice | null | undefined

export function VerticalReview({ pid, confirm, busy, view, answer, change }: {
  pid: string
  confirm: LiveConfirm
  busy: boolean
  view: LiveView
  answer: VerticalAnswer
  change: (value: VerticalAnswer) => void
}) {
  const event = confirm.verticalEvent
  const [mode, setMode] = useState<Mode | 'off'>(confirm.verticalRequired ? 'custom' : 'off')
  const [events, setEvents] = useState<LiveVerticalEvents>()
  const [pending, setPending] = useState<'list' | 'lookup' | 'pick'>()
  const [link, setLink] = useState('')
  const [preview, setPreview] = useState(false)
  const [keys, setKeys] = useState<LiveVerticalOptions>()
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState('')
  const [studioError, setStudioError] = useState('')
  const storage = 'evani.portrait.' + pid
  const [layout, setLayout] = useState(() => {
    try { return cleanPortrait(JSON.parse(localStorage.getItem(storage) ?? 'null')) } catch { return defaultPortrait }
  })
  const custom = mode === 'custom'
  useEffect(() => {
    if (!custom || !event) return
    let stale = false
    api.liveVerticalOptions(pid, confirm.id).then(
      result => { if (!stale) setKeys(result) },
      () => { if (!stale) setKeys({ ok: false, error: 'Couldn’t load keys. Check the YouTube connection and refresh keys.' }) }
    )
    return () => { stale = true }
  }, [custom, revision, pid, confirm.id, event?.id])

  if (confirm.group) return null
  const searching = !!events || !!pending
  const visibility = view.settings.privacy
  const audience = view.settings.madeForKids === true
  const audienceLabel = (kids: boolean | null) => kids === null ? 'Audience unset' : kids ? 'Made for kids' : 'Not made for kids'
  const ready = (item: Extract<LiveVerticalEvents, { ok: true }>['events'][number]) =>
    item.ready && item.privacy === visibility && item.madeForKids === audience

  const options = keys?.ok ? keys.options.filter(k => k.id && k.title.trim()) : []
  const duplicate = (title: string) => options.filter(k => k.title.trim() === title.trim()).length > 1
  const key = options.find(k => k.id === selected && !duplicate(k.title))
  const framing = mode === 'center' ? 'Center crop' : 'Fit to phone width'

  function reset(next: typeof mode) {
    if (confirm.verticalRequired && next === 'off') return
    setMode(next)
    setSelected('')
    setKeys(undefined)
    setStudioError('')
    change(next === 'off' ? undefined : null)
  }

  function edit(next: PortraitLayout, commit: boolean) {
    setLayout(next)
    if (answer) change(null)
    // Remember geometry only. Studio assignments and confirmation expire with the review.
    if (commit) {
      try { localStorage.setItem(storage, JSON.stringify(next)) } catch { /* still usable for this stream */ }
    }
  }

  async function openStudio() {
    setStudioError('')
    try {
      const result = await api.liveOpen(pid, 'studio')
      if (!result.ok) setStudioError(result.error)
    } catch { setStudioError('Couldn’t open Studio. Open this event in YouTube Studio to check the settings.') }
  }

  // Picking an event creates a fresh review in main. Only that new review ID
  // can carry confirmation, and opening this picker suspends the current one.
  async function find(lookup = false) {
    if (pending) return
    const id = lookup ? youtubeEventId(link) : undefined
    if (lookup && !id) {
      setStudioError('Paste a YouTube Studio link, watch link or 11-character video ID. Keep your stream key private.')
      return
    }
    change(null)
    setStudioError('')
    setPending(id ? 'lookup' : 'list')
    setEvents(undefined)
    setLink('')
    try {
      const result = id
        ? await api.liveVerticalEvents(pid, confirm.id, id)
        : await api.liveVerticalEvents(pid, confirm.id)
      setEvents(result)
      if (result.ok && result.events.length) setPreview(false)
    } catch { setEvents({ ok: false, error: 'Couldn’t load Studio events. Check your YouTube connection and refresh.' }) }
    finally { setPending(undefined) }
  }
  async function pick(id: string) {
    if (link || !events?.ok || !events.events.some(item => item.id === id && ready(item)) || pending) return
    setStudioError('')
    setPending('pick')
    try {
      const result = await api.liveVerticalPick(pid, confirm.id, id)
      if (!result.ok) setStudioError(result.error)
    } catch { setStudioError('Couldn’t select this event. Refresh the list and try again.') }
    finally { setPending(undefined) }
  }

  return (
    <fieldset className="ls-vertical" disabled={busy} data-test="ls-vertical">
      <div className="ls-vertical-line">
        {event && !searching ? (
          <>
            <label htmlFor="ls-formats"><b>Formats</b></label>
            <select id="ls-formats" value={mode} onChange={e => reset(e.currentTarget.value as typeof mode)}>
              {Object.entries(format).filter(([id]) => !confirm.verticalRequired || id !== 'off').map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </>
        ) : <b>{searching ? 'Choose a Studio event' : 'Widescreen only'}</b>}
        <button type="button" disabled={!!pending} onClick={() => find()} data-test="ls-find-stream">
          {pending === 'list' ? 'Finding…' : searching ? 'Refresh events' : event ? 'Change event' : 'Add 9:16 · Find stream'}
        </button>
        <button type="button" onClick={openStudio}>YouTube Studio ↗</button>
        {searching && <button type="button" disabled={!!pending} onClick={() => {
          setEvents(undefined)
          setLink('')
          setPreview(false)
          setStudioError('')
          change(mode === 'off' ? undefined : null)
        }}>Cancel</button>}
      </div>
      {!event && !searching && <p className="small muted">For two formats, choose a Stream now or scheduled event from YouTube Studio.</p>}
      {studioError && <p className="error-line" role="alert">{studioError}</p>}
      {searching && (
        <>
          <p className="small">In YouTube Studio, prepare Stream now or a scheduled event with Vertical canvas, Auto-start and a widescreen key. Match this review’s settings · {PRIVACY_NAME[visibility]} · {audienceLabel(audience)}.</p>
          <p className="small muted">Public Stream now events can reach the Shorts feed. Scheduled streams are excluded. Choosing an event only updates this review.</p>
          <div className="ls-vertical-line">
            <label htmlFor="ls-studio-link">Missing stream?</label>
            <input id="ls-studio-link" type="text" autoComplete="off" spellCheck={false} maxLength={2048}
              aria-label="YouTube Studio link, watch link or video ID"
              placeholder="YouTube Studio link, watch link or video ID" value={link} disabled={!!pending}
              onChange={e => { setLink(e.currentTarget.value); setStudioError('') }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  void find(true)
                }
              }} />
            <button type="button" disabled={!!pending || !link.trim()} onClick={() => find(true)}>
              {pending === 'lookup' ? 'Looking up…' : 'Look up'}
            </button>
          </div>
          {events && !events.ok && <p className="error-line" role="alert">{events.error}</p>}
          {events?.ok && !events.events.length && (
            <p role="status">No waiting events found for <b>{view.youtube?.channel || 'the connected channel'}</b>. You can preview off air now. To stream, finish setup in Studio and refresh events or paste the event link above.</p>
          )}
          {!link && events?.ok && events.events.length > 0 && (
            <div className="ls-studio-events" aria-label="YouTube Studio events" role="group">
              {events.events.map(item => (
                <button type="button" key={item.id} disabled={!!pending || !ready(item)} onClick={() => pick(item.id)} data-event={item.id}>
                  <strong>{studioTime(item.at)} · {item.title}</strong>
                  <span>{item.privacy} · {audienceLabel(item.madeForKids)} · {item.id}</span>
                  {!ready(item) && <span>{item.privacy !== visibility || item.madeForKids !== audience
                    ? 'Visibility or audience differs from this review. Match both before selecting.'
                    : 'Assign a widescreen key and turn on Auto-start in Studio, then refresh.'}</span>}
                </button>
              ))}
            </div>
          )}
          {events && (!events.ok || !events.events.some(ready)) && (
            <>
              <button type="button" aria-expanded={preview} onClick={() => setPreview(v => !v)}>
                {preview ? 'Hide preview' : 'Preview 9:16 off air'}
              </button>
              {preview && <div className="ls-vertical-body">
                <PortraitGuide mode="custom" view={view} layout={layout} change={edit} disabled={busy} />
                <p><b>Off-air preview</b> · This uses your current scene. It doesn’t create an event or send video to YouTube.</p>
              </div>}
            </>
          )}
          {pending === 'pick' && <p role="status">Checking this event…</p>}
        </>
      )}
      {!searching && event && mode !== 'off' && (
        <div className="ls-vertical-body">
          <PortraitGuide mode={mode} view={view} layout={layout} change={edit} disabled={busy} />
          <div className="ls-vertical-setup">
            <p>{custom
              ? <><b>Two feeds to one event.</b> Allow about twice the upload bandwidth. {isCameraPair(view.scene) ? 'The main camera is on top and the second camera is below. Your screen stays hidden.' : covered(view) ? 'Camera only hides the desktop in both formats.' : 'Use Edit 9:16 to drag the screen and resize the camera.'}</>
              : <><b>One feed.</b> Evani sends widescreen. YouTube creates 9:16 using the layout you select in Studio.</>}
            </p>
            <p>In Studio, open <b>{event.title}</b> ({event.id}). Turn on Auto-start, assign the main key to widescreen and check the audience and visibility.</p>
            <p><b>Vertical canvas</b> → {custom
              ? <>Encoder. Assign a separate key to 9:16, then choose its name here.</>
              : <>Edit layout → {framing}.</>}
            </p>
            {custom && (
              <>
                <div className="ls-vertical-line">
                  <label htmlFor="ls-vertical-key">9:16 key</label>
                  <select id="ls-vertical-key" value={selected} disabled={!options.length}
                    onChange={e => { setSelected(e.currentTarget.value); change(null) }}>
                    <option value="">{keys ? 'Choose by name' : 'Loading keys…'}</option>
                    {options.map(k => <option key={k.id} value={k.id} disabled={duplicate(k.title)}>{k.title}</option>)}
                  </select>
                  <button type="button" disabled={!keys} onClick={() => { reset('custom'); setRevision(n => n + 1) }}>Refresh keys</button>
                </div>
                {keys && !keys.ok && <p className="error-line" role="alert">{keys.error}</p>}
                {keys?.ok && !options.length && <p role="status">No idle keys found. Create a separate reusable RTMP key in Studio, assign it to 9:16 and refresh keys.</p>}
                {options.some(k => duplicate(k.title)) && <p role="status">Give duplicate keys unique names in Studio, then refresh keys.</p>}
              </>
            )}
            <label className="ls-vertical-confirm">
              <input type="checkbox" checked={!!answer} disabled={custom && !key} onChange={e => {
                if (!e.currentTarget.checked) change(null)
                else if (mode === 'custom') change(key ? { mode, confirmed: true, streamId: key.id, portrait: layout } : null)
                else change({ mode, confirmed: true })
              }} />
              I checked this event’s {custom ? 'widescreen and 9:16 keys' : 'widescreen key and ' + framing + ' setting'} in Studio.
            </label>
            <p className="small muted">Approximate framing for the current scene. {event.at !== null
              ? 'YouTube excludes scheduled streams from the vertical live feed.'
              : visibility === 'public' ? 'Stream now can reach the Shorts feed.' : 'Public visibility is needed for Shorts discovery.'}</p>
          </div>
        </div>
      )}
    </fieldset>
  )
}
