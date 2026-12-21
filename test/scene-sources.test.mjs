import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['preview/sceneSources.ts'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  write: false,
}).outputFiles[0].text

function feed(deviceId) {
  const track = {
    kind: 'video',
    enabled: true,
    muted: false,
    readyState: 'live',
    getSettings: () => ({ deviceId }),
    stops: 0,
    stop() {
      this.stops++
      this.readyState = 'ended'
    },
  }
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
  return { stream, video: { srcObject: stream }, track }
}

function studio(active = 'sample') {
  return { active, screens: [], peers: [] }
}

// Exercise the real camera transaction with a fake DOM and a strictly video-only picker.
function fixture(open = feed) {
  const requests = [],
    opened = []
  const mediaDevices = {
    async getUserMedia({ audio, video }) {
      const id = video.deviceId?.exact
      requests.push(id)
      assert.equal(audio, false)
      assert.deepEqual(video.deviceId, { exact: id })
      const camera = await open(id)
      opened.push(camera.track)
      return camera.stream
    },
  }
  const document = {
    createElement: (tag) => {
      assert.equal(tag, 'video')
      return {
        async play() {
          assert.ok(this.muted && this.playsInline)
        },
      }
    },
  }
  const mod = { exports: {} }
  new Function('module', 'navigator', 'document', code)(mod, { mediaDevices }, document)
  return { ...mod.exports, requests, opened }
}

const one = { kind: 'cameraOnly', source: null }
const both = { kind: 'twoCameras', source: null }
const corner = { kind: 'cameraCorner', source: 'mac' }
const screen = (source) => ({ kind: 'full', source })

test('Closed scenes never bind the active screen, while a test picture always selects the sample', async () => {
  const { sourceKind, bindSources, screenReady, matchesSources, sceneCapture, requests } = fixture()
  for (const [active, source] of [
    ['mac:1', 'mac'],
    ['link:pc', 'link'],
    ['image', 'image'],
    ['sample', 'sample'],
    ['unknown', null],
  ]) {
    for (const kind of ['full', 'cameraCorner']) assert.equal(sourceKind(kind, active), source)
    for (const kind of ['cameraOnly', 'twoCameras', 'break']) assert.equal(sourceKind(kind, active), null)
  }
  const live = { ...studio('mac:1'), camera: feed('host') }
  const pause = { kind: 'break', source: null }
  const closed = bindSources(pause, live)
  assert.deepEqual(closed, { cameras: [] })
  assert.equal(matchesSources(pause, closed, live), true)
  assert.equal(screenReady(pause, { ...closed, screen: live.active }, live), false)
  const sample = screen('sample')
  const saved = bindSources(sample, live)
  assert.deepEqual(saved, { screen: 'sample', cameras: [] })
  assert.equal(screenReady(sample, saved, live), true)
  assert.equal(matchesSources(sample, saved, live), false)
  assert.equal(matchesSources(sample, saved, studio()), true)
  for (const [scene, sources] of [
    [pause, closed],
    [sample, saved],
  ]) {
    const capture = sceneCapture()
    const ready = await capture.prepare(scene, sources, () => live)
    assert.deepEqual(ready.feeds, [])
    ready.commit()
  }
  assert.deepEqual(requests, [])
  assert.equal(live.camera.track.stops, 0)
})

test('Pictures must be the same object and Link screens need both the original peer ID and name', () => {
  const { bindSources, screenReady, matchesSources } = fixture()
  const image = screen('image')
  const photo = { ...studio('image'), picture: { src: 'test' } }
  const saved = bindSources(image, photo)
  assert.equal(saved.image.deref(), photo.picture)
  assert.equal(matchesSources(image, saved, photo), true)
  assert.equal(screenReady(image, saved, { ...photo, picture: { ...photo.picture } }), false)
  assert.equal(screenReady(image, saved, studio('image')), false)
  assert.equal(screenReady(image, { ...saved, image: { deref: () => undefined } }, photo), false)
  assert.throws(() => bindSources(image, studio('image')))
  const link = screen('link')
  const pc = { ...studio('link:pc'), peers: [{ id: 'pc', name: 'Game' }] }
  const choice = bindSources(link, pc)
  assert.equal(matchesSources(link, choice, pc), true)
  for (const peers of [[], [{ id: 'pc', name: 'Email' }], [{ id: 'other', name: 'Game' }]]) {
    assert.equal(screenReady(link, choice, { ...pc, peers }), false)
  }
  assert.throws(() => bindSources(link, studio('link:pc')))
  assert.throws(() => bindSources(link, { ...pc, active: 'sample' }))
})

test('A Mac scene may recall another approved window, never a replacement, muted or expired share', async () => {
  const { bindSources, screenReady, matchesSources, sceneCapture, requests } = fixture()
  const share = { id: 'mac:1', ...feed('screen') }
  const other = { id: 'mac:2', ...feed('other') }
  const live = { ...studio(share.id), screens: [share, other], camera: feed('host') }
  const saved = bindSources(corner, live)
  assert.deepEqual(saved, { screen: share.id, cameras: ['host'] })
  assert.equal(matchesSources(corner, saved, live), true)
  live.active = other.id
  assert.equal(matchesSources(corner, saved, live), false)
  assert.equal(screenReady(corner, saved, live), true)
  assert.equal(screenReady(corner, saved, { ...live, screens: [other] }), false)
  assert.throws(() => bindSources(corner, { ...live, active: 'sample' }))
  for (const patch of [{ muted: true }, { enabled: false }, { readyState: 'ended' }]) {
    const original = { ...share.track }
    Object.assign(share.track, patch)
    assert.equal(screenReady(corner, saved, live), false)
    await assert.rejects(sceneCapture().prepare(corner, saved, () => ({ ...live, camera: undefined })))
    Object.assign(share.track, original)
  }
  share.video.srcObject = other.stream
  assert.equal(screenReady(corner, saved, live), false)
  assert.deepEqual(requests, [])
})

test('Bindings require distinct live cameras and match their exact order and count', () => {
  const { bindSources, matchesSources } = fixture()
  const live = { ...studio(), camera: feed('host'), second: feed('desk') }
  assert.deepEqual(bindSources(one, live), { cameras: ['host'] })
  const saved = bindSources(both, live)
  assert.deepEqual(saved, { cameras: ['host', 'desk'] })
  assert.equal(matchesSources(both, saved, live), true)
  assert.equal(matchesSources(one, saved, live), false)
  assert.equal(matchesSources(both, { cameras: ['host', 'host'] }, { ...live, second: live.camera }), false)
  assert.equal(matchesSources(both, saved, { ...live, camera: live.second, second: live.camera }), false)
  for (const second of [undefined, feed(''), feed('default'), feed('host')]) {
    const invalid = { ...live, second }
    assert.throws(() => bindSources(both, invalid))
    assert.equal(matchesSources(both, saved, invalid), false)
  }
  live.camera.track.muted = true
  assert.equal(matchesSources(both, saved, live), false)
  assert.throws(() => bindSources(one, live))
})

test('Missing, duplicate, or default saved cameras fail before any device request, including after reload', async () => {
  const { sceneCapture, requests } = fixture()
  for (const cameras of [[], [''], ['default'], ['host'], ['host', ''], ['host', 'default'], ['host', 'host']]) {
    await assert.rejects(sceneCapture().prepare(both, { cameras }, studio))
    if (cameras[0] !== 'host') await assert.rejects(sceneCapture().prepare(one, { cameras }, studio))
  }
  assert.deepEqual(requests, [])
})

test('A single camera and a pair reopen by exact ID and stay live after commit', async () => {
  for (const [scene, cameras] of [
    [one, ['desk']],
    [both, ['desk', 'host']],
  ]) {
    const { sceneCapture, opened, requests } = fixture()
    const capture = sceneCapture()
    const ready = await capture.prepare(scene, { cameras }, studio)
    assert.deepEqual(requests, cameras)
    assert.deepEqual(
      ready.feeds.map((f) => f.stream.getVideoTracks()[0]),
      opened,
    )
    ready.commit()
    capture.cancel()
    assert.ok(opened.every((t) => t.stops === 0))
  }
})

test('An existing camera or reversed pair is reused and remains untouched during rollback', async () => {
  const { sceneCapture, requests, opened } = fixture()
  const camera = feed('host'),
    second = feed('desk')
  const live = { ...studio(), camera, second }
  for (const [scene, cameras, expected] of [
    [one, ['desk'], [second]],
    [both, ['desk', 'host'], [second, camera]],
  ]) {
    const capture = sceneCapture()
    const ready = await capture.prepare(scene, { cameras }, () => live)
    expected.forEach((f, i) => assert.equal(ready.feeds[i], f))
    capture.cancel()
  }
  const capture = sceneCapture()
  const ready = await capture.prepare(both, { cameras: ['side', 'host'] }, () => live)
  assert.equal(ready.feeds[1], camera)
  assert.deepEqual(requests, ['side'])
  capture.cancel()
  assert.throws(ready.commit)
  assert.equal(opened[0].stops, 1)
  assert.equal(camera.track.stops + second.track.stops, 0)
})

test('Substitution or permission failure on the second camera rolls back all new tracks', async () => {
  for (const fail of [
    () => feed('host'),
    () => {
      throw Error('Denied')
    },
  ]) {
    const { sceneCapture, opened, requests } = fixture((id) => (id === 'desk' ? fail() : feed(id)))
    const live = { ...studio(), camera: feed('side') }
    await assert.rejects(sceneCapture().prepare(both, { cameras: ['host', 'desk'] }, () => live))
    assert.deepEqual(requests, ['host', 'desk'])
    assert.ok(opened.every((t) => t.stops === 1))
    assert.equal(live.camera.track.stops, 0)
  }
})

test('A changed camera or expired share during acquisition voids the switch and releases new tracks', async () => {
  for (const change of [
    (live) => {
      live.camera = feed('other')
    },
    (live) => {
      live.screens = []
    },
  ]) {
    const live = { ...studio('mac:1'), camera: feed('host'), screens: [{ id: 'mac:1', ...feed('screen') }] }
    const original = live.camera
    const { sceneCapture, opened } = fixture((id) => {
      change(live)
      return feed(id)
    })
    await assert.rejects(sceneCapture().prepare(corner, { screen: 'mac:1', cameras: ['desk'] }, () => live))
    assert.equal(opened[0].stops, 1)
    assert.equal(original.track.stops + live.camera.track.stops, 0)
  }
})

test('Cancelling a pending pair releases both the acquired feed and a late permission result exactly once', async () => {
  const pending = Promise.withResolvers()
  const { sceneCapture, opened, requests } = fixture((id) => (id === 'desk' ? pending.promise : feed(id)))
  const capture = sceneCapture()
  const opening = capture.prepare(both, { cameras: ['host', 'desk'] }, studio)
  await flush()
  assert.deepEqual(requests, ['host', 'desk'])
  capture.cancel()
  assert.equal(opened[0].stops, 1)
  pending.resolve(feed('desk'))
  await assert.rejects(opening)
  capture.cancel()
  assert.deepEqual(
    opened.map((t) => t.stops),
    [1, 1],
  )
})
