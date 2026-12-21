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

// Mount the header control and its in-editor dock separately, including
// layout effects and unmount cleanup. Keep signalling, the peer and files local.
async function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const calls = [],
    requests = [],
    builds = [],
    applied = [],
    updates = [],
    partial = new Map()
  let peer,
    tree,
    header,
    portal,
    owner,
    cursor,
    peerStarts = 0,
    chosen = 0
  const dock = {},
    root = [],
    panel = [],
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
      createPortal(node, container) {
        assert.equal(container, dock, 'Producer must render in the lineup, never over the studio')
        portal = node
        return null
      },
    },
    './plannerPeer': {
      LINEUP_UPDATE_BYTES: 480,
      startPlannerPeer(callbacks) {
        peerStarts++
        peer = callbacks
        void callbacks.exchange('local offer').then(() => callbacks.status('connected'))
        return {
          lineup(content) {
            updates.push(JSON.parse(content))
          },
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
    dock: { current: dock },
    revision: (options.current ?? current).segments,
    current: structuredClone(options.current ?? current),
    replacing: true,
    async request(command) {
      requests.push(structuredClone(command))
      const { type, lineup } = command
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
  const file = {
    click() {
      chosen++
    },
  }
  const find = (type) => all(tree).find((n) => n.type === type)
  const button = (name) => all([header, tree]).find((n) => n.type === 'button' && text(n).trim() === name)
  function render() {
    portal = undefined
    owner = root
    cursor = 0
    header = mod.exports.LineupProducer(props)
    tree = undefined
    if (portal) {
      owner = panel
      cursor = 0
      tree = portal.type(portal.props)
      assert.equal(tree.type, 'section')
      assert.equal(tree.props['aria-label'], 'Lineup Producer')
      assert.equal(find('dialog'), undefined)
      const input = find('input')
      if (input) input.props.ref.current = file
    } else if (panel.length) unmount(panel)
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
    unmount(panel)
    unmount(root)
    assert.equal(network.mock.callCount(), 0)
  })
  render()
  assert.deepEqual(calls, [])
  await click('Talk to Producer')
  assert.ok(portal)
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
    requests,
    updates,
    peerStarts: () => peerStarts,
    builds,
    applied,
    open: () => !!portal,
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
  assert.equal(f.open(), false)
})

test('Closing from either control, Escape and losing the off-air gate each release voice once', async (t) => {
  const f = await fixture(t)
  for (const action of ['button', 'header', 'escape', 'disabled']) {
    if (!f.open()) await f.click('Talk to Producer')
    assert.equal(f.button('Close Producer').props['aria-expanded'], true)
    await f.click('Start conversation')
    if (action === 'button') await f.click('End & close')
    if (action === 'header') await f.click('Close Producer')
    if (action === 'escape') {
      let prevented = false,
        stopped = false
      f.find('section').props.onKeyDown({
        key: 'Escape',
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
    assert.equal(f.open(), false)
    assert.equal(f.button('Talk to Producer').props['aria-expanded'], false)
  }
  assert.deepEqual(f.calls, Array(4).fill(['ready', 'begin', 'offer', 'close peer', 'stop']).flat())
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

test('A reopened panel ignores old failures and can start or build again after declining a stale draft', async (t) => {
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
  assert.match(f.body(), /changed/i)
  await f.click('Back')
  assert.ok(!f.button('Build lineup').props.disabled)
  assert.ok(!f.button('Start conversation').props.disabled)
  await f.click('Start conversation')
  assert.deepEqual(f.requests.at(-1).context, { ...f.props.current, notes: 'New instructions' })
  await f.click('Build lineup')
  assert.deepEqual(f.builds.at(-1), { ...f.props.current, notes: 'New instructions' })
  assert.ok(!f.button('Use lineup').props.disabled)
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

test('Review protects changes made during a build, including edits excluded from the shared brief', async (t) => {
  const pending = Promise.withResolvers()
  const f = await fixture(t, { build: () => pending.promise })
  f.props.revision = [{ topic: 'Gameplay', target: 'window:1' }]
  await f.settle()
  await f.click('Build lineup')
  assert.deepEqual(f.builds, [{ ...current, notes: '' }])
  f.props.revision = [{ topic: 'Gameplay', target: 'window:2' }]
  await f.settle()
  pending.resolve(proposal)
  await f.settle()
  assert.ok(f.button('Use lineup').props.disabled)
  assert.match(f.body(), /changed/i)
  assert.deepEqual(f.applied, [])
  await f.click('Back')
  await f.click('Build lineup')
  assert.ok(!f.button('Use lineup').props.disabled)
  await f.click('Use lineup')
  assert.deepEqual(f.applied, [proposal])
})

test('Edits while reviewing a file also block replacement and keep the import available', async (t) => {
  const f = await fixture(t, { current: working })
  await f.load(JSON.stringify(proposal))
  f.props.current = { ...working, selected: 1 }
  await f.settle()
  assert.ok(!f.button('Use lineup').props.disabled)
  const edited = structuredClone(f.props.current)
  edited.segments[0].script = 'Keep my latest edit.'
  f.props.current = edited
  await f.settle()
  assert.ok(f.button('Use lineup').props.disabled)
  await f.click('Back')
  await f.load(JSON.stringify(proposal))
  assert.ok(!f.button('Use lineup').props.disabled)
  assert.deepEqual(f.calls, ['ready'])
  assert.deepEqual(f.applied, [])
})

const working = {
  title: 'The unsaved game night',
  description: 'Chat chooses a challenge for our host.',
  start: '2030-07-14T19:30',
  timezone: 'Europe/London',
  selected: 2,
  segments: [
    { topic: 'Opening', minutes: 4, shot: 'camera', script: 'Welcome back.\nWhich game should we try?' },
    { topic: 'Play', minutes: 20, shot: 'link', link: 'https://example.com/game', script: 'Look at the blue timer.' },
    { topic: 'Replay', shot: 'screen', script: 'Can you spot my mistake?' },
    { topic: 'Goodbye', minutes: 2, shot: 'studio', script: 'Thanks for the challenge.' },
  ],
}

test('Switching segments and editing the large script keep the same call, transcript and latest draft', async (t) => {
  const f = await fixture(t, { current: working })
  await f.click('Start conversation')
  f.say('you', 'Can you help me with the replay?')
  const selected = { ...working, selected: 3 }
  f.props.current = selected
  await f.settle()
  assert.match(f.body(), /03 · Replay/)
  assert.match(f.body(), /Host — Can you help me with the replay/)
  t.mock.timers.tick(500)
  assert.equal(f.updates.at(-1)?.selected, 3)
  assert.equal(f.updates.at(-1)?.topic, 'Replay')

  const script = 'Give the audience five seconds to spot it.'
  const edited = structuredClone(selected)
  edited.segments[2].script = script
  f.props.current = edited
  f.props.revision = edited.segments
  await f.settle()
  t.mock.timers.tick(500)
  assert.equal(f.updates.at(-1).scriptExcerpt, script)
  assert.equal(f.peerStarts(), 1)
  assert.deepEqual(f.calls, ['ready', 'begin', 'offer'])
  assert.ok(f.button('End conversation'))
  f.say('producer', 'Try a countdown.', false)
  await f.click('Build lineup')
  assert.deepEqual(f.calls, ['ready', 'begin', 'offer', 'close peer', 'stop', 'build'])
  assert.deepEqual(f.builds, [
    { ...edited, notes: 'Host — Can you help me with the replay?\nProducer — Try a countdown.' },
  ])
  assert.deepEqual(f.requests[2].context, { ...working, notes: '' })
  assert.ok(!f.button('Use lineup').props.disabled)
  assert.deepEqual(f.applied, [])
})

test('Voice receives the working lineup only on offer, then reconnect and Build share the updated brief', async (t) => {
  const f = await fixture(t, { current: working })
  const note = 'Keep the replay short.'
  f.edit('Show brief', '  ' + note + '  ')
  assert.deepEqual(f.requests, [{ type: 'ready' }])
  assert.equal(f.peerStarts(), 0)
  await f.click('Start conversation')
  const first = f.requests[1].id
  assert.ok(first)
  const offer = (id, notes) => ({ type: 'offer', id, sdp: 'local offer', lineup: true, context: { ...working, notes } })
  assert.deepEqual(f.requests, [{ type: 'ready' }, { type: 'begin', id: first }, offer(first, note)])
  f.say('you', 'Start with a vote.')
  f.say('producer', 'Two choices?')
  f.say('you', 'Yes, two.', false)
  await f.click('End conversation')
  const transcript = 'Host — Start with a vote.\nProducer — Two choices?\nHost — Yes, two.'
  assert.equal(f.field('Conversation').value, transcript)
  f.edit('Show brief', 'Keep the replay under two minutes.')
  await f.click('Start conversation')
  const second = f.requests[4].id
  assert.ok(second)
  assert.notEqual(first, second)
  const updated = transcript + '\n\nKeep the replay under two minutes.'
  assert.deepEqual(f.requests.slice(3), [
    { type: 'stop', id: first },
    { type: 'begin', id: second },
    offer(second, updated),
  ])
  assert.equal(f.peerStarts(), 2)
  await f.click('Build lineup')
  assert.deepEqual(f.requests.at(-1), { type: 'stop', id: second })
  assert.deepEqual(f.builds, [f.requests[5].context])
  assert.deepEqual(f.requests[2], offer(first, note))
  assert.deepEqual(f.applied, [])
})

test('A blank call omits context and the first spoken idea becomes the Build brief', async (t) => {
  const empty = { title: '', description: '', segments: [] }
  const f = await fixture(t, { current: empty })
  assert.ok(f.button('Build lineup').props.disabled)
  await f.click('Start conversation')
  const id = f.requests[1].id
  assert.deepEqual(f.requests, [
    { type: 'ready' },
    { type: 'begin', id },
    { type: 'offer', id, sdp: 'local offer', lineup: true },
  ])
  f.say('you', 'A game of the week vote.', false)
  await f.click('Build lineup')
  assert.deepEqual(f.builds, [{ ...empty, notes: 'Host — A game of the week vote.' }])
  assert.deepEqual(f.applied, [])
})

for (const [reason, patch, warning] of [
  ['a stale selection', { selected: 6 }, /choose a segment/i],
  ['an invalid date', { start: '2030-02-31T12:00' }, /date and time/i],
  ['a private link', { segments: [{ ...working.segments[0], link: 'https://printer.local/private' }] }, /public HTTPS/],
  ['a source ID', { segments: [{ ...working.segments[0], shot: 'window:123' }] }, /unknown shot/i],
  ['a sensitive script', { segments: [{ ...working.segments[0], script: 'stream key is PRIVATE' }] }, /credentials/i],
  [
    'an oversized lineup',
    { segments: Array.from({ length: 9 }, () => ({ ...working.segments[0], script: 'x'.repeat(12000) })) },
    /96 KB/,
  ],
]) {
  test('Voice rejects ' + reason + ' before requesting a microphone', async (t) => {
    const f = await fixture(t, { current: { ...working, selected: 1, ...patch } })
    await f.click('Start conversation')
    assert.match(f.body(), warning)
    assert.doesNotMatch(f.body(), /PRIVATE|window:123|printer\.local/)
    assert.equal(f.peerStarts(), 0)
    assert.deepEqual(f.requests, [{ type: 'ready' }])
    assert.deepEqual(f.builds, [])
    assert.deepEqual(f.applied, [])
  })
}

test('An unsafe typed note cannot reach voice or Build, and a corrected note can start a fresh call', async (t) => {
  const f = await fixture(t, { current: working })
  f.edit('Show brief', 'stream key is PRIVATE')
  await f.click('Start conversation')
  await f.click('Build lineup')
  assert.match(f.body(), /credentials/i)
  assert.equal(f.peerStarts(), 0)
  assert.deepEqual(f.requests, [{ type: 'ready' }])
  assert.deepEqual(f.builds, [])
  f.edit('Show brief', 'Use the current lineup.')
  await f.click('Start conversation')
  assert.equal(f.peerStarts(), 1)
  assert.deepEqual(f.requests.at(-1).context, { ...working, notes: 'Use the current lineup.' })
  await f.click('End & close')
})
