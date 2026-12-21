import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'

// Exercise the real setup lifecycle without access to the browser or a device.
const code = buildSync({
  entryPoints: ['preview/cameraPair.ts'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  write: false,
}).outputFiles[0].text

function track(deviceId, properties = {}) {
  return {
    kind: 'video',
    enabled: true,
    muted: false,
    readyState: 'live',
    stops: 0,
    getSettings: () => ({ deviceId }),
    stop() {
      this.stops++
      this.readyState = 'ended'
    },
    ...properties,
  }
}

function stream(...tracks) {
  return {
    getTracks: () => [...tracks],
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }
}

function existing() {
  const source = stream(track('host'))
  return { stream: source, video: { srcObject: source, muted: true, playsInline: true } }
}

function fixture(t) {
  const devices = {
    getUserMedia: t.mock.fn(async ({ video }) => stream(track(video.deviceId?.exact ?? 'probe'))),
    enumerateDevices: t.mock.fn(async () => []),
  }
  const play = t.mock.fn(async () => {})
  const document = {
    createElement(tag) {
      assert.equal(tag, 'video')
      return { play }
    },
  }
  const module = { exports: {} }
  new Function('module', 'navigator', 'document', code)(module, { mediaDevices: devices }, document)
  const setup = module.exports.cameraPairSetup()
  t.after(() => setup.cancel())
  const requests = () => devices.getUserMedia.mock.calls.map((c) => c.arguments[0])
  return { ...module.exports, setup, devices, play, requests }
}

test('pairing acquires the two chosen cameras silently in order and transfers ownership on commit', async (t) => {
  const { setup, requests, play, cameraId } = fixture(t)
  const pair = await setup.open(undefined, 'host', 'desk')
  assert.deepEqual(
    requests().map((r) => [r.audio, r.video.deviceId]),
    [
      [false, { exact: 'host' }],
      [false, { exact: 'desk' }],
    ],
  )
  assert.deepEqual(
    pair.map((source) => cameraId(source.stream)),
    ['host', 'desk'],
  )
  assert.equal(play.mock.callCount(), 2)
  setup.commit()
  setup.cancel()
  for (const { stream, video } of pair) {
    assert.equal(video.srcObject, stream)
    assert.ok(video.playsInline && video.muted)
    assert.equal(stream.getTracks()[0].stops, 0)
  }
})

test('a running host is reused without reopening or stopping it when the uncommitted pair is cancelled', async (t) => {
  const { setup, requests } = fixture(t)
  const host = existing()
  const [first, second] = await setup.open(host, 'host', 'desk')
  assert.equal(first, host)
  assert.deepEqual(
    requests().map((r) => r.video.deviceId.exact),
    ['desk'],
  )
  setup.cancel()
  setup.cancel()
  assert.equal(host.stream.getTracks()[0].stops, 0)
  assert.equal(host.video.srcObject, host.stream)
  assert.equal(second.stream.getTracks()[0].stops, 1)
  assert.throws(() => setup.commit())
})

test('missing, default, duplicate and mismatched host choices never start capture', async (t) => {
  const { setup, requests } = fixture(t)
  const host = existing()
  for (const [a, b] of [
    ['', 'desk'],
    ['host', ''],
    ['host', 'host'],
    ['default', 'desk'],
    ['host', 'default'],
  ])
    await assert.rejects(setup.open(undefined, a, b))
  await assert.rejects(setup.open(host, 'other', 'desk'))
  assert.deepEqual(requests(), [])
  assert.equal(host.stream.getTracks()[0].stops, 0)
})

test('substituted, stopped, muted, disabled and mixed inputs release every new track and preserve the host', async (t) => {
  const { setup, devices } = fixture(t)
  const host = existing()
  for (const tracks of [
    [track('host')],
    [track('desk', { readyState: 'ended' })],
    [track('desk', { muted: true })],
    [track('desk', { enabled: false })],
    [track('desk'), track('mic', { kind: 'audio' })],
    [track('desk'), track('other')],
    [track('mic', { kind: 'audio' })],
    [],
  ]) {
    devices.getUserMedia.mock.mockImplementationOnce(async () => stream(...tracks))
    await assert.rejects(setup.open(host, 'host', 'desk'))
    assert.ok(tracks.every((track) => track.stops === 1))
    assert.equal(host.stream.getTracks()[0].stops, 0)
  }
})

test('the first camera is checked again after the second starts, even if its player was replaced', async (t) => {
  const { setup, devices, play } = fixture(t)
  const host = existing()
  const desk = track('desk')
  devices.getUserMedia.mock.mockImplementationOnce(async () => stream(desk))
  play.mock.mockImplementationOnce(async () => {
    host.video.srcObject = stream(track('substitute'))
  })
  await assert.rejects(setup.open(host, 'host', 'desk'))
  assert.equal(desk.stops, 1)
  assert.equal(host.stream.getTracks()[0].stops, 0)
})

test('playback failure on the second camera rolls back both newly acquired tracks', async (t) => {
  const { setup, devices, play } = fixture(t)
  const tracks = [track('host'), track('desk')]
  tracks.forEach((input, i) => devices.getUserMedia.mock.mockImplementationOnce(async () => stream(input), i))
  play.mock.mockImplementationOnce(async () => {
    throw Error('Playback denied')
  }, 1)
  await assert.rejects(setup.open(undefined, 'host', 'desk'), /Playback denied/)
  assert.deepEqual(
    tracks.map((t) => t.stops),
    [1, 1],
  )
})

test('cancel releases the new first camera immediately and disposes a late second permission without playing it', async (t) => {
  const { setup, devices, requests, play } = fixture(t)
  const host = track('host')
  const desk = track('desk')
  const pending = Promise.withResolvers()
  devices.getUserMedia.mock.mockImplementationOnce(async () => stream(host))
  devices.getUserMedia.mock.mockImplementationOnce(() => pending.promise, 1)
  const opening = setup.open(undefined, 'host', 'desk')
  await flush()
  assert.equal(requests().length, 2)
  setup.cancel()
  assert.equal(host.stops, 1)
  pending.resolve(stream(desk))
  await assert.rejects(opening)
  assert.equal(desk.stops, 1)
  assert.equal(host.stops, 1)
  assert.equal(play.mock.callCount(), 1)
})

test('cancelling while playback starts with a borrowed camera leaves that camera untouched', async (t) => {
  const { setup, devices, play } = fixture(t)
  const host = existing()
  const desk = track('desk')
  const playback = Promise.withResolvers()
  devices.getUserMedia.mock.mockImplementationOnce(async () => stream(desk))
  play.mock.mockImplementationOnce(() => playback.promise)
  const opening = setup.open(host, 'host', 'desk')
  await flush()
  assert.equal(play.mock.callCount(), 1)
  setup.cancel()
  assert.equal(desk.stops, 1)
  playback.resolve()
  await assert.rejects(opening)
  assert.equal(desk.stops, 1)
  assert.equal(host.stream.getTracks()[0].stops, 0)
  assert.equal(host.video.srcObject, host.stream)
})

test('discovery has temporary video-only access and lists only distinct named cameras', async (t) => {
  const { setup, devices, requests, play, cameraOptions } = fixture(t)
  const probe = track('probe')
  const camera = (deviceId, label = 'Camera') => ({ kind: 'videoinput', deviceId, label })
  devices.getUserMedia.mock.mockImplementationOnce(async () => stream(probe))
  devices.enumerateDevices.mock.mockImplementationOnce(async () => {
    assert.equal(probe.readyState, 'live')
    return [
      camera('host'),
      camera('default'),
      camera('host'),
      camera(''),
      camera('hidden', ''),
      camera('desk'),
      { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
    ]
  })
  const options = cameraOptions(await setup.find())
  assert.deepEqual(
    options.map((d) => d.deviceId),
    ['host', 'desk'],
  )
  assert.equal(requests().length, 1)
  assert.equal(requests()[0].audio, false)
  assert.ok(requests()[0].video)
  assert.equal(probe.stops, 1)
  assert.equal(play.mock.callCount(), 0)
})

test('enumeration errors and cancelled discovery cannot leave a preview camera running', async (t) => {
  const { setup, devices } = fixture(t)
  const probe = track('probe')
  devices.getUserMedia.mock.mockImplementationOnce(async () => stream(probe))
  devices.enumerateDevices.mock.mockImplementationOnce(async () => {
    throw Error('No device list')
  })
  await assert.rejects(setup.find(), /No device list/)
  assert.equal(probe.stops, 1)
  const pending = Promise.withResolvers()
  const late = track('late')
  devices.getUserMedia.mock.mockImplementationOnce(() => pending.promise)
  const finding = setup.find()
  setup.cancel()
  pending.resolve(stream(late))
  await assert.rejects(finding)
  assert.equal(late.stops, 1)
  assert.equal(devices.enumerateDevices.mock.callCount(), 1)
})
