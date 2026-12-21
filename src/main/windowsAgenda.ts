import { BrowserWindow, dialog, nativeImage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { agendaHtml, styleFromPixels } from '../shared/agendaHtml'
import { agendaLink } from '../shared/agendaLinks'
import type { AgendaBrand, AgendaBrief, AgendaStyle } from '../shared/agendaPage'
import { agendaLabel, type ProducerAction, type ProducerAgenda, type ProducerView } from '../shared/liveProducer'
import { ASSET_SCHEME } from '../shared/viewer'
import { designCodexAgenda } from './codexAgenda'
import type { WindowsProducerState } from './windowsProducer'

type State = Pick<WindowsProducerState, 'safe' | 'title' | 'getBrand'>
type View = NonNullable<ProducerView['agendaPage']>

function localStyle(brief: AgendaBrief) {
  const samples: Uint8ClampedArray[] = []
  for (const art of [brief.logo, brief.banner]) {
    if (!art) continue
    try {
      const image = nativeImage.createFromDataURL(art)
      if (image.isEmpty()) continue
      // Windows bitmaps use BGRA. The shared palette expects RGBA.
      const pixels = new Uint8ClampedArray(image.resize({ width: 40, height: 40 }).toBitmap())
      for (let i = 0; i < pixels.length; i += 4) {
        const blue = pixels[i]
        pixels[i] = pixels[i + 2]
        pixels[i + 2] = blue
      }
      samples.push(pixels)
    } catch {
      /* Missing artwork still yields a readable local design. */
    }
  }
  return styleFromPixels(brief, samples)
}

// One in-memory window, independent of the program renderers. Only the
// operator's click on one of the reviewed HTTPS links can leave this page.
class AgendaPanel {
  readonly win: BrowserWindow
  private links = new Set<string>()
  private html = ''
  private url = ''
  constructor(
    partition: string,
    private safe: () => boolean,
    closed: () => void,
  ) {
    const win = (this.win = new BrowserWindow({
      show: false,
      width: 940,
      height: 620,
      title: 'Private agenda',
      autoHideMenuBar: true,
      backgroundColor: '#0d1017',
      alwaysOnTop: true,
      webPreferences: {
        partition,
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    }))
    win.removeMenu()
    win.setContentProtection(true)
    if (!win.isContentProtected()) {
      win.destroy()
      throw Error()
    }
    const wc = win.webContents
    const protocol = wc.session.protocol
    protocol.handle(ASSET_SCHEME, (request) =>
      request.url === this.url && this.safe()
        ? new Response(this.html, {
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          })
        : new Response('', { status: 404 }),
    )
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('page-title-updated', (e) => e.preventDefault())
    wc.setWindowOpenHandler(({ url }) => {
      if (this.safe() && this.links.has(url)) void shell.openExternal(url).catch(() => {})
      return { action: 'deny' }
    })
    win.once('closed', () => {
      protocol.unhandle(ASSET_SCHEME)
      closed()
    })
  }
  async show(html: string, links: string[]) {
    this.html = html
    this.links = new Set(links.filter(agendaLink).map((link) => new URL(link).href))
    const url = (this.url = ASSET_SCHEME + '://agenda/' + randomUUID())
    await this.win.loadURL(url)
    if (url === this.url && !this.win.isDestroyed() && this.safe()) this.win.showInactive()
  }
  close() {
    this.url = ''
    this.links.clear()
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}

// A per-show design can be recalled by voice. Progress or link edits reflow
// the private HTML without sending another request or putting URLs in a brief.
export class WindowsAgenda {
  private readonly partition = 'agenda-' + randomUUID()
  private view: View = { style: 'producer', visible: false, busy: false, note: '' }
  private panel?: AgendaPanel
  private brand?: Promise<AgendaBrand>
  private design?: { key: string; style: Promise<AgendaStyle> }
  private version = 0
  private disposed = false
  private pageKey = ''

  constructor(
    private changed: () => void,
    private state: () => State,
  ) {}

  private hide(note = '') {
    ++this.version
    this.view = { ...this.view, busy: false, visible: false, note }
    const old = this.panel
    this.panel = undefined
    old?.close()
  }

  sync(state: State, agenda: ProducerAgenda, action?: ProducerAction): View {
    if (this.disposed || !state.safe) {
      if (this.panel || this.view.busy) this.hide()
    } else if (action?.type === 'agendaPage' && !action.visible) {
      if (action.style) this.view.style = action.style
      this.hide()
    } else {
      const request = action?.type === 'agendaPage' || action?.type === 'saveAgenda'
      if (request || this.panel || this.view.busy) {
        const key = JSON.stringify([state.title, agenda])
        const edit = key !== this.pageKey
        if (!agenda.topics.length) this.hide('Save at least one topic first.')
        else if (edit || (request && !this.view.busy)) {
          if (request && action.style) this.view.style = action.style
          this.pageKey = key
          if (request || this.panel) void this.render(state, agenda, action?.type === 'saveAgenda')
          else this.hide('Agenda changed. Save it again.')
        }
      }
    }
    return { ...this.view }
  }

  private async show(html: string, links: string[]) {
    if (!this.panel) {
      const panel: AgendaPanel = new AgendaPanel(
        this.partition,
        () => !this.disposed && this.panel === panel && this.state().safe,
        () => {
          if (this.panel !== panel) return
          this.panel = undefined
          this.hide()
          this.changed()
        },
      )
      this.panel = panel
    }
    await this.panel.show(html, links)
  }

  private async render(state: State, agenda: ProducerAgenda, save: boolean) {
    const version = ++this.version
    const current = () => version === this.version && !this.disposed && this.state().safe
    const codex = this.view.style === 'codex'
    this.view.busy = true
    this.view.note = codex ? 'Designing with Codex…' : 'Preparing agenda…'
    try {
      const links = agenda.links ?? []
      const title = agendaLabel(state.title, 'Today’s show').slice(0, 100)
      const key = JSON.stringify([this.view.style, title, agenda.topics])
      // Bring the topics up immediately, even on a slow channel connection.
      if (!save && (!this.brand || (codex && this.design?.key !== key))) {
        const brand = { channel: '' }
        const style = localStyle({ ...brand, title, topics: agenda.topics })
        await this.show(agendaHtml({ ...agenda, links, brand, style }), links)
        if (!current()) return
        this.view.visible = true
        this.changed()
      }
      this.brand ??= state.getBrand?.().catch(() => ({ channel: '' })) ?? Promise.resolve({ channel: '' })
      const brand = await this.brand
      if (!current()) return
      const brief: AgendaBrief = {
        ...brand,
        channel: agendaLabel(brand.channel, '').slice(0, 100),
        title,
        topics: agenda.topics.map((topic, index) => agendaLabel(topic, 'Topic ' + (index + 1))),
      }
      if (this.design?.key !== key) {
        const style = codex ? designCodexAgenda(brief) : Promise.resolve(localStyle(brief))
        this.design = { key, style }
        void style.catch(() => {
          if (this.design?.style === style) this.design = undefined
        })
      }
      let style: AgendaStyle
      let fallback = false
      try {
        style = await this.design.style
      } catch {
        if (!current()) return
        if (save) {
          this.view.note = 'Check your Codex sign-in or choose Producer.'
          return
        }
        style = localStyle(brief)
        this.view.style = 'producer'
        fallback = true
      }
      if (!current()) return
      const html = agendaHtml({ ...agenda, links, brand, style })
      if (save) {
        const options: Electron.SaveDialogOptions = {
          title: 'Save agenda with clickable links',
          defaultPath: 'Evani agenda.html',
          filters: [{ name: 'HTML page', extensions: ['html'] }],
          properties: ['dontAddToRecent'],
        }
        const result = await (this.panel
          ? dialog.showSaveDialog(this.panel.win, options)
          : dialog.showSaveDialog(options))
        if (!current()) return
        if (result.canceled || !result.filePath) {
          this.view.note = ''
          return
        }
        if (extname(result.filePath).toLowerCase() !== '.html') throw Error()
        await writeFile(result.filePath, html, { flag: 'wx', mode: 0o600 })
        if (current()) this.view.note = 'HTML saved with your links.'
      } else {
        await this.show(html, links)
        if (!current()) return
        this.view.visible = true
        this.view.note = fallback ? 'Codex unavailable. Showing the Producer design.' : 'Private agenda open.'
      }
    } catch {
      if (version !== this.version) return
      if (save) this.view.note = 'Could not save. Choose a new .html filename.'
      else {
        this.hide('Could not open a protected agenda window.')
        this.changed()
      }
    } finally {
      if (version === this.version) {
        this.view.busy = false
        if (!current()) this.hide()
        this.changed()
      }
    }
  }

  dispose() {
    this.disposed = true
    this.hide()
    this.brand = this.design = undefined
  }
}
