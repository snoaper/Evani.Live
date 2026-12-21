import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'

const dir = mkdtempSync(join(tmpdir(), 'evani-camera-'))
const outfile = join(dir, 'camera.cjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './src/shared/phoneCam'
      export { cleanLiveSettings, withComputer, computerPartOf } from './src/shared/liveStream'
      export { webcamCaptureArgs, phoneCaptureArgs, testRecordArgs } from './src/main/phoneCamCore'
      export * from './src/main/cameraEffectCore'
      export { writePersonAlpha } from './src/renderer/src/cameraEffect'
      export { connectCameraEffect } from './src/main/cameraEffect'
      export { channel } from 'electron'
    `,
  },
  bundle: true,
  platform: 'node',
  plugins: [{
    name: 'camera-test',
    setup(b) {
      b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: `
          import {EventEmitter} from 'node:events'
          export const channel = new EventEmitter()
          channel.transfers = []
          channel.postMessage = value => channel.transfers.push(value)
          channel.start = () => {}
          channel.close = () => channel.emit('close')
          export class MessageChannelMain { port1 = channel; port2 = {} }
          export class BrowserWindow extends EventEmitter {
            webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, postMessage() {} })
            async loadFile() {}
            isDestroyed() { return false }
            destroy() { this.emit('closed') }
          }
        `,
      }))
    },
  }],
  outfile,
})
const camera = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

const image = 'data:image/jpeg;base64,/9j/2Q=='
const settings = { background: 'replace', backgroundImage: image, turn: true }
const options = { name: 'Test webcam', width: 160, height: 100, fps: 30, turn: true, output: 'test-relay', codec: 'h264' }
const canvas = { width: 320, height: 180, crop: { zoom: 1, focusX: 0.5, focusY: 0.5, radius: 25 } }

test('camera effects default off, accept only bounded local pictures and survive other settings changes', () => {
  const clean = camera.cleanCamSettings
  const normal = clean({})
  assert.equal(camera.cameraEffectChanged(normal, clean({ background: 'off' })), false)
  const enabled = clean(settings)
  assert.equal(enabled.backgroundImage, image)
  assert.equal(camera.cameraEffectChanged(normal, enabled), true)
  assert.equal(camera.cameraEffectChanged(enabled, clean({ torch: true }, enabled)), false)
  assert.equal(clean({ torch: true }, enabled).backgroundImage, image)
  for (const invalid of ['https://example.com/camera.jpg', 'data:image/svg+xml;base64,/9j/2Q==', image + 'A'.repeat(1_000_000)]) {
    const safe = clean({ backgroundImage: invalid, background: 'replace' })
    assert.equal(safe.backgroundImage, undefined)
    assert.equal(safe.background, 'blur')
  }
  const old = camera.cleanLiveSettings({ cam: enabled })
  const removed = camera.cleanLiveSettings({ cam: { backgroundImage: '' } }, old)
  const another = camera.withComputer(old, camera.computerPartOf(removed))
  assert.equal(another.cam.background, 'blur')
  assert.ok(!another.cam.backgroundImage)
})

test('camera and phone use one masked path for the full picture and for the cropped overlay', () => {
  for (const args of [camera.webcamCaptureArgs, camera.phoneCaptureArgs]) {
    for (const spot of [null, canvas]) {
      const normal = args({ ...options, canvas: spot })
      assert.equal(camera.cameraEffectPlan(normal, {}), null)
      for (const background of ['blur', 'replace']) {
        const { capture, relay } = camera.cameraEffectPlan(normal, { ...settings, background })
        assert.equal(capture.at(-1), 'pipe:1')
        assert.ok(!capture.includes(options.output))
        assert.ok(![...capture, ...relay].join(' ').includes(image))
        assert.match(capture.join(' '), /hflip,vflip,scale/)
        assert.doesNotMatch(relay.join(' '), /hflip|dshow|h264/)
        assert.equal(relay.at(-1), options.output)
        assert.equal(relay[relay.indexOf('-pix_fmt') + 1], spot ? 'rgba' : 'nv12')
        assert.equal(relay[relay.indexOf('-vf') + 1], normal[normal.indexOf('-vf') + 1].replace('hflip,vflip,', ''))
      }
    }
  }
})

test('the confidence mask preserves the subject, feathers edges and suppresses background', () => {
  const alpha = new Uint8ClampedArray(20)
  camera.writePersonAlpha(new Float32Array([0, 0.25, 0.56, 1, NaN]), alpha)
  assert.deepEqual([...alpha.filter((_, i) => i % 4 === 3)], [0, 0, 128, 255, 0])
  assert.throws(() => camera.writePersonAlpha(new Float32Array(2), alpha))
})

test('a busy camera compositor uses only the newest complete frame, never a backlog', async () => {
  const frames = []
  const queue = camera.createCameraQueue((frame) => frames.push(frame.toString()))
  const feed = camera.createJpegReader(queue.push)
  const packet = (id) => Buffer.from('--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 1\r\n\r\n' + id + '\r\n')
  for (const byte of packet(1)) feed(Buffer.from([byte]))
  assert.deepEqual(frames, [])
  queue.ready()
  feed(Buffer.concat([packet(2), packet(3), packet(4)]))
  assert.deepEqual(frames, ['1'])
  queue.ready()
  await wait(60)
  assert.deepEqual(frames, ['1', '4'])
  queue.close()
  feed(packet(5))
  queue.ready()
  assert.deepEqual(frames, ['1', '4'])
})

test('only composited frames reach the stream and preview, and compositor failure stops the camera', async () => {
  const proc = () => Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), exitCode: null, killed: false, kill() { this.killed = true },
  })
  const source = proc(), writer = proc()
  const preview = []
  let failures = 0
  camera.connectCameraEffect(source, writer, settings, (frame) => preview.push(frame), () => failures++)
  await Promise.resolve()
  source.stdout.write(Buffer.from('--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 3\r\n\r\nraw'))
  const port = camera.channel
  assert.equal(port.transfers.length, 1)
  assert.equal(port.transfers[0].background, 'replace')
  port.emit('message', { data: 'ready' })
  assert.equal(Buffer.from(port.transfers[1]).toString(), 'raw')
  assert.equal(writer.stdin.read(), null)
  assert.deepEqual(preview, [])
  const processed = new Uint8Array([255, 216, 1, 2, 255, 217])
  port.emit('message', { data: processed.buffer })
  assert.deepEqual(writer.stdin.read(), Buffer.from(processed))
  assert.deepEqual(preview, [Buffer.from(processed)])
  port.emit('message', { data: 'failed' })
  assert.ok(source.killed && writer.killed)
  assert.equal(failures, 1)
  assert.equal(writer.stdin.read(), null)
})

test('FFmpeg synthetic frames round-trip the effect pipes and retain the correct relay format', {
  skip: !process.env.EVANI_TEST_FFMPEG,
}, () => {
  const ffmpeg = (args, input) => {
    const r = spawnSync(process.env.EVANI_TEST_FFMPEG, args, { input, timeout: 10000, maxBuffer: 8 << 20 })
    assert.equal(r.status, 0, r.stderr?.toString())
    return r.stdout
  }
  for (const spot of [null, canvas]) {
    const args = camera.webcamCaptureArgs({ ...options, canvas: spot, output: 'pipe:1' })
    const { capture, relay } = camera.cameraEffectPlan(args, settings)
    const source = ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30', '-frames:v', '4']
    const mpjpeg = ffmpeg([...source, ...capture.slice(capture.indexOf('-vf'))])
    const frames = []
    const feed = camera.createJpegReader((frame) => frames.push(frame))
    for (let i = 0; i < mpjpeg.length; i += 73) feed(mpjpeg.subarray(i, i + 73))
    assert.equal(frames.length, 4)
    const buffer = ffmpeg(relay, Buffer.concat(frames))
    const bytes = spot ? spot.width * spot.height * 4 : options.width * options.height * 1.5
    assert.equal(buffer.length, 4 * bytes)
    if (spot) {
      assert.equal(buffer[3], 0)
      assert.equal(buffer[(spot.width * 50 + 80) * 4 + 3], 255)
      assert.equal(buffer[bytes - 1], 0)
    }
  }
})

test('test recordings keep a steady clock from the first processed frame and reject stale video', () => {
  const pictures = []
  const clock = camera.createEffectClipClock(1, (frame) => pictures.push(frame.toString()))
  assert.equal(clock.tick(2000), 'waiting')
  clock.picture(Buffer.from('a'), 3000)
  clock.tick(3000)
  clock.tick(3499)
  assert.equal(pictures.length, 15)
  clock.picture(Buffer.from('b'), 3500)
  assert.equal(clock.tick(3999), 'done')
  assert.equal(clock.tick(4999), 'done')
  assert.deepEqual(pictures, [...Array(15).fill('a'), ...Array(15).fill('b')])
  const stalled = camera.createEffectClipClock(5, () => true)
  stalled.picture(Buffer.alloc(1), 0)
  assert.equal(stalled.tick(2000), 'stalled')
})

test('the recorder accepts processed JPEGs exclusively and keeps the selected sound input', () => {
  for (const audio of [null, { kind: 'dshow', name: 'Test mic' }, { kind: 'pipe', rate: 48000, channels: 1, path: 'mic-pipe' }]) {
    const args = camera.testRecordArgs({ video: { kind: 'effect', encoder: ['-c:v', 'mpeg4'] }, audio, seconds: 5, output: 'clip.mp4' })
    assert.match(args.join(' '), /-f mjpeg -framerate 30 -i pipe:0/)
    assert.doesNotMatch(args.join(' '), /video=|copy|mpegts/)
    assert.equal(args.includes('1:a:0'), !!audio)
    if (audio) assert.ok(args.includes(audio.kind === 'pipe' ? audio.path : 'audio=' + audio.name))
  }
})

test('a synthetic test clip encodes the complete processed frame count with sound', {
  skip: !process.env.EVANI_TEST_FFMPEG,
}, (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'evani-camera-test-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const output = join(folder, 'clip.mp4')
  const run = (args, input) => {
    const r = spawnSync(process.env.EVANI_TEST_FFMPEG, args, { input, timeout: 10000, maxBuffer: 8 << 20 })
    assert.equal(r.status, 0, r.stderr?.toString())
    return r.stdout
  }
  const mjpeg = run(['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30', '-frames:v', '90', '-f', 'mjpeg', 'pipe:1'])
  const args = camera.testRecordArgs({ video: { kind: 'effect', encoder: ['-c:v', 'mpeg4'] }, audio: { kind: 'dshow', name: 'Test mic' }, seconds: 3, output })
  args.splice(args.indexOf('-thread_queue_size'), args.indexOf('-map') - args.indexOf('-thread_queue_size'), '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000')
  run(args, mjpeg)
  const frames = run(['-loglevel', 'error', '-i', output, '-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1'])
  const audio = run(['-loglevel', 'error', '-i', output, '-map', '0:a:0', '-f', 's16le', '-ar', '48000', '-ac', '1', 'pipe:1'])
  assert.equal(frames.length, 90 * 160 * 90 * 1.5)
  assert.ok(Math.abs(audio.length / (48000 * 2) - 3) < 0.05)
})
