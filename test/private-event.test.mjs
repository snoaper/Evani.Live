import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['preview/PrivateEvent.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  external: ['react', './channel'],
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []
const text = (node) =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text(node.props.children) : String(node ?? '')

const prepare = 'Prepare private event…'
const confirm = 'Create private event'
const listing = { title: 'Arcade night', description: 'Vote for the best game.', tags: ['Arcade', 'Games'] }
const thumbnail = 'data:image/jpeg;base64,ZmFrZQ=='

// Render the actual component with a deferred, in-memory calendar boundary.
// No bridge or YouTube code is loaded.
function fixture(patch) {
  const calls = [],
    selections = [],
    slots = [],
    effects = []
  const pending = Promise.withResolvers()
  let index, tree, dirty
  function useState(value) {
    const n = index++
    if (!(n in slots)) slots[n] = value
    return [
      slots[n],
      (next) => {
        if (!Object.is(slots[n], next)) dirty = true
        slots[n] = next
      },
    ]
  }
  function useLayoutEffect(run, deps) {
    const n = index++
    if (slots[n] && deps.every((d, i) => Object.is(slots[n].deps[i], d))) return
    effects.push(() => {
      slots[n]?.cleanup?.()
      slots[n] = { deps, cleanup: run() }
    })
  }
  const modules = {
    react: { ...require('react'), useState, useLayoutEffect, useRef: (initial) => useState({ current: initial })[0] },
    './channel': {
      request: (...args) => {
        calls.push(args)
        return pending.promise
      },
    },
  }
  const mod = { exports: {} }
  new Function('module', 'require', code)(mod, (key) => modules[key] ?? require(key))
  const props = {
    accountRevision: 'rev',
    channel: 'Test channel',
    listing,
    thumbnail,
    categoryId: '20',
    latency: 'ultraLow',
    audience: 'general',
    disabled: false,
    onCreated: (...args) => selections.push(args),
    ...patch,
  }
  function render(change) {
    Object.assign(props, change)
    let remaining = 10
    do {
      assert.ok(remaining--, 'render did not settle')
      index = 0
      dirty = false
      tree = mod.exports.PrivateEvent(props)
      effects.splice(0).forEach((fn) => fn())
    } while (dirty)
  }
  function get(type, label) {
    return all(tree).find((n) => n.type === type && (!label || text(n) === label))?.props
  }
  function click(label) {
    const button = get('button', label)
    assert.ok(button && !button.disabled, 'Cannot click ' + label)
    const result = button.onClick()
    render()
    return result
  }
  function edit(type, value) {
    get(type).onChange({ target: { value } })
    render()
  }
  function result(change) {
    const event = {
      ...calls[0][1].fields,
      id: 'testVideo01',
      version: 'ver1',
      watchUrl: 'https://www.youtube.com/watch?v=testVideo01',
      autoStart: true,
      canUse: true,
      instant: false,
      ...change,
    }
    pending.resolve({ event, warning: 'Check the thumbnail.' })
    return event
  }
  render()
  return {
    calls,
    selections,
    pending,
    render,
    get,
    click,
    edit,
    result,
    content: () => text(tree),
    unmount: () => slots.forEach((s) => s?.cleanup?.()),
  }
}

test('private event requires a second click and schedules only the reviewed fields on the current channel', async () => {
  const f = fixture()
  f.click(prepare)
  assert.match(f.content(), /real private event on YouTube/)
  assert.match(f.content(), /Arcade night/)
  assert.match(f.content(), /Ultra-low latency/)
  assert.match(f.content(), /Not made for kids · Gaming/)
  assert.equal(f.get('img').src, thumbnail)
  assert.equal(f.calls.length, 0)
  f.click('Cancel')
  assert.equal(f.calls.length, 0)
  f.click(prepare)
  // Recreating the equivalent listing on a meter refresh preserves the review.
  f.render({ listing: { ...listing, tags: [...listing.tags] } })
  f.edit('input', '2000-01-01T10:00')
  assert.equal(f.get('button', confirm).disabled, true)
  f.edit('input', '2099-06-01T18:00')
  f.edit('select', '+02:00')
  const doubleClick = f.get('button', confirm).onClick
  const send = f.click(confirm)
  await doubleClick()
  assert.deepEqual(f.calls, [
    [
      'calendar',
      {
        action: 'create',
        confirm: 'SCHEDULE',
        accountRevision: 'rev',
        fields: {
          title: listing.title,
          description: listing.description,
          start: '2099-06-01T16:00:00.000Z',
          privacy: 'private',
          madeForKids: false,
        },
        extras: { tags: 'Arcade, Games', thumbnail, categoryId: '20', latency: 'ultraLow' },
      },
    ],
  ])
  assert.equal(f.selections.length, 0)
  const event = f.result()
  await send
  assert.deepEqual(f.selections, [[event, 'Check the thumbnail.']])
})

test('while creating, lock competing lookups and never report uncertainty after a confirmed creation', async () => {
  const changes = []
  const f = fixture({ onCreating: (value) => changes.push(value) })
  f.click(prepare)
  const sent = f.click(confirm)
  assert.deepEqual(changes, [true])
  f.result()
  await sent
  f.render({ disabled: true })
  f.render({ disabled: false })
  assert.deepEqual(changes, [true, false])
  assert.doesNotMatch(f.content(), /may already exist/)
  assert.equal(f.selections.length, 1)
  assert.equal(f.get('button', prepare), undefined)
})

test('incomplete or disabled drafts never send and stale confirmation cannot act on newer settings', () => {
  for (const patch of [
    { listing: undefined },
    { listing: { ...listing, title: '  ' } },
    { audience: '' },
    { accountRevision: '' },
    { channel: '' },
    { disabled: true },
  ]) {
    const f = fixture(patch)
    assert.equal(f.get('button', prepare).disabled, true)
    f.get('button', prepare).onClick()
    f.render()
    assert.equal(f.get('button', confirm), undefined)
    assert.equal(f.calls.length, 0)
  }
  for (const patch of [
    { listing: { ...listing, title: 'New' } },
    { thumbnail: '' },
    { categoryId: '10' },
    { latency: 'low' },
    { audience: 'kids' },
    { accountRevision: 'new' },
    { disabled: true },
  ]) {
    const f = fixture()
    f.click(prepare)
    const stale = f.get('button', confirm).onClick
    f.render(patch)
    stale()
    assert.equal(f.get('button', confirm), undefined)
    assert.equal(f.calls.length, 0)
  }
})

test('a different account, edited listing or unmounted format rejects late replies', async () => {
  for (const change of [
    (f) => f.render({ accountRevision: 'new' }),
    (f) => f.render({ listing: { ...listing, tags: [] } }),
    (f) => f.unmount(),
  ]) {
    const f = fixture({ audience: 'kids' })
    f.click(prepare)
    const send = f.click(confirm)
    assert.equal(f.calls[0][1].fields.madeForKids, true)
    const delay = Date.parse(f.calls[0][1].fields.start) - Date.now()
    assert.ok(delay >= 14 * 60000 && delay <= 16 * 60000)
    change(f)
    f.result()
    await send
    assert.deepEqual(f.selections, [])
  }
})

test('an uncertain creation or a mismatched reply never selects or retries', async () => {
  for (const change of [
    null,
    { privacy: 'public' },
    { start: '2099-01-01T00:00Z' },
    { madeForKids: true },
    { id: 'different01' },
    { title: 'Other' },
    { instant: true },
    { autoStart: false },
    { canUse: false },
  ]) {
    const f = fixture()
    f.click(prepare)
    const stale = f.get('button', confirm).onClick
    const send = f.click(confirm)
    if (!change) f.pending.reject(new Error('Timeout'))
    else f.result(change)
    await send
    f.render()
    await stale()
    assert.match(f.content(), /Check Schedules/)
    assert.equal(f.get('button', confirm), undefined)
    assert.deepEqual(f.selections, [])
    assert.equal(f.calls.length, 1)
  }
})

test('bridge rejection or a malformed response never claims a confirmed schedule', async () => {
  for (const result of [{ error: 'Channel changed.' }, 'invalid', {}, { event: null }]) {
    const f = fixture()
    f.click(prepare)
    const send = f.click(confirm)
    f.pending.resolve(result)
    await send
    f.render()
    assert.match(f.content(), /Check Schedules/)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.selections, [])
  }
})
