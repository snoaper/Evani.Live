import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['src/renderer/src/components/Teleprompter.tsx'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
  jsx: 'automatic',
  external: ['react'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const initial = 'Hi\nteleprompter world!'
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.001, actual + ' vs ' + expected)

// Drive the component's real controls and animation with deterministic frame
// timestamps and unequal, fractional word widths. No browser or camera.
function fixture(props = {}, storage = new Map()) {
  const values = [],
    effects = [],
    frames = new Map()
  let cursor,
    next = 0,
    nodes,
    observer
  const runtime = {
    ...require('react'),
    useState(initial) {
      const i = cursor++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], (v) => (values[i] = v)]
    },
    useRef(initial) {
      return (values[cursor++] ??= { current: initial })
    },
    useMemo(fn, deps) {
      const i = cursor++
      if (!values[i] || deps.some((d, j) => d !== values[i].deps[j])) values[i] = { deps, value: fn() }
      return values[i].value
    },
    useLayoutEffect(fn, deps) {
      const i = cursor++
      if (values[i] && deps.every((d, j) => d === values[i].deps[j])) return
      effects.push(() => {
        values[i]?.cleanup?.()
        values[i] = { deps, cleanup: fn() }
      })
    },
  }
  const api = {
    track: {
      clientWidth: 3440,
      getBoundingClientRect() {
        return { left: 72, width: this.clientWidth }
      },
      setPointerCapture(id) {
        this.id = id
      },
      hasPointerCapture(id) {
        return this.id === id
      },
    },
    dialog: {
      showModal() {
        this.open = true
      },
      close() {
        this.open = false
      },
    },
    editor: {},
    saved: storage,
    frames,
    row: {
      style: {},
      children: [],
      getBoundingClientRect() {
        const shift = Number(this.style.transform?.match(/\(([-.0-9]+)px/)?.[1] || 0)
        return { left: 72 + (parseFloat(this.style.left) * api.track.clientWidth) / 100 + shift }
      },
    },
    render() {
      cursor = 0
      nodes = []
      const reader = mod.exports.Teleprompter({ identity: 'A', initial, ...props })
      api.key = reader.key
      const markup = reader.type(reader.props)
      function visit(el) {
        if (Array.isArray(el)) return el.forEach(visit)
        if (!isValidElement(el)) return
        const p = el.props
        nodes.push(el)
        if (p.className === 'tp-track') p.ref.current = api.track
        if (el.type === 'dialog') p.ref.current = api.dialog
        if (el.type === 'textarea') p.ref.current = api.editor
        if (p.className === 'tp-line') {
          p.ref.current = api.row
          api.row.style.left = p.style.left
          if (api.words !== p.children) {
            api.words = p.children
            let x = 0
            api.row.children = api.words.map(({ props: { children } }) => {
              const word = children[1].props.children
              const offset = x,
                width = word.length * 15.25 + 0.125
              x += width + 8.5
              return {
                word,
                setAttribute() {
                  this.active = true
                },
                removeAttribute() {
                  this.active = false
                },
                getBoundingClientRect() {
                  return { left: api.row.getBoundingClientRect().left + offset, width }
                },
              }
            })
          }
        }
        visit(p.children)
      }
      visit(markup)
      while (effects.length) effects.shift()()
      return renderToStaticMarkup(markup)
    },
    find(name) {
      return nodes.find((n) => n.type === name || n.props['aria-label'] === name || n.props.className === name)?.props
    },
    click(name) {
      const p = nodes.find(
        (n) => n.type === 'button' && (n.props['aria-label'] === name || [n.props.children].flat().includes(name)),
      ).props
      assert.ok(!p.disabled)
      p.onClick()
      api.render()
    },
    frame(ms) {
      const pending = [...frames.values()]
      frames.clear()
      for (const cb of pending) cb(ms)
    },
    check(word, x) {
      const selected = api.row.children.filter((c) => c.active)
      assert.equal(selected.length, 1)
      assert.equal(selected[0].word, word)
      const rect = selected[0].getBoundingClientRect()
      closeTo(rect.left + rect.width / 2 - 72, x)
      closeTo((parseFloat(api.find('tp-marker').style.left) * api.track.clientWidth) / 100, x)
    },
    resize(width) {
      api.track.clientWidth = width
      observer()
    },
    edit(text) {
      api.click('Edit script')
      assert.equal(api.dialog.open, true)
      api.editor.value = text
      api.find('form').onSubmit({ preventDefault() {} })
      assert.equal(api.dialog.open, false)
      return api.render()
    },
    speed(n) {
      api.find('Reading speed').onChange({ target: { value: String(n), valueAsNumber: n } })
      api.render()
    },
    pace(value) {
      api.find('Teleprompter pace').onChange({ target: { value } })
      api.render()
    },
    unmount() {
      for (const item of values) item?.cleanup?.()
    },
  }
  const mod = { exports: {} }
  new Function(
    'module',
    'require',
    'localStorage',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'ResizeObserver',
    code,
  )(
    mod,
    (key) => (key === 'react' ? runtime : require(key)),
    { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    (fn) => {
      frames.set(++next, fn)
      return next
    },
    (id) => frames.delete(id),
    class {
      constructor(cb) {
        observer = cb
      }
      observe() {}
      disconnect() {
        observer = null
      }
    },
  )
  api.render()
  return api
}

test('the first word is under the lens on ultrawide and laptop layouts, including drag, nudges and centering', () => {
  const f = fixture()
  f.check('Hi', 1720)
  assert.equal(f.frames.size, 0)
  f.resize(1280)
  f.check('Hi', 640)
  const pointer = { currentTarget: f.track, pointerId: 7, isPrimary: true, button: 0, clientX: 72 + 400 }
  f.find('Camera alignment').onPointerDown(pointer)
  f.render()
  f.check('Hi', 400)
  f.find('Camera alignment').onPointerMove({ ...pointer, clientX: 72 + 493 })
  f.render()
  f.check('Hi', 493)
  f.find('Camera alignment').onKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} })
  f.render()
  f.check('Hi', 494)
  f.click('Center')
  f.check('Hi', 640)
})

test('150 WPM centers unequal words, pauses, stops on the last word and restarts from the first', () => {
  const f = fixture()
  f.click('Play')
  for (let t = 0; t <= 600; t += 100) f.frame(t)
  f.check('teleprompter', 1720)
  f.click('Pause')
  f.check('teleprompter', 1720)
  assert.equal(f.frames.size, 0)
  f.click('Play')
  for (let t = 2000; t <= 2600; t += 100) f.frame(t)
  f.render()
  f.check('world!', 1720)
  assert.equal(f.frames.size, 0)
  f.click('Play')
  f.check('Hi', 1720)
  f.click('Restart')
  f.check('Hi', 1720)
  f.unmount()
  assert.equal(f.frames.size, 0)
})

test('a slower speed keeps the script readable and a suspended tab never jumps to the end', () => {
  const f = fixture()
  f.speed(60)
  f.click('Play')
  for (let t = 0; t <= 600; t += 100) f.frame(t)
  f.check('Hi', 1720)
  f.frame(60_000)
  f.check('Hi', 1720)
  for (let t = 60100; t <= 60800; t += 100) f.frame(t)
  f.check('teleprompter', 1720)
  f.click('Edit script')
  assert.equal(f.frames.size, 0)
  f.editor.value = 'Cancelled'
  f.click('Cancel')
  f.check('teleprompter', 1720)
})

test('scripts are scoped to a show, speed and alignment are shared, demo changes never touch storage', () => {
  const storage = new Map()
  const a = fixture({}, storage)
  a.speed(110)
  a.find('Camera alignment').onPointerDown({
    currentTarget: a.track,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 72 + 875,
  })
  const html = a.edit('Hello\n\n <script>   there')
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  a.check('Hello', 875)
  const reopened = fixture({ identity: 'A' }, storage)
  reopened.check('Hello', 875)
  reopened.click('Edit script')
  assert.equal(reopened.editor.value, 'Hello\n\n <script>   there')
  const b = fixture({ identity: 'B' }, storage)
  b.check('Hi', 875)
  assert.equal(b.find('Reading speed').value, 110)
  const before = new Map(storage)
  const demo = fixture({ identity: 'demo' }, storage)
  demo.check('Hi', 1720)
  assert.equal(demo.find('Reading speed').value, 150)
  demo.edit('Example')
  demo.speed(80)
  demo.click('Center')
  assert.deepEqual(storage, before)
})

test('voice mode follows the host, freezes on silence and resumes at the same camera position', () => {
  const host = { current: null }
  const options = { host, listening: false, initial: 'Welcome to my studio today' }
  const f = fixture(options)
  f.pace('voice')
  f.click('Play')
  assert.equal(host.current, null)
  assert.match(f.render(), /Waiting for Producer/)
  options.listening = true
  f.render()
  const receive = host.current
  receive('Wel', true)
  f.check('Welcome', 1720)
  receive('come to', false)
  f.check('my', 1720)
  f.frame(90000)
  receive(' a quick detour', false)
  f.check('my', 1720)
  f.click('Pause')
  receive(' my studio', false)
  f.check('my', 1720)
  f.click('Play')
  host.current('my', true)
  f.check('studio', 1720)
  options.listening = false
  f.render()
  assert.equal(host.current, null)
  options.listening = true
  f.render()
  host.current('studio', true)
  f.check('today', 1720)
  f.click('Restart')
  host.current('Welcome', true)
  f.check('to', 1720)
  f.pace('wpm')
  assert.equal(host.current, null)
  f.check('to', 1720)
  assert.equal(f.find('Reading speed').value, 150)
  assert.ok(!JSON.stringify([...f.saved]).includes('detour'))
})

test('voice reaches the final word, replays, and leaves no subscription on edit or close', () => {
  const host = { current: null }
  const f = fixture({ host, listening: true })
  f.pace('voice')
  f.click('Play')
  host.current('Hi teleprompter world', true)
  f.render()
  f.check('world!', 1720)
  assert.equal(host.current, null)
  f.click('Play')
  f.check('Hi', 1720)
  f.edit('First second')
  assert.equal(host.current, null)
  f.click('Play')
  host.current('First', true)
  f.check('second', 1720)
  f.unmount()
  assert.equal(host.current, null)
  const demo = fixture({ identity: 'demo', initial: 'One two three four' })
  demo.pace('voice')
  demo.click('Play')
  demo.click('Simulate phrase')
  demo.check('four', 1720)
  assert.equal(demo.saved.size, 0)
})

test('empty scripts disable playback and unavailable storage keeps changes in memory', () => {
  const blocked = () => {
    throw Error('Storage disabled')
  }
  const f = fixture({ initial: '' }, { get: blocked, set: blocked })
  assert.equal(f.find('tp-play').disabled, true)
  assert.match(f.edit('Private only'), /Storage unavailable/)
  f.check('Private', 1720)
  assert.equal(f.find('tp-play').disabled, false)
})

test('guided segments own their text, share user settings and never replace the standalone script', () => {
  const storage = new Map()
  const manual = fixture({}, storage)
  manual.edit('Private standalone text')
  manual.speed(110)
  manual.unmount()
  const edits = []
  const guided = { title: 'Opening <demo>', paused: false, autoPlay: false }
  const f = fixture({ guided, initial: 'Prepared intro', onSave: (text) => edits.push(text) }, storage)
  assert.notEqual(f.key, manual.key)
  assert.match(f.render(), /Opening &lt;demo&gt;/)
  assert.doesNotMatch(f.render(), /standalone/)
  assert.equal(f.find('Reading speed').value, 110)
  assert.equal(f.frames.size, 0)
  f.check('Prepared', 1720)
  f.edit('Edited introduction')
  f.check('Edited', 1720)
  assert.deepEqual(edits, ['Edited introduction'])
  assert.doesNotMatch(JSON.stringify([...storage]), /Edited|Prepared/)
  f.speed(165)
  f.unmount()
  const next = fixture({ identity: 'B', guided, initial: 'Another topic' }, storage)
  assert.notEqual(next.key, f.key)
  next.check('Another', 1720)
  const reopened = fixture({}, storage)
  reopened.check('Private', 1720)
  assert.equal(reopened.find('Reading speed').value, 165)
})

test('guided edits reject oversized text and private credentials without replacing the saved words', () => {
  const saved = []
  const guided = { title: 'Intro', paused: false, autoPlay: false }
  const f = fixture({ guided, onSave: s => saved.push(s) })
  f.click('Edit script')
  for (const value of ['x'.repeat(12001), 'password: FakeValue1234']) {
    f.editor.value = value
    f.find('form').onSubmit({ preventDefault() {} })
    assert.match(f.render(), /remove credentials/)
    assert.ok(f.dialog.open)
  }
  assert.deepEqual(saved, [])
  f.click('Cancel')
  f.check('Hi', 1720)
})

test('a guided hold preserves fractional WPM progress and respects manual pause and completion', () => {
  const guided = { title: 'Intro', paused: false, autoPlay: true }
  const f = fixture({ guided })
  assert.equal(f.frames.size, 1)
  for (let t = 0; t <= 400; t += 100) f.frame(t)
  const midway = f.row.style.transform
  guided.paused = true
  assert.match(f.render(), /hidden=""/)
  assert.equal(f.frames.size, 0)
  f.frame(30_000)
  guided.paused = false
  f.render()
  assert.equal(f.find('Private teleprompter').hidden, false)
  f.frame(60_000)
  assert.equal(f.row.style.transform, midway)
  f.frame(60_100)
  f.check('teleprompter', 1720)
  f.click('Pause')
  guided.paused = true
  f.render()
  guided.paused = false
  f.render()
  assert.equal(f.frames.size, 0)
  f.click('Play')
  for (let t = 0; t <= 700; t += 100) f.frame(t)
  f.render()
  f.check('world!', 1720)
  guided.paused = true
  f.render()
  guided.paused = false
  f.render()
  assert.equal(f.frames.size, 0)
  const empty = fixture({ guided, initial: '   ' })
  assert.equal(empty.frames.size, 0)
  assert.equal(empty.find('tp-play').disabled, true)
})

test('voice following starts only when a guided segment is visible and ignores stale callbacks', () => {
  const guided = { title: 'Demo', paused: true, autoPlay: true }
  const host = { current: null }
  const f = fixture({ guided, host, listening: true }, new Map([['evani-teleprompter-v1:pace', 'voice']]))
  assert.equal(host.current, null)
  guided.paused = false
  f.render()
  const old = host.current
  old('Hi', true)
  f.check('teleprompter', 1720)
  guided.paused = true
  f.render()
  assert.equal(host.current, null)
  old(' teleprompter world', false)
  guided.paused = false
  f.render()
  old(' teleprompter world', false)
  f.check('teleprompter', 1720)
  host.current('teleprompter', true)
  f.check('world!', 1720)
  f.unmount()
  assert.equal(host.current, null)
})

test('holding a guided segment releases the modal and restores the unsaved draft on return', () => {
  const guided = { title: 'Intro', paused: false, autoPlay: true }
  const f = fixture({ guided })
  f.click('Edit script')
  f.editor.value = 'Still editing'
  guided.paused = true
  f.render()
  assert.equal(f.dialog.open, false)
  guided.paused = false
  f.render()
  assert.equal(f.dialog.open, true)
  assert.equal(f.editor.value, 'Still editing')
  f.click('Cancel')
  assert.equal(f.frames.size, 0)
  f.check('Hi', 1720)
})
