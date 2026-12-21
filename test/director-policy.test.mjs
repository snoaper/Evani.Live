import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('src/shared'),
    contents: "export * from './director'; export { producerActionOf } from './liveProducer'",
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})
const { DirectorPolicy, directorCommandOf, producerActionOf } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const voice = { origin: 'voice', shot: 'host' }
const auto = { origin: 'auto', shot: 'screen', slot: 2 }
const host = { kind: 'camera', slot: 1 }
const screen = { kind: 'screen', slot: 2 }
const ready = () => true
const unexpected = () => assert.fail('This command should never reach a media source')

test('director settings validate source IDs and explicit opt-in independently of shot suggestions', () => {
  for (const mode of ['off', 'voice', 'auto']) {
    assert.deepEqual(producerActionOf({ type: 'director', mode, slot: 1 }), { type: 'director', mode })
  }
  for (const mode of [null, true, 'on', 'Auto', 'camera']) {
    assert.equal(producerActionOf({ type: 'director', mode }), null)
  }
  const source = { type: 'directorSource', id: 'USB camera 1', on: true }
  for (const id of [null, 1, {}, '', ' \t ', 'x'.repeat(513)]) {
    assert.equal(producerActionOf({ ...source, id }), null)
  }
  for (const on of [undefined, 'true', 'false', 0, 1]) {
    assert.equal(producerActionOf({ ...source, on }), null)
  }
  for (const on of [true, false]) {
    assert.deepEqual(producerActionOf({ ...source, on, ready: true, slot: 4 }), { ...source, on })
  }
  assert.equal(producerActionOf(auto), null)
  assert.equal(directorCommandOf(source), null)
})

test('only approved modes can reach the source selector', () => {
  const policy = new DirectorPolicy()
  for (const mode of ['off', undefined, 'automatic', true]) {
    for (const command of [voice, auto, { origin: 'voice', shot: 'back' }, { origin: 'voice', shot: 'hold' }]) {
      assert.equal(policy.accept(command, mode, unexpected, 0), null)
    }
  }
  assert.equal(policy.accept(auto, 'voice', unexpected, 0), null)
  assert.deepEqual(policy.accept(voice, 'voice', ready, 0), host)
  assert.deepEqual(policy.accept({ ...voice, shot: 'screen' }, 'auto', ready, 1), { kind: 'screen', slot: 1 })
  assert.deepEqual(policy.accept({ ...voice, shot: 'camera', slot: 4, temporary: true }, 'voice', ready, 2), {
    kind: 'camera',
    slot: 4,
    temporary: true,
  })
})

test('malformed or overreaching auto commands never obtain a camera or modify the hold timer', () => {
  const policy = new DirectorPolicy()
  const invalid = [
    null,
    'Director, camera two.',
    {},
    [],
    { ...auto, origin: 'chat' },
    { ...auto, origin: 'program' },
    { ...auto, shot: 'start' },
    { ...auto, shot: 'publish' },
    { ...auto, shot: 'camera', temporary: true },
    { ...auto, temporary: 1 },
    { ...voice, slot: 1 },
    { ...voice, shot: 'back', temporary: true },
    { ...voice, shot: 'hold', slot: 2 },
    { ...auto, shot: 'screen', slot: undefined, id: 'private-display' },
    ...['host', 'back', 'hold'].map((shot) => ({ origin: 'auto', shot })),
    ...[null, 0, -1, 1.5, NaN, Infinity, '2', 5, {}, true].map((slot) => ({ ...auto, slot })),
  ]
  for (const command of invalid) {
    assert.equal(directorCommandOf(command), null)
    assert.equal(policy.accept(command, 'auto', unexpected, 0), null)
  }
  const extra = { ...auto, id: 'unapproved', ready: true, kind: 'camera', fallback: 1 }
  assert.deepEqual(directorCommandOf(extra), auto)
  assert.deepEqual(policy.accept(extra, 'auto', ready, 1), screen)
})

test('checks current availability for the exact kind and slot, even for an already parsed request', () => {
  const policy = new DirectorPolicy()
  const pending = directorCommandOf(auto)
  let current = { ...screen, id: 'approved-screen', enabled: true, sending: true }
  const allowed = new Set([current.id])
  const mayUse = (kind, slot) =>
    current &&
    current.kind === kind &&
    current.slot === slot &&
    current.enabled &&
    current.sending &&
    allowed.has(current.id)
  const original = current
  for (const change of [
    { enabled: false },
    { sending: false },
    { kind: 'camera' },
    { slot: 1 },
    { id: 'private-display' },
  ]) {
    current = { ...original, ...change }
    assert.equal(policy.accept(pending, 'auto', mayUse, 0), null)
  }
  current = original
  allowed.clear()
  assert.equal(policy.accept(pending, 'auto', mayUse, 0), null)
  allowed.add(current.id)
  assert.deepEqual(policy.accept(pending, 'auto', mayUse, 1), screen)
  allowed.clear()
  assert.equal(policy.accept(pending, 'auto', mayUse, 10_001), null)
  assert.equal(policy.accept({ ...pending, origin: 'voice' }, 'voice', mayUse, 10_002), null)
  current = null
  assert.equal(policy.accept(voice, 'voice', mayUse, 10_003), null)
})

test('automatic shots hold for ten seconds and a manual selection immediately resets precedence', () => {
  const policy = new DirectorPolicy()
  const camera = { ...auto, shot: 'camera', slot: 1 }
  assert.deepEqual(policy.accept(auto, 'auto', ready, 0), screen)
  assert.equal(policy.accept(camera, 'auto', unexpected, 9999), null)
  assert.deepEqual(policy.accept(camera, 'auto', ready, 10000), host)
  policy.manual(10500)
  assert.equal(policy.accept(auto, 'auto', unexpected, 25499), null)
  assert.deepEqual(policy.accept(auto, 'auto', ready, 25500), screen)
  assert.deepEqual(policy.accept({ ...voice, temporary: true }, 'auto', ready, 25501), { ...host, temporary: true })
  assert.equal(policy.accept(auto, 'auto', unexpected, 40500), null)
  assert.deepEqual(policy.accept(auto, 'auto', ready, 40501), screen)
})

test('return and hold take precedence without opening a new source, and sessions never share timers', () => {
  const policy = new DirectorPolicy()
  for (const shot of ['back', 'hold']) {
    assert.deepEqual(policy.accept({ ...voice, shot }, 'auto', unexpected, 1), { kind: shot })
    assert.equal(policy.accept(auto, 'auto', unexpected, 15_000), null)
  }
  assert.deepEqual(new DirectorPolicy().accept(auto, 'auto', ready, 1), screen)
  assert.deepEqual(policy.accept(auto, 'auto', ready, 15_001), screen)
})
