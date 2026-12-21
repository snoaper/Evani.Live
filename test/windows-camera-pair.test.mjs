import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { build } from 'esbuild'

// Only fake devices and child processes. Exercise the real claims, layout,
// camera-specific effect path and shutdown, with no Electron or hardware.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/main/phoneCam'
    export * from './src/shared/phoneCam'
    export { openPreview } from './src/renderer/src/phoneCamPreview'
  ` },
  bundle: true, platform: 'node', write: false, packages: 'external',
  define: { 'process.env.VIBEDECK_HEADLESS': '"0"' },
  plugins: [{
    name: 'fake-effects',
    setup(b) {
      b.onResolve({ filter: /^\.\/cameraEffect$/ }, () => ({ path: 'cameraEffect', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `
        export const connectCameraEffect = (camera, writer, settings) => {
          writer.effect = settings.background
          camera.once('exit', () => writer.kill())
          writer.once('exit', () => camera.kill())
        }
        export function createCameraEffect() { throw new Error('Already processed') }
      ` }))
    },
  }],
})
const require = createRequire(import.meta.url)
const module = { exports: {} }
new Function('module', 'require', bundle.outputFiles[0].text)(module, name => name === 'electron' ? {} : require(name))
const cam = module.exports
const primary = cam.webcamSourceId('Face')
const secondary = cam.webcamSourceId('Desk')
const options = { width: 8, height: 2, output: 'relay', settings: cam.cleanCamSettings({}) }
const frame = value => Buffer.alloc(12, value)

async function setup(t, failedIndex = -1) {
  const procs = []
  cam.initPhoneCam({ ffmpeg: () => 'fake', emit() {} })
  cam.setWebcamListForTest({ list: async () => '[dshow] "Face" (video)\n[dshow] "Desk" (video)\nImmediate exit requested', switches: async () => ({}) })
  await cam.scanWebcamsForTest()
  cam.setCaptureSpawnForTest((file, args) => {
    if (failedIndex === procs.length) throw Error('Cannot start')
    const p = Object.assign(new EventEmitter(), {
      args, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null, killed: false,
      kill() {
        if (this.killed) return
        this.killed = true
        this.signalCode = 'SIGTERM'
        this.emit('exit', null)
      },
    })
    procs.push(p)
    return p
  })
  t.after(() => cam.stopPhoneCam())
  return procs
}

test('two available distinct webcams are required and no audio input is opened', async t => {
  const procs = await setup(t)
  for (const id of [primary, cam.webcamSourceId('Missing'), 'phone:test:0', null]) {
    assert.equal(cam.cameraPairCapture(primary, id, options), null)
  }
  assert.equal(procs.length, 0)
  const pair = cam.cameraPairCapture(primary, secondary, options)
  const [a, b, mixer] = procs
  assert.equal(pair.proc, mixer)
  assert.ok(a.args.includes('video=Face'))
  assert.ok(b.args.includes('video=Desk'))
  for (const p of [a, b]) {
    assert.equal(p.args.at(-1), 'pipe:1')
    assert.match(p.args[p.args.indexOf('-vf') + 1], /crop=.*scale=4:2.*format=nv12/)
    assert.doesNotMatch(p.args.join(' '), /audio=|relay/)
  }
  a.stdout.write(frame(1))
  a.stdout.write(frame(2))
  b.stdout.write(frame(3).subarray(0, 7))
  await tick()
  assert.equal(mixer.stdin.read(), null)
  b.stdout.write(frame(3).subarray(7))
  await tick()
  assert.deepEqual(mixer.stdin.read(), Buffer.concat([frame(2), frame(3)]))
  pair.stop()
  pair.stop()
  assert.ok(procs.every(p => p.killed))
})

test('independent backgrounds only route processed tiles, and failure releases both cameras', async t => {
  const procs = await setup(t)
  const settings = { ...options.settings, backgroundLibrary: {
    cameras: { [primary]: 0, [secondary]: 1 },
    styles: [{ background: 'blur' }, { background: 'replace', backgroundVideo: 'a'.repeat(32) + '.mp4' }],
  } }
  cam.cameraPairCapture(primary, secondary, { ...options, settings })
  const [a, left, b, right, mixer] = procs
  assert.equal(left.effect, 'blur')
  assert.equal(right.effect, 'replace')
  a.stdout.write(frame(1))
  b.stdout.write(frame(2))
  await tick()
  assert.equal(mixer.stdin.read(), null)
  left.stdout.write(frame(3))
  right.stdout.write(frame(4))
  await tick()
  assert.deepEqual(mixer.stdin.read(), Buffer.concat([frame(3), frame(4)]))
  right.kill()
  assert.ok(procs.every(p => p.killed))
})

test('second-camera startup failure releases the first camera without opening the mixer', async t => {
  const procs = await setup(t, 1)
  assert.equal(cam.cameraPairCapture(primary, secondary, options), null)
  assert.equal(procs.length, 1)
  assert.ok(procs[0].killed)
})

test('the loss of either input or the output releases all three workers', async t => {
  const procs = await setup(t)
  for (let i = 0; i < 3; i++) {
    cam.cameraPairCapture(primary, secondary, options)
    procs.at(-3 + i).kill()
    assert.ok(procs.every(p => p.killed))
  }
})

test('stalled webcam after the first pair closes both devices and the relay', async t => {
  const procs = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  cam.cameraPairCapture(primary, secondary, options)
  procs[0].stdout.write(frame(1))
  procs[1].stdout.write(frame(2))
  await tick()
  t.mock.timers.tick(1000)
  assert.ok(procs.every(p => !p.killed))
  procs[0].stdout.write(frame(3))
  await tick()
  t.mock.timers.tick(1100)
  assert.ok(procs.every(p => p.killed))
})

test('a stalled mixer drops superseded pairs and releases its cameras on timeout', async t => {
  const procs = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { proc } = cam.cameraPairCapture(primary, secondary, options)
  let blocked = true
  Object.defineProperty(proc.stdin, 'writableNeedDrain', { get: () => blocked })
  for (const n of [10, 20]) {
    procs[0].stdout.write(frame(n))
    procs[1].stdout.write(frame(n + 1))
    await tick()
  }
  assert.equal(proc.stdin.read(), null)
  blocked = false
  proc.stdin.emit('drain')
  assert.deepEqual(proc.stdin.read(), Buffer.concat([frame(20), frame(21)]))
  blocked = true
  procs[0].stdout.write(frame(30))
  procs[1].stdout.write(frame(31))
  await tick()
  t.mock.timers.tick(2100)
  assert.ok(procs.every(p => p.killed))
})

test('off-air preview stops the second camera on deselection and hands both over to live', async t => {
  const procs = await setup(t)
  cam.previewCamera(primary, options.settings, true, secondary)
  await tick()
  assert.equal(procs.length, 2)
  cam.previewCamera(primary, options.settings, true)
  await tick()
  assert.ok(!procs[0].killed && procs[1].killed)
  cam.previewCamera(primary, options.settings, true, secondary)
  await tick()
  cam.previewCamera(primary, options.settings, true, secondary, true)
  await tick()
  cam.cameraPairCapture(primary, secondary, options)
  assert.ok(procs.slice(0, 3).every(p => p.killed))
  assert.equal(procs.length, 6)
  procs.at(-1).kill()
  assert.equal(procs.length, 6)
  assert.ok(procs.every(p => p.killed))
  cam.previewCamera(primary, options.settings, true, secondary, false)
  await tick()
  assert.equal(procs.length, 8)
  cam.previewCamera(null, options.settings, false)
  assert.ok(procs.every(p => p.killed))
})

test('preview sockets separate both raw feeds and only split the mixed frame for a pair', async t => {
  const sockets = [], crops = []
  const ws = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor() { sockets.push(this) }
    close() {}
  }
  globalThis.createImageBitmap = async (_blob, ...args) => {
    crops.push(args)
    return { width: 320, height: 360, close() {} }
  }
  t.after(() => { globalThis.WebSocket = ws; delete globalThis.createImageBitmap })
  for (const opts of [{ pair: true }, { pair: true, secondary: true }, {}]) {
    const h = cam.openPreview('local', { getContext: () => ({ drawImage() {} }) }, () => {}, () => {}, opts)
    t.after(h.close)
  }
  for (const [type, expected] of [[3, [[], []]], [7, [[]]], [8, [[0, 0, 320, 360], [320, 0, 320, 360]]]]) {
    for (const s of sockets) s.onmessage({ data: new Uint8Array([type, 0xff, 0xd8]).buffer })
    await tick()
    assert.deepEqual(crops.splice(0), expected)
  }
})

test('synthetic FFmpeg builds two equal NV12 halves and a live JPEG monitor', { skip: !process.env.EVANI_TEST_FFMPEG }, async t => {
  const procs = await setup(t)
  const dir = mkdtempSync(join(tmpdir(), 'evani-pair-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const small = cam.cameraPairCapture(primary, secondary, options)
  const args = procs[0].args
  const tile = spawnSync(process.env.EVANI_TEST_FFMPEG, [
    '-f', 'rawvideo', '-pix_fmt', 'nv12', '-video_size', '16x2', '-i', 'pipe:0', ...args.slice(args.indexOf('-vf')),
  ], { input: Buffer.from(Array.from({ length: 48 }, (_, i) => i)), timeout: 10000 })
  assert.equal(tile.status, 0, tile.stderr.toString())
  // The center four pixels of each row survive the cover crop, including UV.
  assert.deepEqual([...tile.stdout], [6, 7, 8, 9, 22, 23, 24, 25, 38, 39, 40, 41])
  small.stop()
  for (const [width, height] of [[1920, 1080], [854, 480]]) {
    const output = join(dir, 'air.raw')
    const pair = cam.cameraPairCapture(primary, secondary, { ...options, width, height, output })
    const half = Math.ceil(width / 4) * 2
    const input = Buffer.concat([Buffer.alloc(half * height * 1.5, 37), Buffer.alloc(half * height * 1.5, 211)])
    const result = spawnSync(process.env.EVANI_TEST_FFMPEG, procs.at(-1).args, {
      input: Buffer.concat(Array(6).fill(input)), timeout: 10000,
    })
    assert.equal(result.status, 0, result.stderr.toString())
    assert.match(result.stdout.toString('latin1'), /image\/jpeg/i)
    const raw = readFileSync(output)
    assert.equal(raw.length, width * height * 1.5 * 6)
    for (const y of [0, height - 1, height, height * 1.5 - 1]) {
      const row = raw.subarray(width * y, width * (y + 1))
      assert.deepEqual(row.subarray(0, half), Buffer.alloc(half, 37))
      assert.deepEqual(row.subarray(half), Buffer.alloc(width - half, 211))
    }
    pair.stop()
  }
})
