import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['preview/DirectorSources.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
})
const { directorSession } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

class Track extends EventTarget {
  constructor(id, kind = 'video') {
    super()
    this.kind = kind
    this.id = id
    this.label = id
    this.enabled = true
    this.readyState = 'live'
    this.stopCount = 0
  }
  getSettings() {
    return { deviceId: this.id }
  }
  stop() {
    this.stopCount++
    this.readyState = 'ended'
  }
}
class Stream {
  constructor(tracks) {
    this.tracks = tracks
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video')
  }
  getTracks() {
    return this.tracks
  }
}
function screen(id) {
  return { id, name: 'Window ' + id, video: { srcObject: new Stream([new Track(id), new Track('system', 'audio')]) } }
}
function device(id) {
  return { kind: 'videoinput', deviceId: id, label: 'Camera ' + id }
}
function install(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => (previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]))
}
function fixture(t) {
  const studio = { srcObject: new Stream([new Track('desk')]) }
  const opened = []
  const acquire = t.mock.fn(async (options) => {
    const track = new Track(options.video.deviceId.exact)
    opened.push(track)
    return new Stream([track])
  })
  const videos = []
  const play = t.mock.fn(async () => {})
  install(t, 'navigator', { mediaDevices: { getUserMedia: acquire } })
  install(t, 'MediaStream', Stream)
  install(t, 'document', {
    createElement: (tag) => {
      assert.equal(tag, 'video')
      const video = { play, pause: t.mock.fn() }
      videos.push(video)
      return video
    },
  })
  const changed = t.mock.fn()
  const session = directorSession(changed)
  t.after(session.reset)
  const lookup = (key) => session.options.find((o) => o.key === key)
  const select = (key, allow = true) => session.toggle(lookup(key), allow)
  const slots = () => session.feeds.map((f) => f.kind + f.slot)
  return { session, acquire, changed, studio, opened, videos, play, select, slots }
}

test('a studio camera and each Mac screen require independent approval, pinned to video only', async (t) => {
  const { session, studio, acquire, select, slots, videos, changed } = fixture(t)
  const window = screen('a')
  const screens = [window, screen('b')]
  session.reconcile(studio, screens, [device('desk')])
  assert.deepEqual(slots(), [])
  assert.equal(videos.length, 0)
  await select('studio')
  assert.deepEqual(slots(), ['camera1'])
  await select('screen:a')
  assert.deepEqual(slots(), ['camera1', 'screen1'])
  assert.equal(acquire.mock.callCount(), 0)
  const video = session.feeds[1].video
  assert.equal(video.muted, true)
  assert.equal(video.playsInline, true)
  assert.notEqual(video, window.video)
  const original = window.video.srcObject.tracks
  assert.deepEqual(video.srcObject.getTracks(), [original[0]])
  const stable = session.feeds
  const count = changed.mock.callCount()
  session.reconcile(studio, [...screens], [device('desk')])
  assert.equal(session.feeds, stable)
  assert.equal(changed.mock.callCount(), count)
  assert.equal(videos.length, 2)
  window.video.srcObject.tracks = [new Track('a')]
  assert.equal(video.srcObject.getTracks()[0], original[0])
  session.reconcile(studio, screens, [])
  assert.deepEqual(slots(), ['camera1'])
  assert.equal(video.srcObject, null)
  assert.equal(
    original.some((t) => t.stopCount),
    false,
  )
  session.reset()
  assert.equal(studio.srcObject.tracks[0].stopCount, 0)
  assert.equal(
    videos.every((v) => v.srcObject === null),
    true,
  )
})

test('exact, named alternatives are video only, allow a different host and stop on revocation', async (t) => {
  const { session, studio, select, slots, opened, acquire } = fixture(t)
  const devices = ['desk', 'left', 'left', 'right', 'default', ''].map(device)
  session.reconcile(
    studio,
    [],
    [...devices, { ...device('hidden'), label: '' }, { ...device('input'), kind: 'audioinput' }],
  )
  assert.deepEqual(
    session.options.map((o) => o.key),
    ['studio', 'camera:left', 'camera:right'],
  )
  assert.equal(acquire.mock.callCount(), 0)
  await select('camera:left')
  await select('studio')
  await select('camera:right')
  assert.deepEqual(slots(), ['camera1', 'camera2', 'camera3'])
  const call = acquire.mock.calls[0].arguments[0]
  assert.equal(call.audio, false)
  assert.deepEqual(call.video.deviceId, { exact: 'left' })
  await select('camera:left', false)
  assert.equal(opened[0].stopCount, 1)
  assert.deepEqual(slots(), ['camera2', 'camera3'])
  session.reconcile(studio, [], [device('desk')])
  assert.equal(opened[1].stopCount, 1)
  assert.deepEqual(slots(), ['camera2'])
  session.reconcile(studio, [], devices)
  assert.equal(acquire.mock.callCount(), 2)
  assert.deepEqual(slots(), ['camera2'])
  session.reset()
  session.reconcile(studio, [], devices)
  assert.deepEqual(slots(), [])
  assert.equal(acquire.mock.callCount(), 2)
})

test('four slots of each kind are independent and surviving sources never change numbers', async (t) => {
  const { session, opened, acquire, select, slots } = fixture(t)
  const ids = ['a', 'b', 'c', 'd', 'e']
  const screens = ids.map(screen)
  session.reconcile(undefined, screens, ids.map(device))
  for (const id of ids) {
    await select('camera:' + id)
    await select('screen:' + id)
  }
  assert.equal(acquire.mock.callCount(), 4)
  assert.equal(slots().length, 8)
  assert.equal(session.free('camera'), undefined)
  assert.equal(session.free('screen'), undefined)
  opened[0].dispatchEvent(new Event('ended'))
  screens[0].video.srcObject.tracks[0].dispatchEvent(new Event('capturehandlechange'))
  assert.deepEqual(slots(), ['camera2', 'screen2', 'camera3', 'screen3', 'camera4', 'screen4'])
  session.reset()
  assert.ok(opened.every((t) => t.stopCount === 1))
  assert.ok(screens.every((s) => s.video.srcObject.tracks.every((t) => t.stopCount === 0)))
})

test('permission prompts resolving after cancellation, disable, or unmount stop all acquired tracks', async (t) => {
  const { session, acquire, select, videos } = fixture(t)
  session.reconcile(undefined, [], [device('other')])
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const pending = [first, second]
  acquire.mock.mockImplementation(() => pending.shift().promise)
  const old = select('camera:other')
  await select('camera:other', false)
  const next = select('camera:other')
  const late = new Track('other')
  first.resolve(new Stream([late]))
  await old
  assert.equal(late.stopCount, 1)
  assert.equal(session.approvals.size, 1)
  const latest = new Track('other')
  session.reset()
  second.resolve(new Stream([latest]))
  await next
  assert.equal(latest.stopCount, 1)
  assert.equal(videos.length, 0)
  assert.equal(session.feeds.length, 0)
})

test('out-of-order camera permissions keep the first selected camera as host', async (t) => {
  const { session, acquire, select, slots } = fixture(t)
  session.reconcile(undefined, [], [device('first'), device('second')])
  const prompt = Promise.withResolvers()
  acquire.mock.mockImplementationOnce(() => prompt.promise)
  const first = select('camera:first')
  await select('camera:second')
  assert.deepEqual(slots(), ['camera2'])
  const host = new Track('first')
  prompt.resolve(new Stream([host]))
  await first
  assert.deepEqual(slots(), ['camera1', 'camera2'])
  assert.equal(session.feeds[0].video.srcObject.getTracks()[0], host)
})

test('disabling during camera startup immediately stops the track, even before play resolves', async (t) => {
  const { session, select, opened, play, videos } = fixture(t)
  session.reconcile(undefined, [], [device('other')])
  const wait = Promise.withResolvers()
  play.mock.mockImplementationOnce(() => wait.promise)
  const start = select('camera:other')
  await Promise.resolve()
  assert.equal(videos.length, 1)
  session.reset()
  assert.equal(opened[0].stopCount, 1)
  assert.equal(videos[0].srcObject, null)
  wait.resolve()
  await start
  assert.equal(session.feeds.length, 0)
  assert.equal(opened[0].stopCount, 1)
})

test('substituted, missing or noisy devices never enter a feed, and playback failures clean up', async (t) => {
  const { session, select, opened, acquire, play, videos } = fixture(t)
  session.reconcile(undefined, [], [device('requested')])
  for (const tracks of [[new Track('wrong')], [], [new Track('requested'), new Track('unexpected', 'audio')]]) {
    acquire.mock.mockImplementationOnce(async () => new Stream(tracks))
    await select('camera:requested')
    assert.ok(tracks.every((t) => t.stopCount === 1))
    assert.equal(session.approvals.size, 0)
  }
  assert.equal(videos.length, 0)
  play.mock.mockImplementationOnce(async () => {
    throw Error('private device information')
  })
  await select('camera:requested')
  assert.equal(opened[0].stopCount, 1)
  assert.equal(videos[0].srcObject, null)
  assert.doesNotMatch(session.notice, /private/)
  assert.equal(session.feeds.length, 0)
})

test('mute, replacement or stop require new consent and cannot transfer the approved host', async (t) => {
  const { session, studio, select, slots } = fixture(t)
  const options = [device('desk')]
  session.reconcile(studio, [], options)
  await select('studio')
  studio.srcObject.tracks[0].dispatchEvent(new Event('mute'))
  assert.deepEqual(slots(), [])
  session.reconcile(studio, [], options)
  assert.deepEqual(slots(), [])
  await select('studio')
  const prior = studio.srcObject.tracks[0]
  studio.srcObject = new Stream([new Track('desk')])
  session.reconcile(studio, [], options)
  assert.deepEqual(slots(), [])
  assert.equal(prior.stopCount, 0)
  await select('studio')
  studio.srcObject.tracks[0].stop()
  session.reconcile(studio, [], options)
  assert.deepEqual(slots(), [])
})
