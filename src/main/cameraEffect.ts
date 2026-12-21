import { BrowserWindow, MessageChannelMain } from 'electron'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import type { CamSettings } from '../shared/phoneCam'
import { createCameraQueue, createEffectClipClock, createJpegReader } from './cameraEffectCore'

// The first child owns the camera. The optional writer receives the masked
// frames. Director's private alternate camera needs no writer or on-air relay.
export function connectCameraEffect(
  camera: ChildProcess,
  writer: ChildProcess | null,
  settings: CamSettings,
  preview: (jpeg: Buffer) => void,
  onFailure: () => void,
  clip?: { seconds: number; onStart: () => void },
) {
  const dir = path.join(__dirname, 'camera')
  const win = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true,
    webPreferences: {
      preload: path.join(dir, 'camera-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, devTools: false,
    },
  })
  const { port1, port2 } = new MessageChannelMain()
  if (settings.background === 'replace' && settings.backgroundVideo) win.webContents.setAudioMuted(true)
  let closed = false
  let ready = false
  let awaitingFrame = false
  const clock = writer && clip && createEffectClipClock(clip.seconds, frame => writer.stdin!.write(frame))
  let ticker: NodeJS.Timeout | undefined
  let complete = false
  function record() {
    if (!clock || closed || complete || !writer?.stdin || writer.stdin.writableNeedDrain) return
    const state = clock.tick(performance.now())
    if (state === 'stalled') return failed()
    if (state === 'done') {
      complete = true
      clearInterval(ticker)
      writer.stdin.end()
    }
  }
  const queue = createCameraQueue((jpeg) => {
    awaitingFrame = true
    // Copy only the JPEG. A Buffer slice can share unrelated data with the rest of the pipe read.
    try {
      port1.postMessage(Uint8Array.from(jpeg))
    } catch {
      failed()
    }
  })
  function close() {
    if (closed) return
    closed = true
    clearInterval(ticker)
    queue.close()
    port1.close()
    if (!win.isDestroyed()) win.destroy()
    if (writer && !writer.killed && writer.exitCode === null) writer.kill()
  }
  function failed() {
    if (closed) return
    close()
    if (!camera.killed && camera.exitCode === null) {
      onFailure()
      camera.kill()
    }
  }
  camera.once('exit', close)
  camera.once('error', close)
  writer?.once('exit', () => complete ? close() : failed())
  writer?.once('error', failed)
  writer?.stdin?.on('error', failed)
  win.once('closed', failed)
  port1.once('close', failed)
  win.webContents.once('render-process-gone', failed)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  camera.stdout?.on('data', createJpegReader(queue.push))
  port1.on('message', ({ data }) => {
    if (closed) return
    if (!ready && data === 'ready') {
      ready = true
      queue.ready()
      return
    }
    if (!awaitingFrame || !(data instanceof ArrayBuffer) || data.byteLength > 4 << 20) return failed()
    awaitingFrame = false
    const jpeg = Buffer.from(data)
    if (jpeg.length < 4 || jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return failed()
    preview(jpeg)
    if (!writer) return queue.ready()
    if (!writer.stdin) return failed()
    if (clock && clip) {
      clock.picture(jpeg, performance.now())
      if (!ticker) {
        clip.onStart()
        ticker = setInterval(record, 10)
        record()
      }
      if (!complete) queue.ready()
      return
    }
    if (writer.stdin.write(jpeg)) queue.ready()
    else writer.stdin.once('drain', queue.ready)
  })
  port1.start()
  void win.loadFile(path.join(dir, 'camera.html')).then(() => {
    if (closed) return
    win.webContents.postMessage('evani:camera-port', null, [port2])
    port1.postMessage({
      background: settings.background,
      backgroundImage: settings.background === 'replace' ? settings.backgroundImage : undefined,
      backgroundVideo: settings.background === 'replace' ? settings.backgroundVideo : undefined,
    })
  }).catch(failed)
}
