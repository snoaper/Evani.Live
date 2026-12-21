import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['preview/sceneLibrary.ts'],
  bundle: true,
  platform: 'node',
  write: false,
  external: ['react'],
}).outputFiles[0].text
const key = 'evani-scenes-v1'
const fixture = () => {
  const values = new Map([
    ['evani-defaults-v1', 'my settings'],
    ['evani-draft-v1', 'my draft'],
  ])
  const storage = {
    getItem: (id) => values.get(id) ?? null,
    setItem: (id, value) => values.set(id, value),
  }
  function reload(crypto = globalThis.crypto) {
    const mod = { exports: {} }
    new Function('module', 'require', 'localStorage', 'crypto', code)(
      mod,
      createRequire(import.meta.url),
      storage,
      crypto,
    )
    return mod.exports
  }
  return { values, storage, reload, ...reload() }
}

const scene = {
  kind: 'cameraCorner',
  source: 'mac',
  screenBox: { x: 0.03, y: 0.09, w: 0.9, h: 0.7 },
  frame: { box: { x: 0.5, y: 0.12, w: 0.31, h: 0.49 }, crop: { radius: 35, zoom: 2.1, focusX: 0.25, focusY: 0.65 } },
  portrait: { crop: 0.8, x: 0.6, y: 0.4, camera: { x: 0.2, y: 0.7, w: 0.5, h: 0.24 } },
}

test('Add, rename, update framing and delete survive reloads without changing drafts or earlier state', () => {
  const f = fixture()
  assert.deepEqual(f.readScenes(), [])
  const initial = f.saveScene([], '  Full    demo  ', scene)
  const id = initial[0].id
  assert.deepEqual(initial, [{ id, name: 'Full demo', ...scene }])
  assert.deepEqual(f.reload().readScenes(), initial)
  const pair = f.saveScene(initial, 'Two hosts', { ...scene, kind: 'twoCameras', source: null, screenBox: null })
  assert.equal(pair.length, 2)
  assert.equal(initial.length, 1)
  const renamed = f.saveScene(pair, 'A closer look', initial[0], id)
  assert.deepEqual(renamed, [{ ...initial[0], name: 'A closer look' }, pair[1]])
  assert.equal(initial[0].name, 'Full demo')
  const changed = structuredClone(scene)
  changed.frame.crop.zoom = 3.0
  changed.portrait.camera.x = 0.1
  changed.screenBox = null
  const updated = f.saveScene(renamed, renamed[0].name, changed, id)
  assert.deepEqual(updated, [{ ...changed, id, name: 'A closer look' }, pair[1]])
  changed.portrait.camera.x = 0.4
  assert.deepEqual(updated, f.reload().readScenes())
  assert.equal(updated[0].portrait.camera.x, 0.1)
  const kept = f.deleteScene(updated, id)
  assert.deepEqual(kept, [pair[1]])
  assert.deepEqual(f.reload().readScenes(), kept)
  assert.deepEqual(f.deleteScene(kept, pair[1].id), [])
  assert.deepEqual(f.readScenes(), [])
  assert.equal(f.values.get('evani-defaults-v1'), 'my settings')
  assert.equal(f.values.get('evani-draft-v1'), 'my draft')
})

test('Hidden shortcuts can only be built-ins, survive reload and never touch the scene library', () => {
  const f = fixture()
  const saved = f.saveScene([], 'Demo', scene)
  const hidden = f.toggleBuiltIn([], 'break')
  assert.deepEqual(f.reload().readHiddenScenes(), ['break'])
  assert.throws(() => f.toggleBuiltIn([], 'break'), /changed/)
  assert.throws(() => f.toggleBuiltIn(hidden, saved[0].id), /built-in/)
  f.values.set('evani-hidden-scenes-v1', JSON.stringify(['break', 'break', saved[0].id, null]))
  assert.deepEqual(f.readHiddenScenes(), ['break'])
  assert.deepEqual(f.toggleBuiltIn(hidden, 'break'), [])
  assert.deepEqual(f.reload().readScenes(), saved)
  f.storage.setItem = () => {
    throw Error('full')
  }
  assert.throws(() => f.toggleBuiltIn([], 'break'), /storage/)
  assert.deepEqual(f.readHiddenScenes(), [])
})

test('Only layout geometry, an explicit source category, ID and name persist', () => {
  const f = fixture()
  const input = structuredClone(scene)
  input.deviceId = 'unwanted camera'
  input.link = 'https://example.com/hidden'
  input.approved = true
  input.sourceLabel = 'Profile'
  input.id = 'full'
  input.name = 'Secret'
  input.screenBox.url = 'Private'
  input.frame.crop.device = 'Webcam'
  input.portrait.camera.name = 'Private'
  const saved = f.saveScene([], 'Host', input)
  assert.deepEqual(JSON.parse(f.values.get(key)), [{ ...scene, id: saved[0].id, name: 'Host' }])
  assert.notEqual(saved[0].id, 'full')
  const [clean] = f.reload().readScenes()
  assert.deepEqual(clean, saved[0])
})

test('Closed scenes never retain a screen source and screen scenes must specify a supported source', () => {
  const f = fixture()
  let rows = []
  for (const kind of ['break', 'twoCameras', 'cameraOnly']) {
    rows = f.saveScene(rows, 'Copy of ' + kind, { ...scene, kind, source: 'link' })
    assert.equal(rows.at(-1).source, null)
  }
  for (const kind of ['full', 'cameraCorner']) {
    for (const source of ['sample', 'image', 'mac', 'link']) {
      rows = f.saveScene(rows, kind + ' ' + source, { ...scene, kind, source })
      assert.equal(rows.at(-1).source, source)
    }
    for (const source of [null, undefined, 'mac:private', 'link:secret', 'image/other', {}, 42])
      assert.throws(() => f.saveScene(rows, 'Unknown', { ...scene, kind, source }), /screen/)
  }
  assert.throws(() => f.saveScene(rows, 'Hidden', { ...scene, kind: 'other' }), /layout/)
  assert.deepEqual(f.reload().readScenes(), rows)
})

test('Reject empty, duplicate, reserved and unsafe names, built-in changes and ID collisions', () => {
  const f = fixture()
  const saved = f.saveScene([], 'Café', scene)
  for (const name of [
    '  ',
    '\n',
    '',
    '\u200b',
    '\u202eUnsafe',
    'A'.repeat(49),
    'https://example.org',
    'password: abcdefghijklmn',
    'Foo\u0000bar',
    false,
  ])
    assert.throws(() => f.saveScene(saved, name, scene), /name/)
  for (const name of [
    ' cafe\u0301 ',
    'CAFÉ',
    ' Screen   only ',
    'Screen + camera',
    'camera only',
    'Two cameras',
    'break',
  ])
    assert.throws(() => f.saveScene(saved, name, scene), /taken/)
  for (const id of ['full', 'cameraOnly', 'not-found', '']) {
    assert.throws(() => f.saveScene(saved, 'Other', scene, id), /edit/)
    assert.throws(() => f.deleteScene(saved, id), /delete/)
  }
  const collision = f.reload({ randomUUID: () => saved[0].id.slice('scene-'.length) })
  assert.throws(() => collision.saveScene(saved, 'Other', scene), /unique/)
  assert.deepEqual(f.readScenes(), saved)
})

test('Local library never switches a damaged scene to another kind or source', () => {
  const f = fixture()
  const [entry] = f.saveScene([], 'Keep', scene)
  const row = (patch) => ({ ...entry, id: 'scene-' + crypto.randomUUID(), name: 'Other', ...patch })
  f.values.set(
    key,
    JSON.stringify([
      null,
      {},
      row({ id: 'full' }),
      row({ kind: 'link' }),
      row({ source: 'secret-link' }),
      row({ screenBox: [] }),
      row({ frame: null }),
      row({ name: 'Break' }),
      entry,
      row({ id: entry.id }),
      row({ name: 'KEEP' }),
      row({
        kind: 'cameraOnly',
        screenBox: { x: 5, y: -1, w: 4, h: 0.4 },
        frame: { box: { x: 2, y: 3, w: 2, h: 2 }, crop: { zoom: -1, radius: 100 } },
        portrait: { camera: { h: -2, w: 99 }, crop: -2 },
      }),
    ]),
  )
  const recovered = f.readScenes()
  assert.equal(recovered.length, 2)
  assert.deepEqual(recovered[0], entry)
  const last = recovered.at(-1)
  assert.equal(last.kind, 'cameraOnly')
  assert.equal(last.source, null)
  assert.deepEqual(last.screenBox, { x: 0, y: 0, w: 1, h: 0.4 })
  assert.deepEqual(last.frame.box, { x: 0, y: 0, w: 1, h: 1 })
  assert.equal(last.frame.crop.radius, 50)
  assert.equal(last.frame.crop.zoom, 1)
  assert.equal(last.portrait.crop, 0)
  assert.equal(last.portrait.camera.w, 1)
  assert.equal(last.portrait.camera.h, 0.08)
})

test('Invalid libraries, read and write failures and competing changes cannot overwrite the saved library', () => {
  const f = fixture()
  for (const raw of ['{', '{}', 'null', JSON.stringify(Array(25).fill(null))]) {
    f.values.set(key, raw)
    assert.deepEqual(f.readScenes(), [])
    assert.throws(() => f.saveScene([], 'Demo', scene), /read/)
    assert.equal(f.values.get(key), raw)
  }
  f.values.delete(key)
  const entries = f.saveScene([], 'Demo', scene)
  const { getItem } = f.storage
  f.storage.getItem = () => {
    throw Error('offline')
  }
  assert.deepEqual(f.readScenes(), [])
  assert.throws(() => f.saveScene([], 'Replacement', scene), /read/)
  f.storage.getItem = getItem
  const second = f.saveScene(entries, 'Other', scene)
  assert.throws(() => f.saveScene(entries, 'Outdated', scene), /changed/)
  assert.throws(() => f.deleteScene(entries, entries[0].id), /changed/)
  f.storage.setItem = () => {
    throw Error('quota')
  }
  const before = structuredClone(second)
  assert.throws(() => f.saveScene(second, 'Lost', scene, entries[0].id), /save/)
  assert.throws(() => f.deleteScene(second, entries[0].id), /save/)
  assert.deepEqual(second, before)
  assert.deepEqual(f.reload().readScenes(), before)
})

test('A full scene list still permits rename and delete', () => {
  const f = fixture()
  let rows = []
  for (let i = 1; i <= 24; i++) rows = f.saveScene(rows, 'Shot ' + i, scene)
  assert.throws(() => f.saveScene(rows, 'Overflow', scene), /room/)
  const renamed = f.saveScene(rows, 'Last shot', scene, rows[23].id)
  assert.equal(renamed[23].name, 'Last shot')
  assert.equal(f.deleteScene(renamed, rows[0].id).length, 23)
})
