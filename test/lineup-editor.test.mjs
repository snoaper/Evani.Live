import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['src/renderer/src/components/LineupEditor.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []
const text = (node) =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text(node.props.children) : String(node ?? '')

// Render the actual controls and validation against an isolated bridge. No
// show window, external page, computer source or broadcast is opened here.
async function fixture(segments, planId) {
  const values = [],
    effects = [],
    calls = [],
    windows = [],
    refreshed = []
  let index,
    tree,
    closed = false
  const hooks = {
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = initial
      return [
        values[i],
        (next) => {
          values[i] = typeof next === 'function' ? next(values[i]) : next
        },
      ]
    },
    useRef(initial) {
      const i = index++
      return (values[i] ??= { current: initial })
    },
    useEffect(effect, deps) {
      const i = index++
      if (values[i] && deps.every((d, j) => Object.is(d, values[i][j]))) return
      values[i] = deps
      effects.push(effect)
    },
  }
  const studio = {
    async lineup(request) {
      calls.push(request)
      if (request.op === 'load') return { ok: true, segments, revision: 'initial' }
      return { ok: true, segments: request.segments, revision: 'next' }
    },
    async segmentWindow(action, url) {
      windows.push([action, url])
      const open = action === 'preview' || action === 'show'
      return { open, ready: open }
    },
    async liveRefresh(pid) {
      refreshed.push(pid)
    },
  }
  const mod = { exports: {} }
  new Function('module', 'require', 'window', 'document', 'requestAnimationFrame', code)(
    mod,
    (key) => (key === 'react' ? hooks : key === 'react-dom' ? { createPortal: (node) => node } : require(key)),
    { studio },
    { body: {} },
    (fn) => fn(),
  )
  function render() {
    index = 0
    tree = mod.exports.LineupEditor({
      pid: 'project',
      planId,
      title: 'Example show',
      close: () => {
        closed = true
      },
    })
    tree.props.ref.current = { showModal() {}, close() {} }
    effects.splice(0).forEach((effect) => effect())
  }
  const field = (name) => all(tree).find((n) => n.type === name || (n.type === 'input' && n.props.type === name))
  const button = (name) =>
    all(tree).find((n) => n.type === 'button' && (text(n) === name || n.props['aria-label'] === name))
  const edit = (name, value) => {
    field(name).props.onChange({ target: { value } })
    render()
  }
  async function click(name) {
    const b = button(name)
    assert.ok(b, 'missing button ' + name)
    assert.ok(!b.props.disabled, 'disabled button ' + name)
    b.props.onClick()
    await flush()
    render()
  }
  render()
  await flush()
  render()
  return { click, button, field, edit, studio, calls, windows, refreshed, closed: () => closed, body: () => text(tree) }
}

test('Windows lineup rehearses the ordered show, with private scripts and explicit link previews', async () => {
  const opening = { topic: 'Opening', target: '@keep' }
  const demo = { topic: 'Demo', target: '@link', link: 'https://example.com/demo', script: 'Private speaking notes' }
  const f = await fixture([opening, demo], 'plan')
  assert.deepEqual(f.calls, [{ op: 'load', planId: 'plan' }])
  await f.click('Move segment down')
  assert.equal(f.field('text').props.value, opening.topic)
  await f.click('+ Add segment')
  f.edit('text', '  Ask    chat  ')
  f.edit('select', '@camera')
  f.edit('url', 'https://example.com/poll')
  f.edit('textarea', 'Thank regulars')
  await f.click('Rehearse')
  assert.match(f.body(), /Private speaking notes/)
  assert.doesNotMatch(text(f.field('ol')), /Private speaking notes|example\.com|Thank regulars/)
  assert.deepEqual(f.windows, [['status', undefined]])
  await f.click('Preview link')
  assert.deepEqual(f.windows.at(-1), ['preview', demo.link])
  assert.deepEqual(f.refreshed, ['project'])
  await f.click('Bring window forward ↗')
  await f.click('Next segment →')
  assert.equal(text(f.field('h3')), 'Opening')
  await f.click('← Previous')
  assert.equal(text(f.field('h3')), 'Demo')
  await f.click('Edit segment')
  f.edit('textarea', 'New notes')
  await f.click('Save lineup')
  assert.deepEqual(f.calls.at(-1), {
    op: 'save',
    planId: 'plan',
    revision: 'initial',
    segments: [
      { ...demo, script: 'New notes' },
      opening,
      { topic: 'Ask chat', target: '@camera', link: 'https://example.com/poll', script: 'Thank regulars' },
    ],
  })
  assert.match(f.body(), /Load today’s plan/)
  await f.click('Remove')
  await f.click('Cancel')
  assert.equal(f.field('text').props.value, 'Demo')
  await f.click('Remove')
  await f.click('Remove segment')
  await f.click('Save lineup')
  assert.equal(f.calls.at(-1).revision, 'next')
  assert.equal(f.calls.at(-1).segments.length, 2)
  await f.click('Close lineup')
  assert.ok(f.closed())
})

test('Empty project lineup blocks malformed and sensitive input, preserves unsaved work on a stale save', async () => {
  const f = await fixture([])
  assert.deepEqual(f.calls, [{ op: 'load', planId: undefined }])
  await f.click('Add first segment')
  f.edit('text', 'Game')
  f.edit('select', '@link')
  await f.click('Rehearse')
  assert.match(f.body(), /include a link/)
  for (const url of ['http://example.com', 'https://example.com/?token=sample-text-only']) {
    f.edit('url', url)
    assert.ok(f.button('Preview link').props.disabled)
    await f.click('Save lineup')
    assert.match(f.body(), /without login details/)
  }
  f.edit('url', 'https://example.com/')
  f.edit('textarea', 'Example\u202e')
  await f.click('Save lineup')
  assert.match(f.body(), /hidden characters/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.windows.length, 1)
  f.edit('textarea', 'Keep this edit')
  f.studio.lineup = async () => ({ ok: false, error: 'Lineup changed.' })
  await f.click('Save lineup')
  assert.match(f.body(), /Lineup changed/)
  await f.click('Close lineup')
  await f.click('Cancel')
  assert.equal(f.field('textarea').props.value, 'Keep this edit')
  assert.equal(f.closed(), false)
  await f.click('Close lineup')
  await f.click('Discard changes')
  assert.ok(f.closed())
})
