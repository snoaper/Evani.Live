import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

test(
  'four Chromium peers deliver cameras, screen switching and an accepted file over WebRTC',
  { timeout: 50000 },
  async (t) => {
    const parent = path.resolve('.tmp')
    await fs.mkdir(parent, { recursive: true })
    const folder = await fs.mkdtemp(path.join(parent, 'group-render-'))
    const assets = path.join(folder, 'page')
    await fs.mkdir(assets)
    await Promise.all([
      build({
        stdin: {
          contents:
            "export { createRoomPeers } from './src/renderer/src/liveRoomPeers'; export { createRoomProgram } from './src/renderer/src/liveRoomProgram'",
          resolveDir: process.cwd(),
        },
        bundle: true,
        globalName: 'GroupTest',
        format: 'iife',
        outfile: path.join(assets, 'peers.js'),
      }),
      fs.writeFile(
        path.join(assets, 'index.html'),
        '<!doctype html><meta charset="utf-8"><script>window.studio = {}</script><script src="peers.js"></script>',
      ),
      fs.copyFile('src/renderer/public/live-music-tap.js', path.join(assets, 'live-music-tap.js')),
      fs.writeFile(
        path.join(folder, 'test.cjs'),
        `
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.setPath('userData', path.join(__dirname, 'userdata'))
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
  await win.loadFile(path.join(__dirname, 'page', 'index.html'))
  const result = await win.webContents.executeJavaScript(${JSON.stringify('(' + run.toString() + ')()')})
  console.log('GROUP-RESULT ' + JSON.stringify(result))
  app.exit(0)
}).catch((e) => { console.error(e); app.exit(1) })
`,
      ),
    ])
    const exe = path.resolve(process.env.EVANI_TEST_PLUGIN || 'plugins/evani-live', 'runtime', 'electron.exe')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const electron = spawn(exe, [path.join(folder, 'test.cjs')], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    t.after(() => {
      if (electron.exitCode == null) electron.kill()
    })
    let stdout = '',
      stderr = ''
    electron.stdout.setEncoding('utf8').on('data', (text) => {
      stdout += text
    })
    electron.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text
    })
    const [code] = await once(electron, 'close')
    assert.equal(code, 0, stderr + stdout)
    const result = JSON.parse(
      stdout
        .split('\n')
        .find((l) => l.startsWith('GROUP-RESULT '))
        ?.slice(13) ?? '{}',
    )
    assert.deepEqual(result, {
      cameraTracks: 12,
      screenTracks: 3,
      fileBytes: [3, 5, 8, 13],
      muteApplied: true,
      presenterSwitched: true,
      programVideo: true,
      programAudio: true,
    })
  },
)

async function run() {
  const ids = ['a', 'b', 'c', 'd']
  const room = {
    id: 'group',
    owner: 'a',
    screen: 'd',
    invites: [],
    broadcasting: false,
    members: ids.map((id) => ({
      id,
      name: id,
      camera: true,
      microphone: true,
      sharing: id === 'c' || id === 'd',
      muted: false,
      permissions: { camera: true, microphone: true, screen: true, files: true },
    })),
  }
  const peers = new Map()
  const streams = []
  const errors = []
  let programVideo = false
  let programAudio = false
  window.studio.roomProgram = (kind, bytes) => {
    if (kind === 'video' && new Uint8Array(bytes)[0] === 255) programVideo = true
    if (kind === 'audio' && new Float32Array(bytes).some((n) => Math.abs(n) > 0.001)) programAudio = true
  }
  const connections = []
  const OriginalPeer = RTCPeerConnection
  globalThis.RTCPeerConnection = class extends OriginalPeer {
    constructor(options) {
      super(options)
      connections.push(this)
    }
  }
  function videoTrack(color) {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(10)
    const timer = setInterval(() => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 160, 90)
    }, 100)
    streams.push(() => {
      clearInterval(timer)
      stream.getTracks().forEach((t) => t.stop())
    })
    return stream.getVideoTracks()[0]
  }
  let offered = false
  let accepted = false
  let fileBytes
  const ctx = new AudioContext()
  await ctx.resume()
  const tone = ctx.createOscillator()
  const mic = ctx.createMediaStreamDestination()
  tone.connect(mic)
  tone.start()
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  async function until(predicate, what) {
    for (let i = 0; i < 160; i++) {
      if (predicate()) return
      await delay(65)
    }
    throw Error(what + ' ' + errors.join(', '))
  }
  try {
    for (const id of ids) {
      peers.set(
        id,
        GroupTest.createRoomPeers({
          signal: (_room, target, info) =>
            Promise.resolve()
              .then(() => peers.get(target).signal(_room, id, info))
              .catch((err) => errors.push(err.message)),
          changed: () => undefined,
          lost: () => undefined,
          status: (text) => errors.push(text),
          file: (from, data) => {
            if (id === 'd' && from === 'a' && data === 'offer') {
              offered = true
              return
            }
            if (id === 'a' && from === 'd' && data === 'accept') {
              accepted = true
              peers
                .get(id)
                .channel(from)
                .send(new Uint8Array([3, 5, 8, 13]))
              return
            }
            if (id === 'd' && from === 'a' && data instanceof ArrayBuffer) {
              if (!offered || !accepted) throw Error('File bytes arrived before acceptance')
              fileBytes = [...new Uint8Array(data)]
            }
          },
        }),
      )
    }
    for (const [id, peer] of peers) peer.sync({ room, profile: { id, name: id } })
    for (const [id, peer] of peers)
      await peer.setTracks({
        camera: videoTrack('#862ffe'),
        microphone: mic.stream.getAudioTracks()[0],
        ...(id === 'd' ? { screen: videoTrack('#ed3333') } : id === 'c' ? { screen: videoTrack('#33e845') } : {}),
      })
    await until(
      () =>
        ids.every((id) => ids.filter((x) => x !== id).every((x) => peers.get(id).channel(x)?.readyState === 'open')),
      'Mesh failed',
    )
    await until(
      () =>
        ids.every((id) => ids.filter((x) => x !== id).every((x) => peers.get(id).tracks(x).camera?.muted === false)),
      'Camera tracks did not arrive',
    )
    await until(
      () => ['a', 'b', 'c'].every((id) => peers.get(id).tracks('d').screen?.muted === false),
      'Screen track did not arrive',
    )
    await until(() => peers.get('c').tracks('b').microphone?.muted === false, 'Microphone track did not arrive')
    const picture = GroupTest.createRoomProgram((id, kind) =>
      id === 'a' && kind === 'microphone' ? mic.stream.getAudioTracks()[0] : peers.get('a').tracks(id)[kind],
    )
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    const pixel = () => canvas.getContext('2d').getImageData(240, 85, 1, 1).data
    picture.sync({ room, profile: { id: 'a', name: 'Owner' } })
    await until(() => {
      picture.draw(canvas)
      const p = pixel()
      return p[0] > 170 && p[1] < 130
    }, 'First screen did not reach the canvas')
    room.screen = 'c'
    picture.sync({ room, profile: { id: 'a', name: 'Owner' } })
    await until(() => {
      picture.draw(canvas)
      const p = pixel()
      return p[1] > 170 && p[0] < 130
    }, 'Selecting the second screen did not change the canvas')
    await picture.enableAudio()
    picture.publish(true)
    picture.frame(canvas)
    await until(() => programAudio && programVideo, 'Program did not produce both video and PCM')
    picture.closeAudio()
    peers.get('a').channel('d').send('offer')
    await until(() => offered, 'Offer did not arrive')
    if (fileBytes) throw Error('File bytes were sent before acceptance')
    peers.get('d').channel('a').send('accept')
    await until(() => fileBytes, 'Accepted file did not arrive')
    room.members[1].muted = true
    for (const [id, peer] of peers) peer.sync({ room, profile: { id, name: id } })
    // Verify that a mute stops the local WebRTC sender. The UI also gates audio
    // using the room state, since a remote mute event can lag behind.
    await delay(120)
    const muteApplied = connections
      .slice(3, 6)
      .every(
        (pc) => pc.getTransceivers()[1].sender.track === null && pc.getTransceivers()[0].sender.track?.kind === 'video',
      )
    return {
      cameraTracks: ids.flatMap((id) =>
        ids.filter((x) => x !== id && peers.get(id).tracks(x).camera?.readyState === 'live'),
      ).length,
      screenTracks: ['a', 'b', 'c'].filter((id) => peers.get(id).tracks('d').screen?.readyState === 'live').length,
      fileBytes,
      muteApplied,
      presenterSwitched: true,
      programVideo,
      programAudio,
    }
  } finally {
    for (const peer of peers.values()) peer.sync(null)
    for (const stop of streams) stop()
    await ctx.close()
  }
}
