import { createPlannerBridge } from './plannerBridge'
import { configureWindowsProducerKey, windowsProducerKey } from './windowsProducerKey'
import { configureWindowsSpeakingProfile } from './windowsSpeakingProfile'
import { createWindowsLineupBuilder } from './windowsBuildLineup'
import type { SpeakingRequest } from '../shared/speakingProfile'
import { generateThumbnails } from './codexThumbnails'
import { createThumbnailPicker } from './windowsPlanThumbnails'
import { thumbCrop, PLAN_THUMB_W, PLAN_THUMB_H } from '../shared/liveShow'
import type { PlannerRequest } from '../shared/plannerIPC'
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, protocol, safeStorage, screen, session, type DesktopCapturerSource } from 'electron'
import { segmentWindow } from './segmentWindow'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import { selectProject, headless } from './store'
import { registerLive, studioLineup, applyProducerThumbnail, voicePlanningAvailable, registerPlanThumbnails, studioTools, setLiveUi, stopLive, liveStreamOnAir, expediteControlUpdate, askGroupGoLive, groupConnectionLost, producerDisconnected } from './liveStream'
import { registerStreamDeck, initStreamDeck } from './streamDeck'
import { endpoint, pipePrefix, readEndpoint, userData } from '../paths'
import { registerMedia } from './assetProtocol'
import { ASSET_SCHEME } from '../shared/viewer'
import { redactSecrets } from './secretRedact'
import { onRequests } from './requests'
import { createLineFrames } from './lineFramesCore'
import { createRoomClient } from './liveRoomClient'
import { createRoomFiles } from './liveRoomFiles'
import { connectRoomProgram, updateRoomProgram, writeRoomProgram } from './liveRoomFeed'
import { roomId, type RoomPermission } from '../shared/liveRoom'
import { startRoomServer } from './liveRoomServer'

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
  let room: ReturnType<typeof createRoomClient>
  let activeGroup: string | null = null
  const files = createRoomFiles(win, () => room.state())
  room = createRoomClient(
    userData,
    (event) => send('room:event', event),
    (state) => {
      updateRoomProgram(state)
      if (activeGroup && activeGroup !== state?.room?.id) groupConnectionLost(activeGroup)
      activeGroup = state?.room?.id ?? null
      files.prune()
    },
    {
      seal: (text) => safeStorage.encryptString(text).toString('base64'),
      open: (text) => safeStorage.decryptString(Buffer.from(text, 'base64')),
    },
  )
  connectRoomProgram((event) => send('room:event', event), (id, on) => {
    const state = room.state()
    if (state?.room?.id === id && state.room.owner === state.profile.id) {
      try { room.command({ type: 'broadcasting', room: id, on }) } catch { /* The service disconnected. */ }
    }
  })
  const mayUse = (kind: RoomPermission) => {
    const state = room.state()
    return !!state?.room?.members.find((m) => m.id === state.profile.id)?.permissions[kind]
  }
  const grants = { camera: 0, microphone: 0 }
  const planningAllowed = () => !headless && voicePlanningAvailable() && !room.state()?.room
  const keySettings = !headless && process.platform === 'win32'
    ? configureWindowsProducerKey(process.env.LOCALAPPDATA, safeStorage)
    : null
  const studioURL = pathToFileURL(path.join(__dirname, 'index.html')).href
  const canPrepare = () => !headless && process.platform === 'win32' && !exiting && !win.isDestroyed() &&
    !win.webContents.isDestroyed() && !win.webContents.isCrashed() && win.webContents.getURL() === studioURL && !liveStreamOnAir()
  if (!headless && process.platform === 'win32') {
    segmentWindow.configure({
      studio: win,
      create: options => new BrowserWindow(options),
      display: () => {
        const here = screen.getDisplayMatching(win.getBounds())
        return screen.getAllDisplays().find(d => d.id !== here.id) ?? here
      },
    })
    screen.on('display-metrics-changed', () => segmentWindow.fit())
    screen.on('display-removed', () => segmentWindow.fit())
  }
  handle('studio:lineup', studioLineup(project, canPrepare))
  handle('studio:buildLineup', createWindowsLineupBuilder(() => canPrepare() && planningAllowed()))
  handle('studio:segmentWindow', async (action: unknown, url?: unknown) => {
    const status = (error?:string) => ({ open: segmentWindow.opened(), ready: segmentWindow.ready(), id: segmentWindow.sourceId(), error })
    if (headless || process.platform !== 'win32' || win.webContents.getURL() !== studioURL)
      return { open:false, ready:false, error:'Use the Windows studio to prepare a show window.' }
    if (action === 'status') return status()
    if (!canPrepare()) return status('Prepare links before starting the stream.')
    try {
      if (action === 'close') segmentWindow.close()
      else if (action === 'show') {
        if (!segmentWindow.bringForward()) return status('Prepare a show window first.')
      } else if (action === 'prepare' || (action === 'preview' && typeof url === 'string')) {
        await segmentWindow.prepare()
        if (action === 'preview' && typeof url === 'string') await segmentWindow.navigate(url, canPrepare)
      } else return status('Choose an HTTPS link to preview.')
      return status()
    } catch {
      return status('Could not prepare the show window. Check the public HTTPS link and try again.')
    }
  })
  handle('studio:openAIKey', (action: unknown, value?: unknown) => {
    if (!keySettings || win.webContents.getURL() !== studioURL)
      return { configured: false, saved: false, error: 'Open Producer settings in the Windows studio.' }
    return keySettings(action, value)
  })
  const speakingSettings = !headless && process.platform === 'win32'
    ? configureWindowsSpeakingProfile(process.env.LOCALAPPDATA, async () => {
        const result = await dialog.showOpenDialog(win, {
          title: 'Choose past stream transcripts',
          properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
          filters: [{ name: 'Stream transcripts', extensions: ['txt', 'srt', 'vtt'] }],
        })
        return result.canceled ? undefined : result.filePaths
      })
    : null
  handle('studio:speakingProfile', (request: SpeakingRequest) => {
    if (!speakingSettings || win.webContents.getURL() !== studioURL)
      return { error: 'Open Speak like me in the Windows studio.' }
    return speakingSettings(request)
  })
  const planning = createPlannerBridge(planningAllowed, windowsProducerKey)
  const thumbnails = createThumbnailPicker(
    planningAllowed,
    async (title) => {
      const images = await generateThumbnails(title)
      return images.map((url) => {
        const image = nativeImage.createFromDataURL(url)
        const { width, height } = image.getSize()
        const crop = image.isEmpty() ? null : thumbCrop(width, height)
        if (!crop) throw Error('Could not read the thumbnail from Codex.')
        const fitted = image.crop(crop).resize({ width: PLAN_THUMB_W, height: PLAN_THUMB_H, quality: 'best' })
        return 'data:image/jpeg;base64,' + fitted.toJPEG(90).toString('base64')
      })
    },
    (target, data) => applyProducerThumbnail(project, target, data, planningAllowed),
  )
  handle('studio:makeThumbnails', thumbnails.generate)
  handle('studio:chooseThumbnail', thumbnails.choose)
  let planningMicUntil = 0
  handle('studio:planVoice', async (request: PlannerRequest) => {
    const result = await planning.receive(request, 'studio')
    if (request?.type === 'begin' && result.active) planningMicUntil = Date.now() + 10000
    if (request?.type === 'stop' || request?.type === 'offer') planningMicUntil = 0
    return result
  })
  function endPlanning() {
    planningMicUntil = 0
    planning.stop()
  }
  win.webContents.on('render-process-gone', endPlanning)
  win.webContents.on('destroyed', endPlanning)
  const fromStudio = (url: string) => url === win.webContents.getURL() && url.startsWith('file:')
  const allowMedia = (types: readonly string[]) => types.length > 0 && types.every((track) => {
    const kind = track === 'video' ? 'camera' : track === 'audio' ? 'microphone' : null
    if (kind === 'microphone' && planningMicUntil > Date.now() && planningAllowed()) return true
    return !!kind && mayUse(kind) && grants[kind] > Date.now()
  })
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) => {
    const valid = contents === win.webContents && details.isMainFrame && fromStudio(details.requestingUrl)
    done(valid && (permission === 'clipboard-sanitized-write' ||
      permission === 'media' && 'mediaTypes' in details && allowMedia(details.mediaTypes ?? []) ||
      permission === 'display-capture' && mayUse('screen')))
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
    const valid = contents === win.webContents && details.isMainFrame && (!details.requestingUrl || fromStudio(details.requestingUrl))
    return valid && (permission === 'clipboard-sanitized-write' ||
      permission === 'media' && allowMedia([String(details.mediaType)]) ||
      permission === 'display-capture' && mayUse('screen'))
  })
  let selectedDisplay: { source: DesktopCapturerSource; expires: number } | null = null
  session.defaultSession.setDisplayMediaRequestHandler((request, respond) => {
    const selected = selectedDisplay
    selectedDisplay = null
    if (headless || request.frame !== win.webContents.mainFrame || !request.videoRequested || request.audioRequested ||
      !mayUse('screen') || !selected || selected.expires < Date.now()) return respond({})
    respond({ video: selected.source })
  })
  const captureChoices = () => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
  let localService: ReturnType<typeof startRoomServer> | null = null
  let localServiceUrl = ''
  let startingLocal: Promise<{ url: string }> | null = null
  handle('room:localService', () => {
    if (localService) return { url: localServiceUrl }
    if (startingLocal) return startingLocal
    startingLocal = new Promise<{ url: string }>((resolve, reject) => {
      const service = startRoomServer({ host: '127.0.0.1', port: headless ? 0 : 7926, file: path.join(userData, 'local-room-friends.json') })
      service.server.once('error', (err) => {
        localService = null
        reject(Error('Could not start the local room service. ' + err.message))
      })
      service.server.once('listening', () => {
        const address = service.server.address()
        if (!address || typeof address === 'string') return reject(Error('Room service address unavailable.'))
        localServiceUrl = 'ws://127.0.0.1:' + address.port
        localService = service
        resolve({ url: localServiceUrl })
      })
    }).finally(() => { startingLocal = null })
    return startingLocal
  })
  const hostedRoom = !headless && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'EvaniLive', 'GroupRoomService')
    : null
  const hostingHere = () => !!hostedRoom &&
    fs.existsSync(path.join(hostedRoom, 'service.url')) && fs.existsSync(path.join(hostedRoom, 'access.code'))
  handle('room:settings', () => ({ ...room.settings(), hostingHere: hostingHere() }))
  handle('room:state', () => room.state())
  handle('room:connect', (data) => room.connect(data))
  handle('room:connectHosted', (name: unknown) => {
    if (!hostedRoom || !hostingHere()) throw Error('A shared room service is not configured on this PC.')
    const url = fs.readFileSync(path.join(hostedRoom, 'service.url'), 'utf8').trim()
    if (!url.startsWith('wss://') || url.includes('#')) throw Error('Check the hosted room service address.')
    const access = fs.readFileSync(path.join(hostedRoom, 'access.code'), 'utf8').trim()
    room.connect({ url: url + '#' + access, name })
    return { url }
  })
  handle('room:disconnect', () => room.disconnect())
  handle('room:copyLink', () => {
    const link = room.link()
    if (!link.startsWith('wss://')) throw Error('Connect to a shared room service first.')
    clipboard.writeText(link)
  })
  handle('room:command', (command) => room.command(command))
  handle('room:allowMedia', (kind: unknown) => {
    if (kind !== 'camera' && kind !== 'microphone' || !mayUse(kind)) throw Error('This device is disabled for this room.')
    grants[kind] = Date.now() + 10_000
    return { ok: true }
  })
  handle('room:screens', async () => {
    if (!mayUse('screen')) throw Error('Screen sharing is disabled for this room.')
    return (await captureChoices()).filter((source) => source.name !== win.getTitle()).map(({ id, name }) => ({ id, name }))
  })
  handle('room:chooseDisplay', async (id) => {
    if (!mayUse('screen') || typeof id !== 'string') throw Error('Screen sharing is disabled for this room.')
    const source = (await captureChoices()).find((item) => item.id === id && item.name !== win.getTitle())
    if (!source) throw Error('This screen or window is no longer available.')
    selectedDisplay = { source, expires: Date.now() + 10_000 }
    return { ok: true }
  })
  handle('room:goLive', (id, preview) => askGroupGoLive(project, roomId.parse(id), preview))
  handle('room:fileAccept', files.accept)
  handle('room:fileChunk', files.chunk)
  handle('room:fileFinish', files.finish)
  handle('room:fileCancel', files.cancel)
  ipcMain.on('room:program', (event, kind, data) => {
    if (!win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      writeRoomProgram(kind, data)
  })
  win.webContents.on('render-process-gone', () => { if (activeGroup) groupConnectionLost(activeGroup) })
  win.webContents.on('render-process-gone', producerDisconnected)
  win.webContents.on('unresponsive', producerDisconnected)
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      endPlanning()
      producerDisconnected()
    }
  })
  app.on('before-quit', () => { files.close(); room.disconnect(); localService?.close() })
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
  segmentWindow.close()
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
