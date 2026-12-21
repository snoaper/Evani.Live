import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as flush } from 'node:timers/promises'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './src/main/windowsDirectorFeeds'
      export { webcamSourceId, DEFAULT_CAM_SETTINGS } from './src/shared/phoneCam'
    `,
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{
    name: 'no-electron',
    setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export class BrowserWindow { constructor() {throw Error("No devices in this test")} }; export class MessageChannelMain {}'
      }))
    },
  }],
})
const { DirectorFeeds, directorGrabArgs, webcamSourceId, DEFAULT_CAM_SETTINGS } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

const jpeg = Buffer.from([255, 216, 255, 217])
const picture = 'data:image/jpeg;base64,' + jpeg.toString('base64')
const packet = Buffer.concat([Buffer.from('--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 4\r\n\r\n'), jpeg])
const webcam = { id: webcamSourceId('Camera A'), slot: 1, kind: 'camera' }
const phone = { id: 'phone:someid:1', slot: 2, kind: 'camera' }
const monitor = { id: 'screen:456', slot: 1, kind: 'screen', screen: { kind: 'monitor', handle: '456', cropRight: 280 } }
const windowSource = { id: 'window:9', slot: 2, kind: 'screen', screen: { kind: 'window', handle: '9' } }
const cameraRelay = { pout: 'evani-live-cout-5-abc', masks: [], crop: { w: 480, h: 270 } }
const screenRelay = { pout: 'evani-live-sout-5-abc', masks: [{ x: 90, y: 30, w: 60, h: 40 }] }

function session(t, sources) {
  const calls = [], captures = [], effects = []
  const s = {
    enabled: true,
    input: {
      cam: { ...DEFAULT_CAM_SETTINGS }, ffmpeg: 'mock',
      validateScreen: async () => true,
      sources: structuredClone(sources),
      rpc: { ask: async (...args) => { calls.push(args); return picture } },
    },
  }
  const feeds = new DirectorFeeds(() => s.enabled ? s.input : null, {
    open(file, args) {
      assert.equal(file, 'mock')
      const proc = Object.assign(new EventEmitter(), {
        args, stdout: new PassThrough(), exitCode: null, signalCode: null, killed: false,
        kill() {
          this.killed = true
          if (!this.defer) this.finish()
        },
        finish() { this.signalCode = 'SIGTERM'; this.emit('exit') },
      })
      captures.push(proc)
      return proc
    },
    async effect(proc, settings, accept, fail) { effects.push({proc, settings, accept, fail}) },
  })
  t.after(() => feeds.stop())
  return { feeds, captures, effects, calls, state:s, ids:sources.map(x => x.id) }
}

test('private capture requires a requested and approved device, and does not open USB phones or a second microphone', async t => {
  const { feeds, captures, state } = session(t, [webcam, phone, monitor, windowSource])
  assert.deepEqual(await feeds.sample([phone.id, 'window:8']), [])
  assert.equal(captures.length, 0)
  const ids = [webcam.id, monitor.id, windowSource.id]
  assert.deepEqual(await feeds.sample(ids), [])
  assert.equal(captures.length, 3)
  for (const proc of captures) {
    assert.ok(proc.args.includes('-an'))
    assert.equal(proc.args.at(-1), 'pipe:1')
    assert.doesNotMatch(proc.args.join(' '), /audio=|microphone|wasapi|https?:|tcp:/i)
    proc.stdout.write(packet)
  }
  assert.ok(captures[0].args.includes('video=Camera A'))
  assert.match(captures[1].args.join(' '), /gfxcapture=hmonitor=456.*crop_right=280:width=640/)
  assert.match(captures[2].args.join(' '), /gfxcapture=hwnd=9/)
  assert.deepEqual(await feeds.sample(ids), [
    { kind:'camera', slot:1, data:picture },
    { kind:'screen', slot:1, data:picture },
    { kind:'screen', slot:2, data:picture },
  ])
  state.enabled = false
  assert.deepEqual(await feeds.sample(ids), [])
  assert.ok(captures.every(proc => proc.killed))
})

test('incomplete crops, mismatched handles, duplicate slots, injected audio and unavailable program feeds stay closed', async t => {
  for (const bad of [
    { ...monitor, screen:undefined },
    { ...monitor, id:'screen:123' },
    { ...monitor, screen:{ ...monitor.screen, cropRight:NaN } },
    { ...monitor, screen:{ ...monitor.screen, cropRight:0 } },
    { ...webcam, id:webcamSourceId('Demo:audio=Sneak') },
    { ...webcam, relay:null },
  ]) assert.equal(directorGrabArgs(bad, DEFAULT_CAM_SETTINGS), null)
  const { feeds, captures, ids } = session(t, [webcam, { ...phone, slot:1 }])
  assert.deepEqual(await feeds.sample(ids), [])
  assert.equal(captures.length, 0)
})

test('on-air cameras and screens reuse the masked program relays without opening a device', async t => {
  const { feeds, captures, calls, ids, state } = session(t, [{ ...webcam, relay:cameraRelay }, { ...monitor, relay:screenRelay }])
  assert.deepEqual(await feeds.sample(ids), [{ kind:'camera', slot:1, data:picture }, { kind:'screen', slot:1, data:picture }])
  assert.equal(captures.length, 0)
  assert.deepEqual(calls, [
    ['producerFrame', { pout:cameraRelay.pout, masks:[], cw:480, ch:270 }, 1000],
    ['producerFrame', { pout:screenRelay.pout, masks:[90,30,61,41] }, 1000],
  ])
  state.input.sources[0].relay.crop.w = 0
  state.input.sources[1].relay.pout = cameraRelay.pout
  assert.deepEqual(await feeds.sample(ids), [])
  assert.equal(captures.length, 0)
})

test('a recycled handle, missing verifier or consent loss during a screen check never opens a capture', async t => {
  const { feeds, ids, state, captures } = session(t, [windowSource])
  state.input.validateScreen = undefined
  await feeds.sample(ids)
  state.input.validateScreen = async () => false
  await feeds.sample(ids)
  state.input.validateScreen = async () => {
    state.enabled = false
    return true
  }
  await feeds.sample(ids)
  assert.equal(captures.length, 0)
})

test('revoking a slot or changing a mask before a relay reply arrives suppresses stale images', async t => {
  const { feeds, ids, state } = session(t, [{ ...monitor, relay:screenRelay }])
  for (const invalidate of [() => state.input.sources[0].relay.masks[0].x++, () => feeds.stop(), () => { state.enabled = false }]) {
    const { promise, resolve } = Promise.withResolvers()
    state.input.rpc.ask = () => promise
    const sample = feeds.sample(ids)
    invalidate()
    resolve(picture)
    assert.deepEqual(await sample, [])
  }
})

test('a live cut waits for the private webcam to close and ignores trailing pictures and retries', async t => {
  const { feeds, captures, ids, state } = session(t, [webcam])
  await feeds.sample(ids)
  const proc = captures[0]
  proc.defer = true
  let released = false
  const departure = feeds.release(webcam.id).then(() => { released = true })
  await flush()
  assert.ok(proc.killed)
  assert.equal(released, false)
  proc.stdout.write(packet)
  assert.deepEqual(await feeds.sample(ids), [])
  proc.finish()
  await departure
  assert.equal(released, true)
  assert.deepEqual(await feeds.sample(ids), [])
  assert.equal(captures.length, 1)
  state.input.sources[0].relay = cameraRelay
  assert.deepEqual(await feeds.sample(ids), [{ kind:'camera', slot:1, data:picture }])
})

test('a manual override waits for all private grabs to leave DirectShow', async t => {
  const { feeds, captures, ids } = session(t, [webcam, { ...webcam, id:webcamSourceId('Camera B'), slot:2 }])
  await feeds.sample(ids)
  for (const proc of captures) proc.defer = true
  feeds.stop()
  let done = false
  const exiting = feeds.idle().then(() => { done = true })
  captures[0].finish()
  await flush()
  assert.equal(done, false)
  captures[1].finish()
  await exiting
  assert.ok(captures.every(proc => proc.killed))
})

test('background-enabled alternate cameras publish only composited frames and never fall back to raw', async t => {
  const { feeds, captures, effects, state, ids } = session(t, [webcam])
  state.input.cam.background = 'blur'
  await feeds.sample(ids)
  assert.equal(effects.length, 1)
  captures[0].stdout.write(packet)
  assert.deepEqual(await feeds.sample(ids), [])
  effects[0].accept(jpeg)
  assert.deepEqual(await feeds.sample(ids), [{ kind:'camera', slot:1, data:picture }])
  effects[0].fail()
  assert.ok(captures[0].killed)
  effects[0].accept(jpeg)
  assert.deepEqual(await feeds.sample(ids), [])
  assert.equal(captures.length, 1)
})

test('private feeds expire on loss of sampling, and a changed Dynamic crop drops the old frame', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const { feeds, ids, state, captures } = session(t, [monitor])
  await feeds.sample(ids)
  captures[0].stdout.write(packet)
  state.input.sources[0].screen.cropRight = 360
  assert.deepEqual(await feeds.sample(ids), [])
  assert.ok(captures[0].killed)
  await feeds.sample(ids)
  assert.match(captures[1].args.join(' '), /crop_right=360/)
  now = 5000
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.ok(captures[1].killed)
})

test('native smoothed camera relay can sample a cropped spot but never disconnected frames', {
  skip: process.platform !== 'win32', timeout: 60000,
}, async t => {
  // Synthetic RGBA in the real Windows picture relay, without a camera or microphone.
  const { spawn } = await import('node:child_process')
  const { connect } = await import('node:net')
  const { once } = await import('node:events')
  const { createInterface } = await import('node:readline')
  const { setTimeout: wait } = await import('node:timers/promises')
  const helper = await build({ entryPoints:['src/main/liveHelperCore.ts'], platform:'node', format:'esm', bundle:true, write:false })
  const { helperSpawnArgs, newGroup, newPipeName } = await import('data:text/javascript;base64,' + Buffer.from(helper.outputFiles[0].contents).toString('base64'))
  const { file, args, env } = helperSpawnArgs()
  const proc = spawn(file, args, { windowsHide:true, env:{ ...process.env, ...env } })
  const lines = createInterface({ input:proc.stdout })[Symbol.asyncIterator]()
  const next = async () => JSON.parse((await lines.next()).value)
  const sockets = []
  t.after(() => {
    sockets.forEach(s => s.destroy())
    proc.kill()
  })
  assert.equal((await next()).ready, true)
  let id = 0
  async function ask(op, fields) {
    proc.stdin.write(JSON.stringify({ id:++id, op, ...fields }) + '\n')
    const answer = await next()
    assert.equal(answer.ok, true, answer.error)
    return answer.result
  }
  const pout = newPipeName('cout')
  const relay = await ask('videoStart', { group:newGroup(), pin:newPipeName('cin'), pout, width:64, height:48, format:'rgba', smooth:3, fps:30 })
  const open = async path => {
    const socket = connect(path)
    sockets.push(socket)
    await once(socket, 'connect')
    socket.on('error', () => {})
    return socket
  }
  const source = await open(relay.in)
  const sink = await open(relay.out)
  sink.resume()
  const sample = () => ask('producerFrame', { pout, masks:[], cw:32, ch:18 })
  assert.equal(await sample(), null)
  source.write(Buffer.alloc(64 * 48 * 4 * 3, 255))
  let frame
  for (let i=0; i<30 && !frame; i++) {
    await wait(50)
    frame = await sample()
  }
  assert.match(frame, /^data:image\/jpeg;base64,\/9j\//)
  assert.equal(await ask('producerFrame', {pout, masks:[], cw:80, ch:18}), null)
  source.destroy()
  for (let i=0; i<30 && await sample(); i++) await wait(50)
  assert.equal(await sample(), null)
})

test('alternate cameras use only their own styles and discard unfiltered frames when protection changes', async t => {
  const b = { id: webcamSourceId('Camera B'), slot:2, kind:'camera' }
  const {feeds,captures,effects,state,ids} = session(t,[webcam,b])
  const video = 'a'.repeat(32)+'.mp4'
  const first = state.input.cam.backgroundLibrary = {
    styles:[{background:'replace', backgroundVideo:video}], cameras:{[b.id]:0}, templates:[],
  }
  await feeds.sample(ids)
  assert.equal(effects.length,1)
  assert.equal(effects[0].proc,captures[1])
  assert.equal(effects[0].settings.backgroundVideo,video)
  assert.equal(effects[0].settings.backgroundLibrary,undefined)
  captures[0].stdout.write(packet)
  captures[1].stdout.write(packet)
  assert.deepEqual(await feeds.sample(ids),[{kind:'camera',slot:1,data:picture}])
  state.input.cam.backgroundLibrary = {
    ...first, styles:[...first.styles,{background:'blur'}], cameras:{[b.id]:0,[webcam.id]:1},
  }
  assert.deepEqual(await feeds.sample(ids),[])
  assert.equal(captures[0].killed,true)
  assert.equal(captures[1].killed,false)
  await feeds.sample(ids)
  assert.equal(effects.length,2)
  assert.equal(effects[1].settings.background,'blur')
  captures[0].stdout.write(packet)
  captures[2].stdout.write(packet)
  assert.deepEqual(await feeds.sample(ids),[])
  effects[0].accept(jpeg)
  assert.deepEqual(await feeds.sample(ids),[{kind:'camera',slot:2,data:picture}])
})
