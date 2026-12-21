import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['src/renderer/src/components/LineupProducer.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom', './plannerPeer'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []
const text = (node) =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text(node.props.children) : String(node ?? '')
const current = {
  title: 'Game night',
  description: 'Audience picks the game.',
  segments: [{ topic: 'Gameplay', minutes: 10, link: 'https://example.com/game' }],
}
const proposal = {
  title: 'Chat runs the show',
  description: 'Pick a game and help me beat it.',
  segments: [
    { topic: 'The vote', minutes: 3, shot: 'camera', link: '', script: 'Which one should we play?' },
    { topic: 'Try it', minutes: 10, shot: 'link', link: 'https://example.com/game', script: 'Watch the red button.' },
  ],
}

// Mount the actual portal and conversation separately, including layout
// effects and unmount cleanup. Keep signalling, the peer and files local.
async function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const calls = [],
    builds = [],
    applied = [],
    partial = new Map()
  let peer,
    tree,
    portal,
    owner,
    cursor,
    chosen = 0
  const root = [],
    dialog = [],
    effects = []
  function state(initial) {
    const slots = owner,
      i = cursor++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [
      slots[i],
      (change) => {
        slots[i] = typeof change === 'function' ? change(slots[i]) : change
      },
    ]
  }
  function effect(run, deps) {
    const slots = owner,
      i = cursor++
    if (slots[i] && deps?.every((d, j) => Object.is(d, slots[i].deps[j]))) return
    effects.push(() => {
      slots[i]?.cleanup?.()
      slots[i] = { deps, cleanup: run() }
    })
  }
  function unmount(slots) {
    slots.splice(0).forEach((item) => item?.cleanup?.())
  }
  const modules = {
    react: {
      useState: state,
      useRef: (initial) => state({ current: initial })[0],
      useEffect: effect,
      useLayoutEffect: effect,
    },
    'react-dom': {
      createPortal(node) {
        portal = node
        return null
      },
    },
    './plannerPeer': {
      startPlannerPeer(callbacks) {
        peer = callbacks
        void callbacks.exchange('local offer').then(() => callbacks.status('connected'))
        return {
          close() {
            calls.push('close peer')
            // Match the real peer's synchronous final transcript on close.
            for (const [speaker, line] of partial) callbacks.transcript(speaker, line, true)
            partial.clear()
          },
        }
      },
    },
  }
  const mod = { exports: {} }
  const network = t.mock.fn(() => assert.fail('No network is used in this fixture'))
  new Function('module', 'require', 'window', 'document', 'fetch', code)(
    mod,
    (key) => modules[key] ?? require(key),
    new EventTarget(),
    { body: {} },
    network,
  )
  const props = {
    current: structuredClone(current),
    replacing: true,
    async request({ type, lineup }) {
      calls.push(type)
      if (type === 'ready') return { ready: options.ready !== false }
      if (type === 'begin') return { active: true }
      if (type === 'offer') {
        assert.equal(lineup, true)
        return { answer: 'local answer' }
      }
      if (type === 'stop') return { active: false }
      assert.fail('Unexpected request ' + type)
    },
    async build(input) {
      calls.push('build')
      builds.push(input)
      return options.build ? options.build(input) : proposal
    },
    apply: (next) => applied.push(next),
  }
  const modal = {
    open: false,
    showModal() {
      this.open = true
    },
    close() {
      this.open = false
    },
  }
  const file = {
    click() {
      chosen++
    },
  }
  const find = (type) => all(tree).find((n) => n.type === type)
  const button = (name) => all(tree).find((n) => n.type === 'button' && text(n).trim() === name)
  function render() {
    portal = undefined
    owner = root
    cursor = 0
    tree = mod.exports.LineupProducer(props)
    if (portal) {
      owner = dialog
      cursor = 0
      tree = portal.type(portal.props)
      tree.props.ref.current = modal
      const input = find('input')
      if (input) input.props.ref.current = file
    } else if (dialog.length) unmount(dialog)
    effects.splice(0).forEach((run) => run())
  }
  async function settle() {
    render()
    await flush()
    render()
  }
  async function click(name) {
    const b = button(name)
    assert.ok(b, 'Missing button ' + name)
    assert.ok(!b.props.disabled, 'Disabled button ' + name)
    b.props.onClick()
    await settle()
  }
  function field(label) {
    const parent = all(tree).find((n) => n.type === 'label' && text(n).startsWith(label))
    return all(parent).find((n) => n.type === 'textarea').props
  }
  function edit(label, value) {
    field(label).onChange({ target: { value } })
    render()
  }
  function say(speaker, line, final = true) {
    if (!final) partial.set(speaker, line)
    peer.transcript(speaker, line, final)
    render()
  }
  async function load(raw) {
    await click('Open lineup file')
    const target = { files: [new File([raw], 'lineup.json', { type: 'application/json' })], value: 'lineup.json' }
    find('input').props.onChange({ target })
    assert.equal(target.value, '')
    await settle()
  }
  t.after(() => {
    unmount(dialog)
    unmount(root)
    assert.equal(modal.open, false)
    assert.equal(network.mock.callCount(), 0)
  })
  render()
  assert.deepEqual(calls, [])
  await click('Talk to Producer')
  assert.ok(modal.open)
  return {
    click,
    button,
    field,
    edit,
    render,
    settle,
    props,
    find,
    say,
    load,
    calls,
    builds,
    applied,
    modal,
    chosen: () => chosen,
    body: () => text(tree),
  }
}

test('Build ends voice first and includes the final utterance, typed brief, links and current outline', async (t) => {
  const f = await fixture(t)
  await f.click('Start conversation')
  f.say('you', 'Let chat choose the game.')
  f.say('producer', 'How long should voting last?')
  f.say('you', 'Three minutes.', false)
  f.edit('Show brief', '  Give the winner a shout-out.  ')
  assert.ok(f.button('Open lineup file').props.disabled)
  await f.click('Build lineup')
  assert.deepEqual(f.calls, ['ready', 'begin', 'offer', 'close peer', 'stop', 'build'])
  const transcript = 'Host — Let chat choose the game.\nProducer — How long should voting last?\nHost — Three minutes.'
  assert.deepEqual(f.builds, [{ ...current, notes: transcript + '\n\nGive the winner a shout-out.' }])
  assert.match(f.body(), /Review lineup/)
  assert.match(f.body(), /2 segments · 13 min/)
  assert.match(f.body(), /Replaces the current title/)
  assert.match(f.body(), /Watch the red button/)
  assert.equal(f.find('a'), undefined)
  assert.deepEqual(f.applied, [])
  await f.click('Back')
  assert.equal(f.field('Conversation').value, transcript)
  f.edit('Conversation', 'Host — Just two minutes.')
  await f.click('Build lineup')
  assert.equal(f.builds.at(-1).notes, 'Host — Just two minutes.\n\nGive the winner a shout-out.')
  assert.deepEqual(f.applied, [])
  await f.click('Use lineup')
  assert.deepEqual(f.applied, [proposal])
  assert.equal(f.modal.open, false)
})

test('Closing, Escape and losing the off-air gate each release voice exactly once', async (t) => {
  const f = await fixture(t)
  for (const action of ['button', 'escape', 'disabled']) {
    if (!f.modal.open) await f.click('Talk to Producer')
    await f.click('Start conversation')
    if (action === 'button') await f.click('End & close')
    if (action === 'escape') {
      let prevented = false,
        stopped = false
      f.find('dialog').props.onCancel({
        preventDefault() {
          prevented = true
        },
        stopPropagation() {
          stopped = true
        },
      })
      assert.ok(prevented && stopped)
      await f.settle()
    }
    if (action === 'disabled') {
      f.props.disabled = true
      await f.settle()
    }
    assert.equal(f.modal.open, false)
  }
  assert.deepEqual(f.calls, Array(3).fill(['ready', 'begin', 'offer', 'close peer', 'stop']).flat())
  assert.deepEqual(f.applied, [])
})

test('Local JSON works with voice unavailable and does not invoke a model or open links', async (t) => {
  const f = await fixture(t, { ready: false })
  assert.ok(f.button('Start conversation').props.disabled)
  await f.load(JSON.stringify(proposal))
  assert.equal(f.chosen(), 1)
  assert.deepEqual(f.calls, ['ready'])
  assert.match(f.body(), /From file/)
  assert.match(f.body(), /Chat runs the show/)
  assert.match(f.body(), /https:\/\/example.com\/game/)
  assert.equal(f.find('a'), undefined)
  assert.deepEqual(f.applied, [])
  await f.click('Use lineup')
  assert.deepEqual(f.applied, [proposal])
  assert.deepEqual(f.calls, ['ready'])
})

test('A malformed or invalid file and a rejected build leave the current outline and briefing intact', async (t) => {
  const f = await fixture(t, {
    build: async () => {
      throw Error('Could not write a draft.')
    },
  })
  f.edit('Show brief', 'Use the current lineup')
  await f.load('{')
  assert.match(f.body(), /valid JSON/)
  await f.load(JSON.stringify({ ...proposal, schedule: true }))
  assert.match(f.body(), /unexpected fields/)
  await f.load(' '.repeat(1048577))
  assert.match(f.body(), /1 MB/)
  assert.deepEqual(f.calls, ['ready'])
  await f.click('Build lineup')
  assert.match(f.body(), /Could not write a draft/)
  assert.equal(f.field('Show brief').value, 'Use the current lineup')
  assert.deepEqual(f.props.current, current)
  assert.equal(f.button('Use lineup'), undefined)
  assert.deepEqual(f.applied, [])
})

test('An old failure cannot replace a reopened dialog, and a changed outline cannot apply a stale draft', async (t) => {
  const pending = Promise.withResolvers()
  let count = 0
  const f = await fixture(t, { build: () => (++count === 1 ? pending.promise : proposal) })
  await f.click('Build lineup')
  assert.ok(f.button('Build lineup').props.disabled)
  await f.click('Close')
  await f.click('Talk to Producer')
  f.edit('Show brief', 'New instructions')
  pending.reject(Error('Obsolete request failed.'))
  await f.settle()
  assert.doesNotMatch(f.body(), /Obsolete request/)
  assert.equal(f.field('Show brief').value, 'New instructions')
  await f.click('Build lineup')
  f.props.current = { ...current, title: 'New listing' }
  await f.settle()
  assert.ok(f.button('Use lineup').props.disabled)
  assert.match(f.body(), /outline changed/)
  await f.click('Back')
  assert.ok(f.button('Build lineup').props.disabled)
  assert.deepEqual(f.applied, [])
})

test('Typed planning works without a microphone and rejects malformed model responses before review', async (t) => {
  const f = await fixture(t, {
    ready: false,
    build: () => ({ ...proposal, segments: [{ ...proposal.segments[0], minutes: 0 }] }),
  })
  f.edit('Show brief', 'Make the first vote quick.')
  await f.click('Build lineup')
  assert.deepEqual(f.calls, ['ready', 'build'])
  assert.deepEqual(f.builds, [{ ...current, notes: 'Make the first vote quick.' }])
  assert.match(f.body(), /whole minutes/)
  assert.equal(f.button('Use lineup'), undefined)
  assert.equal(f.field('Show brief').value, 'Make the first vote quick.')
  assert.deepEqual(f.applied, [])
})
