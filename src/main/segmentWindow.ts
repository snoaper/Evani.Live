import { randomUUID } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import type { BrowserWindow, BrowserWindowConstructorOptions, Display } from 'electron'
import { agendaLink } from '../shared/agendaLinks'

const title = 'Evani Live · Show window'
const waiting =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title>
<style>body{display:grid;place-content:center;height:100vh;margin:0;text-align:center;background:#10161c;color:white;font:600 2.8vw system-ui}b{color:#56edc0;font-size:1.55vw;letter-spacing:.07em;margin-bottom:.6em}</style>
<b>EVANI LIVE</b>Show window ready`)

type Host = {
  studio: BrowserWindow
  create(options: BrowserWindowConstructorOptions): BrowserWindow
  display(): Display
}

const blocked = new BlockList()
for (const [ip, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(ip, prefix, 'ipv4')
function publicAddress(address: string) {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4')
  // Only global unicast IPv6. Exclude transition and documentation prefixes.
  return isIP(address) === 6 && /^[23][a-f0-9]{3}:/i.test(address) && !/^(?:2001:(?:0{1,4}|0?db8)|2002):/i.test(address)
}

function publicURL(input: string, socket = false) {
  try {
    const url = new URL(input)
    const name = url.hostname
    if (
      url.protocol !== (socket ? 'wss:' : 'https:') ||
      url.username ||
      url.password ||
      url.port ||
      !name.includes('.') ||
      name.endsWith('.') ||
      isIP(name) ||
      name.includes(':') ||
      /\.(?:localhost|local|localdomain|internal|lan|home|arpa|onion|invalid|test)$/i.test(name)
    )
      return
    return url
  } catch {
    return
  }
}

// Standalone top-level HWND: a child or owned window would not be selectable
// by the Windows capture helper. Fill a 16:9 frame inside the work area so
// the private appbar stays reachable even when a game fills the window.
function bounds(host: Host) {
  const area = host.display().workArea
  const unit = Math.floor(Math.min(area.width / 16, area.height / 9))
  const width = 16 * unit,
    height = 9 * unit
  return {
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    width,
    height,
  }
}

export class SegmentWindow {
  private host?: Host
  private win?: BrowserWindow
  private origin = ''
  private loaded = ''
  private loading = false
  private generation = 0

  configure(host: Host) {
    this.host = host
  }

  opened() {
    return !!this.win && !this.win.isDestroyed()
  }

  ready() {
    const w = this.win
    return !!w && !w.isDestroyed() && !w.webContents.isDestroyed() && w.isVisible() && !w.isMinimized()
  }

  sourceId(): string | undefined {
    if (!this.ready()) return
    const handle = this.win!.getNativeWindowHandle()
    const n = handle.length === 8 ? handle.readBigUInt64LE() : handle.length === 4 ? handle.readUInt32LE() : 0
    return n ? 'window:' + n : undefined
  }

  fit() {
    if (this.ready() && this.host && !this.host.studio.isDestroyed()) this.win!.setBounds(bounds(this.host))
  }

  bringForward() {
    const w = this.win
    if (!w || w.isDestroyed()) return false
    if (w.isMinimized()) w.restore()
    this.fit()
    w.show()
    w.focus()
    return true
  }

  setOnAir(on: boolean) {
    if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDestroyed())
      this.win.webContents.setAudioMuted(!on || !this.loaded || !this.ready())
  }

  close() {
    const old = this.win
    this.win = undefined
    this.origin = this.loaded = ''
    this.loading = false
    ++this.generation
    if (old && !old.isDestroyed()) old.destroy()
  }

  private secure(w: BrowserWindow) {
    const wc = w.webContents,
      ses = wc.session
    w.removeMenu()
    wc.setAudioMuted(true)
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    ses.setPermissionRequestHandler((_w, _type, answer) => answer(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.setDisplayMediaRequestHandler((_request, answer) => answer({}))
    ses.on('will-download', (e) => e.preventDefault())
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-attach-webview', (e) => e.preventDefault())
    w.on('page-title-updated', (e) => e.preventDefault())
    w.on('minimize', () => {
      if (this.win === w) this.setOnAir(false)
    })
    wc.on('will-prevent-unload', (e) => e.preventDefault())
    wc.on('login', (e, _details, _auth, answer) => {
      e.preventDefault()
      answer()
    })
    wc.on('select-client-certificate', (e) => {
      e.preventDefault()
      if (this.win === w) this.close()
    })
    wc.on('select-bluetooth-device', (e, _devices, answer) => {
      e.preventDefault()
      answer('')
    })
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('will-frame-navigate', (e) => {
      if (e.isMainFrame || !publicURL(e.url)) e.preventDefault()
    })
    wc.on('will-redirect', (e) => {
      const to = publicURL(e.url)
      if (!to || (e.isMainFrame && to.origin !== this.origin)) e.preventDefault()
    })
    // This partition has no studio preload, asset handlers, contacts, cookies
    // or permissions. Check all network requests, including subresources.
    ses.webRequest.onHeadersReceived((d, answer) => {
      // A server error can still produce a fully loaded HTML page. Treat it
      // as a failed rehearsal instead of sending that page to the program.
      answer({
        cancel: d.resourceType === 'mainFrame' && (d.statusCode >= 400 || d.statusCode === 204 || d.statusCode === 205),
      })
    })
    ses.webRequest.onBeforeRequest((d, answer) => {
      if (this.win !== w) return answer({ cancel: true })
      if (!this.origin) return answer({ cancel: d.url !== waiting || d.resourceType !== 'mainFrame' })
      const main = d.resourceType === 'mainFrame'
      if (!main && d.resourceType !== 'subFrame' && /^(?:data|blob):/.test(d.url)) return answer({ cancel: false })
      const url = publicURL(d.url, d.resourceType === 'webSocket')
      if (!url || (main && (!this.loading || url.origin !== this.origin))) return answer({ cancel: true })
      const generation = this.generation
      void ses.resolveHost(url.hostname).then(
        ({ endpoints }) => {
          answer({
            cancel:
              this.win !== w ||
              this.generation !== generation ||
              !endpoints.length ||
              !endpoints.every((x) => publicAddress(x.address)),
          })
        },
        () => answer({ cancel: true }),
      )
    })
    wc.on('render-process-gone', () => {
      if (this.win === w) this.close()
    })
    w.once('closed', () => {
      if (this.win === w) this.close()
      ses.webRequest.onBeforeRequest(null)
      ses.webRequest.onHeadersReceived(null)
      void ses.clearStorageData().catch(() => {})
    })
  }

  async prepare() {
    const host = this.host
    if (!host || host.studio.isDestroyed()) throw Error('Open the Windows studio first.')
    if (this.ready()) return
    if (this.win) throw Error('Bring the show window forward or close it first.')
    const w = (this.win = host.create({
      ...bounds(host),
      title,
      frame: false,
      thickFrame: false,
      useContentSize: true,
      show: false,
      fullscreenable: false,
      maximizable: false,
      autoHideMenuBar: true,
      backgroundColor: '#10161c',
      webPreferences: {
        partition: 'show-' + randomUUID(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        devTools: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
        disableHtmlFullscreenWindowResize: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    }))
    try {
      this.secure(w)
      await w.loadURL(waiting)
      if (w !== this.win || host.studio.isDestroyed()) throw Error()
      w.showInactive()
      if (host.studio.isFocused()) host.studio.moveAbove(w.getMediaSourceId())
    } catch {
      if (w === this.win) this.close()
      throw Error('Could not prepare the show window.')
    }
  }

  async navigate(raw: string, stillApproved: () => boolean = () => true) {
    const target = publicURL(agendaLink(raw))
    if (!target) throw Error('Choose a public HTTPS link without a sign-in or custom port.')
    const w = this.win
    if (!w || !this.ready() || !stillApproved()) throw Error('Prepare and approve the show window first.')
    if (this.loading) throw Error('The show window is still loading.')
    if (this.loaded === target.href && publicURL(w.webContents.getURL())?.origin === target.origin) return
    this.setOnAir(false)
    this.loading = true
    this.loaded = ''
    this.origin = target.origin
    const generation = ++this.generation
    const current = () => this.win === w && generation === this.generation && this.ready() && stillApproved()
    let timer: ReturnType<typeof setInterval> | undefined
    try {
      await Promise.race([
        w.loadURL(target.href),
        new Promise<never>((_, reject) => {
          const deadline = Date.now() + 20000
          timer = setInterval(() => {
            try {
              if (Date.now() >= deadline || !current()) reject(Error())
            } catch {
              reject(Error())
            }
          }, 200)
        }),
      ])
      if (!current() || publicURL(w.webContents.getURL())?.origin !== target.origin) throw Error()
      w.webContents.navigationHistory.clear()
      this.loaded = target.href
    } catch {
      if (this.win === w && generation === this.generation && !w.isDestroyed() && !w.webContents.isDestroyed()) {
        w.webContents.stop()
        this.origin = ''
        void w.loadURL(waiting).catch(() => {})
      }
      throw Error('The page could not open safely. Check the link before trying again.')
    } finally {
      clearInterval(timer)
      if (generation === this.generation) this.loading = false
    }
  }
}

export const segmentWindow = new SegmentWindow()
