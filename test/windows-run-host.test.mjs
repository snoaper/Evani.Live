import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const output = await build({
  entryPoints: ['src/main/windowsRun.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
})
const { WindowsRun } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64')
)
const link = 'window:22',
  game = 'window:11',
  camera = 'webcam:61'
const url = 'https://example.org/demo'

function fixture() {
  const sources = [
    { id: game, title: 'Demo game', identity: '123/game.exe', kind: 'screen' },
    { id: camera, title: 'Host', identity: camera, kind: 'camera' },
    { id: link, title: 'Show window', identity: '456/show', kind: 'screen' },
  ]
  const events = []
  const state = { safe: true, live: true, original: 'initial', available: true }
  const ops = {
    approved: () => sources,
    ready: (check) => state.safe && (check || state.live),
    save: () => state.original,
    validate: async (source) => state.available && sources.includes(source),
    take: async (source, valid) => {
      if (!valid()) return false
      events.push(['take', source.id])
      return true
    },
    restore: async (original) => {
      events.push(['restore', original])
      return true
    },
    linkId: () => link,
    navigate: async (url, valid) => {
      assert.ok(valid())
      events.push(['navigate', url])
    },
    bringForward: () => {
      events.push(['focus'])
      return true
    },
    onAir: (id) => events.push(['air', id]),
    changed: () => {},
  }
  const run = new WindowsRun(ops)
  return { state, events, sources, run, ops, host: run.host() }
}

test('preflight reads only approved sources and checks availability without a cut, launch or navigation', async () => {
  const { state, host, events } = fixture()
  state.live = false
  assert.deepEqual(
    host.sources.map((s) => s.id),
    [game, camera, link],
  )
  assert.ok(host.sources.every((s) => !('identity' in s)))
  assert.equal(await host.validate(camera), true)
  assert.equal(await host.validate('screen:4'), false)
  assert.equal(await host.switchTo(camera), false)
  state.live = true
  state.available = false
  assert.equal(await host.validate(game), false)
  assert.equal(await host.switchTo(game), false)
  state.safe = false
  assert.equal(await host.switchTo(link, url), false)
  assert.deepEqual(events, [])
})

test('camera, game and Resume use the same manual snapshot across a freestyle detour', async () => {
  const { state, host, events, run } = fixture()
  assert.equal(await host.switchTo(camera), true)
  const before = events.slice()
  assert.equal(await host.stepAway(), true)
  assert.deepEqual(events, before)
  await run.manual()
  state.original = 'different scene'
  assert.equal(await host.resume(camera), true)
  assert.equal(await host.switchTo(game), true)
  assert.equal(await host.switchTo(''), true)
  assert.equal(run.directing, false)
  assert.deepEqual(
    events.filter((x) => x[0] !== 'air'),
    [
      ['take', camera],
      ['take', camera],
      ['take', game],
      ['restore', 'initial'],
    ],
  )
})

test('only an approved Show window accepts HTTPS navigation and explicit focus', async () => {
  const { host, events, run } = fixture()
  assert.equal(host.bringForward(), false)
  for (const [id, value] of [
    [game, url],
    [camera, url],
    [link, 'file:///local'],
    [link, 'https://u:p@secret.test/'],
    ['window:9', url],
  ]) {
    assert.equal(await host.switchTo(id, value), false)
  }
  assert.deepEqual(events, [])
  assert.equal(await host.switchTo(link, url), true)
  assert.deepEqual(events, [
    ['navigate', url],
    ['take', link],
    ['air', link],
  ])
  assert.equal(host.bringForward(), true)
  await run.revoke(link)
  assert.equal(host.bringForward(), false)
  assert.deepEqual(events.at(-1), ['restore', 'initial'])
})

test('approval revocation, recycled handles and a closed broadcast invalidate stale selections', async () => {
  const { host, run, sources, events } = fixture()
  sources[0] = { ...sources[0], identity: '999/different.exe' }
  assert.equal(await host.switchTo(game), false)
  const current = run.host()
  assert.notEqual(current.revision, host.revision)
  sources.pop()
  assert.equal(run.host().linkId, undefined)
  assert.equal(await current.switchTo(link, url), false)
  const fresh = run.host()
  run.dispose()
  assert.equal(await fresh.resume(camera), false)
  assert.equal(await fresh.validate(camera), false)
  assert.equal(
    events.some((e) => e[0] === 'take'),
    false,
  )
})

test('manual changes supersede an in-flight handoff, and failure restores the original once', async () => {
  const { host, run, events, ops } = fixture()
  let release
  ops.take = async (source, valid) =>
    new Promise((resolve) => {
      release = () => resolve(valid())
    })
  const pending = host.switchTo(game)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await host.resume(camera), false)
  const override = run.manual()
  release()
  await override
  assert.equal(await pending, false)
  assert.deepEqual(events, [])
  ops.take = async () => false
  assert.equal(await host.switchTo(camera), false)
  assert.deepEqual(
    events.filter((e) => e[0] === 'restore'),
    [['restore', 'initial']],
  )
})

test('losing consent during a navigation prevents a later picture or focus change', async () => {
  const { host, ops, state, events } = fixture()
  ops.navigate = async () => {
    state.safe = false
  }
  assert.equal(await host.switchTo(link, url), false)
  assert.equal(host.bringForward(), false)
  assert.deepEqual(events, [])
})
