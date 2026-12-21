import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['preview/useStudioScenes.tsx'],
  platform: 'node',
  bundle: true,
  format: 'cjs',
  jsx: 'automatic',
  write: false,
  external: ['react'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []

function camera(id) {
  const track = {
    kind: 'video',
    label: id,
    readyState: 'live',
    enabled: true,
    getSettings: () => ({ deviceId: id }),
    stop() {
      this.readyState = 'ended'
    },
  }
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
  return { stream, video: { srcObject: stream }, track }
}

// Exercise the controller across renders, including cancellation of late device requests.
function studio(storage = new Map(), open) {
  let index
  const slots = [],
    changes = [],
    requests = []
  const react = {
    useState(initial) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (value) => (slots[i] = value)]
    },
    useRef(initial) {
      return this.useState({ current: initial })[0]
    },
    useLayoutEffect(run, deps) {
      const i = index++
      if (slots[i] && deps?.every((d, j) => Object.is(d, slots[i].deps[j]))) return
      slots[i]?.cleanup?.()
      slots[i] = { deps, cleanup: run() }
    },
  }
  react.useRef = react.useRef.bind(react)
  const mod = { exports: {} }
  new Function('module', 'require', 'localStorage', 'navigator', 'document', code)(
    mod,
    (key) => (key === 'react' ? react : require(key)),
    { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    {
      mediaDevices: {
        getUserMedia(opts) {
          requests.push(opts)
          return open(opts)
        },
      },
    },
    { createElement: () => ({ play: async () => {} }) },
  )
  const options = {
    setup: {
      kind: 'full',
      screenBox: null,
      frame: { box: { x: 0.3, y: 0, w: 0.25, h: 0.4 }, crop: { zoom: 2, radius: 5, focusX: 0.2, focusY: 0.3 } },
      portrait: { x: 0.1, y: 0.2, crop: 0.8, camera: { x: 0.2, y: 0.7, w: 0.5, h: 0.3 } },
    },
    panel: '',
    setPanel(panel) {
      options.panel = panel
    },
    sourceName: 'Test source',
    active: 'sample',
    peers: [],
    screens: [],
    apply(scene, screen, feeds) {
      changes.push({ scene, screen, feeds })
      options.setup = scene
      if (screen) options.active = screen
      if (scene.kind !== 'break') [options.camera, options.second] = feeds
    },
  }
  function render() {
    index = 0
    return mod.exports.useStudioScenes(options)
  }
  function editor(action) {
    let dismissed = false
    const buttons = all(render().tools(() => (dismissed = true)))
    buttons.find((b) => b.props.children === action).props.onClick()
    assert.ok(dismissed)
    return render().editor.props
  }
  return { options, storage, requests, changes, render, editor }
}

test('Both tools edit one list. A saved scene can be renamed, replaced with new framing, recalled and deleted', async () => {
  const { options, render, editor, changes } = studio()
  const original = render().list
  editor('Add scene').onSave('Intro', 'current')
  const id = render().list.at(-1).id
  assert.equal(render().selected, id)
  options.setup.portrait.x = 0.6
  assert.equal(render().selected, 'full')
  const edit = editor('Edit scenes')
  assert.equal(edit.selected, id)
  edit.onSave('New intro', id, id)
  assert.equal(render().list.at(-1).portrait.x, 0.1)
  editor('Edit scenes').onSave('New intro', 'current', id)
  assert.equal(render().list.at(-1).portrait.x, 0.6)
  assert.equal(render().pick('break'), false)
  options.setup.kind = 'break'
  render().pick(id)
  await flush()
  assert.equal(changes[0].scene.frame.crop.zoom, 2)
  assert.equal(changes[0].scene.portrait.x, 0.6)
  assert.equal(changes[0].screen, 'sample')
  assert.equal(render().selected, id)
  editor('Edit scenes').onDelete(id)
  assert.deepEqual(render().list, original)
  assert.equal(render().selected, 'full')
})

test('Restart restores the library without any capture or implicit substitution, then explicitly reconnects', async () => {
  const first = studio()
  first.options.active = 'link:host'
  first.options.peers = [{ id: 'host', name: 'Desk' }]
  first.editor('Add scene').onSave('Game', 'current')
  const id = first.render().selected
  const next = studio(first.storage)
  assert.equal(next.render().selected, 'full')
  next.render().pick(id)
  assert.ok(next.render().editor)
  assert.deepEqual(next.changes, [])
  assert.deepEqual(next.requests, [])
  next.options.active = 'link:other'
  next.options.peers = [{ id: 'other', name: 'Game' }]
  const confirm = all(next.render().editor).find((b) => b.props.children === 'Use these sources')
  assert.ok(confirm)
  assert.deepEqual(next.changes, [])
  confirm.props.onClick()
  await flush()
  assert.equal(next.changes[0].screen, 'link:other')
  assert.equal(next.render().selected, id)
})

test('Saving a built-in copy never starts a camera or changes the live shot', () => {
  const { options, editor, render, changes, requests } = studio()
  options.override = true
  assert.throws(() => editor('Add scene').onSave('Private', 'current'), /studio layout/)
  editor('Edit scenes').onSave('My shot', 'cameraOnly')
  assert.equal(render().list.at(-1).kind, 'cameraOnly')
  render().pick(render().list.at(-1).id)
  assert.ok(render().editor)
  assert.deepEqual(changes, [])
  assert.deepEqual(requests, [])
})

test('Leaving while a camera is being reopened releases the late feed and discards the switch', async () => {
  const pending = Promise.withResolvers()
  const { options, editor, render, requests, changes } = studio(undefined, () => pending.promise)
  options.setup.kind = 'cameraCorner'
  options.camera = camera('Host')
  editor('Add scene').onSave('Desk', 'current')
  const id = render().selected
  options.camera = undefined
  options.setup.kind = 'full'
  render().pick(id)
  assert.equal(requests[0].video.deviceId.exact, 'Host')
  options.panel = 'screens'
  render()
  const late = camera('Host')
  pending.resolve(late.stream)
  await flush()
  assert.deepEqual(changes, [])
  assert.equal(late.track.readyState, 'ended')
})

test('Delete scenes removes one saved entry at a time without cutting away from the active camera', async () => {
  const { options, render, editor, changes, requests, storage } = studio()
  const original = render().list
  editor('Add scene').onSave('Before the show', 'current')
  const inactive = render().selected
  const host = camera('Host')
  options.setup.kind = 'cameraOnly'
  options.camera = host
  editor('Add scene').onSave('Presenter', 'current')
  const active = render().selected

  const cleanup = editor('Delete scenes')
  assert.equal(cleanup.selected, active)
  assert.deepEqual(
    cleanup.entries.map((s) => s.id),
    [inactive, active],
  )
  cleanup.onDelete(inactive)
  assert.equal(options.panel, 'deleteScenes')
  assert.equal(render().selected, active)
  assert.equal(render().editor.props.selected, active)
  assert.deepEqual(
    render().editor.props.entries.map((s) => s.id),
    [active],
  )
  assert.deepEqual(studio(storage).render().list, render().list)

  render().editor.props.onDelete(active)
  assert.equal(options.panel, 'deleteScenes')
  assert.equal(render().selected, 'cameraOnly')
  assert.notEqual(render().editor.props.selected, active)
  assert.deepEqual(render().editor.props.entries, [])
  assert.deepEqual(render().list, original)
  assert.deepEqual(studio(storage).render().list, original)
  render().editor.props.onClose()
  assert.equal(options.panel, '')
  await flush()
  assert.equal(options.camera, host)
  assert.equal(host.track.readyState, 'live')
  assert.deepEqual(requests, [])
  assert.deepEqual(changes, [])
})

test('All built-ins can be hidden and restored across restarts without changing capture or saved IDs', async () => {
  const first = studio()
  const builtins = first.render().list
  const ids = builtins.map((s) => s.id)
  assert.deepEqual(first.editor('Delete scenes').hidden, [])
  for (const id of ids) {
    const before = first.render().list
    first.render().editor.props.onToggle(id)
    assert.equal(first.options.panel, 'deleteScenes')
    assert.deepEqual(
      first.render().list,
      before.filter((s) => s.id !== id),
    )
  }
  assert.deepEqual(first.render().list, [])
  first.render().editor.props.onClose()
  assert.deepEqual(first.render().list, [])

  const next = studio(first.storage)
  assert.deepEqual(next.render().list, [])
  assert.equal(next.render().hiddenName, builtins.find((s) => s.id === next.options.setup.kind).name)
  assert.deepEqual(new Set(next.editor('Delete scenes').hidden), new Set(ids))
  next.render().editor.props.onClose()
  assert.equal(next.editor('Edit scenes').selected, next.options.setup.kind)
  next.render().editor.props.onClose()
  next.editor('Add scene').onSave('Host screen', 'current')
  const saved = next.render().selected
  assert.equal(next.render().hiddenName, undefined)
  const edit = next.editor('Edit scenes')
  assert.equal(edit.selected, saved)
  edit.onSave('Demo', saved, saved)
  assert.deepEqual(
    next.render().list.map((s) => [s.id, s.name]),
    [[saved, 'Demo']],
  )

  const cleanup = next.editor('Delete scenes')
  assert.equal(cleanup.selected, saved)
  for (const id of [...ids].reverse()) {
    next.render().editor.props.onToggle(id)
    assert.equal(next.render().selected, saved)
    assert.equal(next.render().editor.props.hidden.includes(id), false)
  }
  const restored = studio(first.storage)
  assert.deepEqual(restored.render().list, [...builtins, ...next.render().editor.props.entries])
  assert.equal(restored.render().hiddenName, undefined)
  assert.deepEqual(restored.editor('Delete scenes').hidden, [])
  await flush()
  for (const session of [first, next, restored]) {
    assert.deepEqual(session.requests, [])
    assert.deepEqual(session.changes, [])
  }
})
