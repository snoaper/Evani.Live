import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import { selectProject, headless } from './store'
import { registerLive, registerPlanThumbnails, studioTools, setLiveUi, stopLive, liveStreamOnAir, expediteControlUpdate } from './liveStream'
import { registerStreamDeck, initStreamDeck } from './streamDeck'
import { endpoint, pipePrefix, readEndpoint, userData } from '../paths'
import { registerMedia } from './assetProtocol'
import { ASSET_SCHEME } from '../shared/viewer'
import { redactSecrets } from './secretRedact'
import { onRequests } from './requests'
import { createLineFrames } from './lineFramesCore'

const plugin = path.resolve(__dirname, '..')
fs.mkdirSync(userData, { recursive: true })
app.setName('Evani Live')
app.setPath('userData', userData)
app.setAppUserModelId('Evani.Live.Codex')
process.env.EVANI_PHONECAM_DIR = process.env.EVANI_STRIP_DIR = path.join(plugin, 'assets')
if (headless) {
  app.commandLine.appendSwitch('mute-audio')
  app.disableHardwareAcceleration()
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])
const errorResult = (msg: string) => ({ content: [{ type: 'text', text: msg }], isError: true })
const hex = (n: number) => randomBytes(n).toString('hex')
const address = { id: hex(16), token: hex(32) }
let listener: net.Server | undefined
let win: BrowserWindow
let exiting = false
let locked = false
const send = (name: string, ...data: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(name, ...data)
}

async function start() {
  await app.whenReady()
  const project = selectProject(process.env.EVANI_LIVE_PROJECT || userData)
  initStreamDeck({ send, paired: () => false })
  const tools = new Map(studioTools(project).map((t) => [t.name, t]))
  locked = app.requestSingleInstanceLock()
  if (!locked) {
    app.quit()
    return
  }
  registerMedia()
  registerPlanThumbnails(project)
  session.defaultSession.setPermissionRequestHandler((_contents, permission, done) =>
    done(permission === 'clipboard-sanitized-write'),
  )
  win = new BrowserWindow({
    title: 'Evani Live',
    icon: path.join(plugin, 'assets/icon.png'),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#181818',
    width: 1360,
    height: 875,
    minWidth: 650,
    minHeight: 560,
    focusable: !headless,
    skipTaskbar: headless,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
      devTools: false,
    },
  })
  win.removeMenu()
  win.webContents.setAudioMuted(headless)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.webContents.on('before-input-event', (e, k) => {
    if (k.key === 'F5' || (k.control && k.key.toLowerCase() === 'r')) e.preventDefault()
  })
  win.on('close', (e) => {
    if (!exiting && liveStreamOnAir()) {
      e.preventDefault()
      void dialog.showMessageBox(win, {
        message: 'End the stream in the studio before closing Evani Live.',
        buttons: ['OK'],
      })
    }
  })
  win.on('closed', () => app.quit())
  function handle(channel: string, fn: (...args: any[]) => unknown) {
    ipcMain.handle(channel, (e, ...args) => {
      if (win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame)
        throw Error('Studio window required.')
      return fn(...args)
    })
  }
  handle('studio:project', () => project)
  handle('studio:guide', () =>
    dialog.showMessageBox(win, {
      message: 'Your first stream with Evani Live',
      buttons: ['OK'],
      detail: [
        '1. In Computer Setup, check the streaming tool, microphone and camera. Connect your YouTube account there to broadcast.',
        '2. In Project Setup, set the title, privacy, scene and branding. Use the test picture to rehearse.',
        '3. Check what viewers will see and hear in Live Studio. Use Review & go live to review the plan before you confirm.',
        'Ask Codex to prepare settings or read chat. For a banner or planner draft, ask Codex to handle pending Evani Live requests.',
      ].join('\n\n'),
    }),
  )
  registerLive(handle)
  registerStreamDeck(handle)
  setLiveUi(win)
  onRequests((n) => send('studio:requests', n))
  if (headless) {
    win.webContents.on('console-message', (details) => {
      if (details.level === 'error') fs.appendFileSync(path.join(userData, 'ui-errors.txt'), details.message + '\n')
    })
    setTimeout(() => app.quit(), 390000).unref()
  }
  await win.loadFile(path.join(__dirname, 'index.html'))
  if (!headless) win.show()
  const execute = async (msg: any) => {
    if (msg.name === 'live_open') {
      if (msg.folder !== project.path)
        return errorResult(
          'Evani Live is already open for ' + project.path + '. Close that studio before opening a different project.',
        )
      if (!headless) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      return {
        pipeVersion: 2,
        content: [{ type: 'text', text: 'Evani Live opened for ' + project.path + '. No broadcast started.' }],
      }
    }
    if (headless && msg.name === 'test_close') {
      setTimeout(() => app.quit(), 100)
      return { ok: true }
    }
    const selected = tools.get(msg.name)
    if (!selected) return errorResult('Unknown studio tool.')
    try {
      const result = await selected.call(msg.args)
      return { ...result, content: result.content.map((c: any) => ({ ...c, text: redactSecrets(c.text) })) }
    } catch (e) {
      return errorResult(redactSecrets(e instanceof Error ? e.message : 'Studio request failed.'))
    } finally {
      expediteControlUpdate()
    }
  }
  listener = net.createServer((socket) => {
    socket.setTimeout(90000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let active = 0
    let last = 0
    let single = false
    const discard = () => {
      socket.destroy()
    }
    const frames = createLineFrames(
      300000,
      (line) => {
        if (single || socket.destroyed) return
        try {
          const msg = JSON.parse(line)
          const id = msg.requestId
          if (id === undefined && last === 0)
            single = true // legacy clients and initial attach
          else if (!Number.isSafeInteger(id) || id <= last || active >= 32) return discard()
          if (msg.token !== address.token) return discard()
          last = id
          active++
          void execute(msg)
            .then((result) => {
              if (socket.destroyed) return
              if (single) socket.end(JSON.stringify(result) + '\n')
              else socket.write(JSON.stringify({ id, result }) + '\n')
            })
            .catch(discard)
            .finally(() => {
              active--
            })
        } catch {
          discard()
        }
      },
      discard,
    )
    socket.on('data', frames.feed)
  })
  listener.listen(pipePrefix + address.id, () => {
    const tmp = endpoint + '.' + address.id
    fs.writeFileSync(tmp, JSON.stringify(address), { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, endpoint)
  })
  if (headless && process.env.EVANI_LIVE_UI_TEST === '1') {
    const { checkWindow } = await import('./windowCheck')
    await checkWindow(win, userData)
  }
}
app.on('before-quit', () => {
  exiting = true
  listener?.close()
  if (locked && readEndpoint()?.id === address.id) fs.rmSync(endpoint, { force: true })
  if (locked) stopLive()
  if (headless && locked) {
    app.releaseSingleInstanceLock()
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  }
})
app.on('window-all-closed', () => app.quit())
start().catch((e) => {
  const msg = redactSecrets(String(e?.stack || e))
  fs.writeFileSync(path.join(userData, 'startup-error.txt'), msg)
  if (!headless) dialog.showErrorBox('Evani Live', msg.split('\n')[0])
  app.exit(1)
})
