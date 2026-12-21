import type { IncomingMessage, ServerResponse } from 'node:http'
import { agendaLink } from '../src/shared/agendaLinks'

const path = '/show-window'
// A new document avoids inheriting the studio's self-only frame policy. Keep
// this page scriptless: the studio owns the controls through its window handle.
// No URL, script, account information or private agenda goes into the page.
const stage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Evani show window</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0d1218;color:#f4f6fb;font:15px/1.45 system-ui,sans-serif}
main,iframe{width:100%;height:100%;border:0;display:block}
main{position:fixed;inset:0;display:grid;place-items:center}
p{margin:24px;max-width:38ch;text-align:center}
nav:not([hidden]){display:flex;flex-wrap:wrap;align-items:center;gap:12px;max-width:100%;
 position:fixed;top:0;right:0;padding:12px 16px;background:#141e2b;color:#e8effb;
 border-radius:0 0 0 12px;transform:translateY(calc(-100% + 10px));opacity:0;
 transition:transform .15s,opacity .15s;animation:intro 5s}
nav:not([hidden]):is(:hover,:focus-within){animation:none;transform:none;opacity:1}
@keyframes intro{0%,90%{transform:none;opacity:1}}
button{border:none;background:#8df2d1;color:#102220;border-radius:6px;padding:8px 14px;cursor:pointer;font:inherit}
a{color:#8df2d1}
</style>
<main id="stage"><p>Use Show lineup in Evani Live to open a game here. If your game blocks embedding, open it separately and share that tab instead.</p></main>
<nav id="tools" aria-label="Show window controls" hidden>
<button id="full" type="button">Full screen</button>
<span id="hint" role="status">Blank game? Some sites block embedding.</span>
<a id="external" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Open separately and share that tab</a>
</nav></html>`

export function serveShowWindow(req: IncomingMessage, res: ServerResponse) {
  if (req.url !== path || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  res
    .writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; frame-src https:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy':
        'camera=(), microphone=(), display-capture=(), geolocation=(), usb=(), payment=(), fullscreen=(self)',
      'Cache-Control': 'no-store',
    })
    .end(req.method === 'GET' ? stage : undefined)
  return true
}

type CaptureDevices = MediaDevices & {
  setCaptureHandleConfig?: (config: { handle: string; permittedOrigins: string[]; exposeOrigin: boolean }) => void
}
type CapturedTrack = MediaStreamTrack & {
  getCaptureHandle?: () => { handle?: string; origin?: string } | null
}
type Stage = {
  tab: Window
  url: string
  timer?: ReturnType<typeof setTimeout>
  doc?: Document
  frame?: HTMLIFrameElement
  handle?: string
}

function gameUrl(raw: string) {
  const clean = agendaLink(raw)
  if (!clean) throw Error('Use an HTTPS game link without a username or password.')
  const url = new URL(clean)
  // The frame may retain its own site's storage, never the loopback studio's.
  // Never run this shell on HTTPS, where a redirect could share our origin.
  if (window.location.protocol !== 'http:' || window.location.hostname !== '127.0.0.1')
    throw Error('Open the local Evani studio to prepare a game.')
  if (url.hostname === window.location.hostname || url.hostname === 'localhost' || url.hostname === '[::1]')
    throw Error('Choose an external HTTPS game link.')
  if (window.navigator.userActivation?.isActive === false)
    throw Error('Click Open show window, Next or Resume to load a game.')
  return url.href
}

const missing = 'Open the Evani show window in Show lineup, then share that tab.'
const blocked = 'The game tab was blocked. Allow pop-ups for Evani or open the game separately and share that tab.'

export function createShowWindow() {
  let current: Stage | undefined
  function controlled(s: Stage) {
    try {
      if (s.tab.closed) return false
      if (!s.doc && s.tab.location.href === 'about:blank') return true
      return s.tab.location.href === window.location.origin + path && (!s.doc || s.tab.document === s.doc)
    } catch {
      return false
    }
  }
  function forget(s: Stage) {
    if (current !== s) return
    clearTimeout(s.timer)
    window.removeEventListener('pagehide', close)
    current = undefined
  }
  function close() {
    const s = current
    if (!s) return
    forget(s)
    if (controlled(s)) s.tab.close()
  }
  function ready() {
    if (current && !controlled(current)) forget(current)
    return !!current?.frame
  }
  function focus(s: Stage) {
    try {
      s.tab.focus()
    } catch {}
    try {
      s.frame?.focus({ preventScroll: true })
    } catch {}
  }
  function load(s: Stage, url: string) {
    const doc = s.doc!
    if (s.frame && s.url === url) return focus(s)
    // Mount a fresh browsing context on a new game. An old game's history
    // and scripts must not survive the cut or intercept the next navigation.
    const frame = doc.createElement('iframe')
    frame.title = 'Game'
    frame.referrerPolicy = 'no-referrer'
    // The parent is HTTP loopback. frame-src accepts HTTPS only, including
    // redirects. No popups, top navigation, device access or form submission.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock')
    frame.setAttribute(
      'allow',
      "camera 'none'; microphone 'none'; display-capture 'none'; fullscreen 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'",
    )
    frame.src = url
    const external = doc.getElementById('external') as HTMLAnchorElement
    external.href = url
    doc.getElementById('stage')!.replaceChildren(frame)
    s.frame = frame
    s.url = url
    focus(s)
  }
  function mount(s: Stage, deadline: number) {
    if (s !== current) return
    if (!controlled(s)) return forget(s)
    try {
      const doc = s.tab.document
      if (s.tab.location.href === 'about:blank' || doc.readyState === 'loading') {
        if (Date.now() >= deadline) return close()
        s.timer = setTimeout(() => mount(s, deadline), 50)
        return
      }
      s.doc = doc
      s.tab.addEventListener('pagehide', () => forget(s), { once: true })
      const media = s.tab.navigator.mediaDevices as CaptureDevices | undefined
      if (media?.setCaptureHandleConfig) {
        try {
          const handle = crypto.randomUUID()
          media.setCaptureHandleConfig({ handle, permittedOrigins: [window.location.origin], exposeOrigin: true })
          s.handle = handle
        } catch {
          /* This browser needs an explicit manual picker confirmation. */
        }
      }
      const tools = doc.getElementById('tools')!
      const full = doc.getElementById('full')!
      const hint = doc.getElementById('hint')!
      tools.hidden = false
      full.addEventListener('click', async () => {
        try {
          if (doc.fullscreenElement) await doc.exitFullscreen()
          else await doc.documentElement.requestFullscreen()
          focus(s)
        } catch {
          hint.textContent = 'Full screen unavailable. Use the browser’s full-screen control.'
          full.focus()
        }
      })
      doc.addEventListener('fullscreenchange', () => {
        full.textContent = doc.fullscreenElement ? 'Exit full screen' : 'Full screen'
      })
      load(s, s.url)
    } catch {
      close()
    }
  }
  function prepare(raw: string) {
    const url = gameUrl(raw)
    if (ready()) return load(current!, url)
    if (current) {
      current.url = url
      return focus(current)
    }
    let tab: Window | null = null
    try {
      tab = window.open(path, '_blank')
      if (!tab || tab === window || tab.closed) throw Error()
      // Keep the one-way WindowProxy so we can swap the game. HTML
      // noopener would also discard the handle returned to the studio.
      tab.opener = null
      if (tab.opener !== null) throw Error()
    } catch {
      if (tab && tab !== window) tab.close()
      throw Error(blocked)
    }
    const s: Stage = { tab, url }
    current = s
    window.addEventListener('pagehide', close)
    mount(s, Date.now() + 10_000)
    if (!current) throw Error(blocked)
  }
  function show(raw: string) {
    const url = gameUrl(raw)
    if (!ready()) throw Error(missing)
    load(current!, url)
  }
  function matches(track: CapturedTrack): boolean | undefined {
    if (!ready() || track.readyState !== 'live' || track.kind !== 'video') return false
    if (!current?.handle || typeof track.getCaptureHandle !== 'function') return
    try {
      const surface = track.getSettings().displaySurface
      if (surface && surface !== 'browser') return
      const value = track.getCaptureHandle()
      return value?.origin === window.location.origin && value?.handle === current.handle
    } catch {
      return false
    }
  }
  return { prepare, show, ready, matches, close }
}
