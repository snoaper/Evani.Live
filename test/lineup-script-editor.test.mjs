import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['preview/Lineup.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: [
    'react',
    'react-dom',
    './calendarClient',
    './planVoice',
    './speakingClient',
    '../src/renderer/src/components/*',
  ],
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []
const text = (node) =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text(node.props.children) : String(node ?? '')

// Exercise the real editor, shot checks, Producer snapshot and undated save.
// The renderer stops at the Producer and monitor boundaries, without devices.
function fixture(t, camera) {
  const slots = [],
    effects = [],
    saves = []
  let index, tree, dirty
  function useState(initial) {
    const i = index++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [
      slots[i],
      (value) => {
        const next = typeof value === 'function' ? value(slots[i]) : value
        if (!Object.is(slots[i], next)) dirty = true
        slots[i] = next
      },
    ]
  }
  function useEffect(run, deps) {
    const i = index++
    if (slots[i] && deps?.every((d, j) => Object.is(d, slots[i].deps[j]))) return
    effects.push(() => {
      slots[i]?.cleanup?.()
      slots[i] = { deps, cleanup: run() }
    })
  }
  t.after(() => slots.forEach((s) => s?.cleanup?.()))
  function LineupProducer() {}
  const modules = {
    react: {
      useState,
      useRef: (initial) => useState({ current: initial })[0],
      useEffect,
      useLayoutEffect: useEffect,
      useMemo: (fn) => fn(),
    },
    'react-dom': { createPortal: (node) => node },
    '../src/renderer/src/components/LineupProducer': { LineupProducer },
    '../src/renderer/src/components/Teleprompter': {},
    './calendarClient': { useDraftImage: () => undefined },
    './planVoice': {},
    './speakingClient': {},
  }
  const mod = { exports: {} }
  new Function('module', 'require', 'document', code)(mod, (key) => modules[key] ?? require(key), { body: {} })
  const props = {
    booking: { channelId: '', studio: { title: 'Test show', description: 'Two parts' } },
    initial: [
      { topic: 'Opening', target: 'camera', script: 'Hello', link: '' },
      { topic: 'Demo', target: 'link', script: '', link: 'https://example.com/demo' },
    ],
    sources: { camera, screens: [], ready: () => false },
    preview() {},
    save: (agenda, segments) => saves.push({ agenda, segments }),
  }
  function settle() {
    let remaining = 10
    do {
      assert.ok(remaining--, 'Lineup render did not settle')
      dirty = false
      index = 0
      tree = mod.exports.Lineup(props)
      tree.props.ref.current ??= { showModal() {}, close() {} }
      effects.splice(0).forEach((fn) => fn())
    } while (dirty)
  }
  function click(name) {
    const b = all(tree).find(
      (n) => n.type === 'button' && (name instanceof RegExp ? name.test(text(n)) : text(n).trim() === name),
    )
    assert.ok(b, 'Missing button ' + name)
    assert.ok(!b.props.disabled)
    b.props.onClick()
    settle()
  }
  const editor = () =>
    all(all(tree).find((n) => n.props.className === 'el-readthrough')).find((n) => n.type === 'textarea')
  const sidebar = () =>
    all(all(tree).find((n) => n.props.className === 'el-details')).find((n) => n.type === 'textarea')
  function edit(value, field = editor()) {
    field.props.onFocus?.()
    field.props.onChange({ target: { value } })
    settle()
  }
  settle()
  const producer = () => all(tree).find((n) => n.type === LineupProducer).props
  assert.ok(all(tree).some((n) => n.type === 'div' && n.props.ref && n.props.ref === producer().dock))
  return { editor, sidebar, edit, click, saves, current: () => producer().current }
}

test('Mac private script stays editable when cleared and follows the selected segment through Producer and save', (t) => {
  const f = fixture(t)
  const field = f.editor()
  assert.ok(field, 'Missing editable script in the large preview')
  assert.equal(f.sidebar(), undefined)
  assert.equal(field.props['aria-label'], 'Private script')
  assert.equal(field.props.maxLength, 12000)
  assert.equal(field.props.value, 'Hello')
  f.edit('')
  assert.equal(f.editor().key, field.key)
  assert.equal(f.editor().props.value, '')
  assert.equal(f.current().segments[0].script, '')
  const revised = 'Who wins?\n\nLet’s try it.'
  f.edit(revised)
  f.click(/Demo/)
  assert.equal(f.current().selected, 2)
  assert.equal(f.editor().props.value, '')
  f.edit('Look closely.')
  f.click(/Opening/)
  assert.equal(f.current().selected, 1)
  assert.equal(f.editor().props.value, revised)
  assert.deepEqual(
    f.current().segments.map((s) => s.script),
    [revised, 'Look closely.'],
  )
  assert.equal(f.saves.length, 0)
  f.click('Save lineup')
  assert.deepEqual(
    f.saves[0].segments.map((s) => s.script),
    [revised, 'Look closely.'],
  )
  assert.doesNotMatch(JSON.stringify(f.saves[0].agenda), /Who wins|Look closely/)
})

test('Mac can edit a private script alongside a working camera and switch back to picture', (t) => {
  const camera = {
    readyState: 3,
    videoWidth: 1280,
    videoHeight: 720,
    srcObject: { getVideoTracks: () => [{ readyState: 'live', enabled: true }] },
  }
  const f = fixture(t, camera)
  f.click('Script')
  f.edit('Quiet on set.')
  f.click('Picture')
  assert.equal(f.editor(), undefined)
  assert.equal(f.current().segments[0].shot, 'camera')
  assert.equal(f.sidebar().props.value, 'Quiet on set.')
  f.edit('Take two.', f.sidebar())
  f.click('Script')
  assert.equal(f.editor().props.value, 'Take two.')
})
