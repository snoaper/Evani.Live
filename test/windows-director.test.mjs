import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/main/windowsDirector.ts'],
  platform: 'node',
  bundle: true,
  write: false,
  format: 'esm',
})
const { WindowsDirector } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const select = (id, on = true) => ({ type: 'directorSource', id, on })
const mode = (mode) => ({ type: 'director', mode })
const voice = (shot, slot, temporary) => ({ origin: 'voice', shot, slot, temporary })

function fixture(overrides = {}) {
  const sources = ['webcam:33', 'screen:55', 'webcam:44', 'window:9', 'webcam:88', 'webcam:66', 'webcam:55'].map(
    (id) => ({
      id,
      kind: id.startsWith('webcam') ? 'camera' : 'screen',
      title: 'Private ' + id,
      identity: id + '-identity',
    }),
  )
  const events = []
  const state = { allow: true, sources, events }
  const ops = {
    sources: () => sources,
    ready: () => state.allow,
    save: () => ({ id: 'my original scene' }),
    take: async (candidate) => {
      events.push(['take', candidate.id])
      return true
    },
    restore: async (saved) => {
      events.push(['restore', saved.id])
      return true
    },
    changed() {},
    stopFeeds() {},
    ...overrides,
  }
  const d = new WindowsDirector(ops)
  return Object.assign(state, {
    d,
    async settle() {
      await d.idle()
      await d.idle()
    },
  })
}

test('Windows Director stays off without Producer, requires explicit current sources and numbers host by selection order', async () => {
  const f = fixture()
  const d = f.d
  d.act(mode('auto'))
  assert.equal(d.active, false)
  d.act(select('webcam:unlisted'))
  d.act(select('webcam:44'))
  d.act(select('webcam:33'))
  d.act(select('screen:55'))
  f.allow = false
  d.act(mode('voice'))
  assert.equal(d.active, false)
  f.allow = true
  d.act(mode('voice'))
  const selected = d.view().sources.filter((s) => s.slot)
  assert.deepEqual(
    selected.map((s) => [s.kind, s.slot, s.id]),
    [
      ['camera', 1, 'webcam:44'],
      ['camera', 2, 'webcam:33'],
      ['screen', 1, 'screen:55'],
    ],
  )
  assert.equal(
    selected.some((s) => 'identity' in s),
    false,
  )
  d.command({ origin: 'auto', shot: 'camera', slot: 1 })
  d.command(voice('screen', 2))
  d.command(voice('camera', 8))
  d.command(voice('host'))
  await f.settle()
  d.command(voice('screen', 1))
  await f.settle()
  d.command(voice('back'))
  await f.settle()
  assert.deepEqual(f.events, [
    ['take', 'webcam:44'],
    ['take', 'screen:55'],
    ['restore', 'my original scene'],
  ])
  assert.equal(d.active, true)
  d.dispose()
})

test('temporary host shots return in five seconds and manual changes permanently supersede pending returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const d = f.d
  d.act(select('webcam:33'))
  d.act(mode('voice'))
  d.command(voice('host', undefined, true))
  await f.settle()
  t.mock.timers.tick(4999)
  assert.equal(f.events.length, 1)
  t.mock.timers.tick(1)
  await f.settle()
  assert.deepEqual(f.events.at(-1), ['restore', 'my original scene'])
  d.command(voice('host', undefined, true))
  await f.settle()
  await d.manual()
  t.mock.timers.tick(6000)
  await f.settle()
  assert.equal(d.active, false)
  assert.equal(f.events.length, 3)
})

test('stale device identity and explicit revocation disarm and restore an approved automatic cut', async () => {
  for (const reason of ['lost', 'revoked', 'mute', 'off']) {
    const f = fixture()
    const d = f.d
    d.act(select('window:9'))
    d.act(mode('auto'))
    const revision = d.view().id
    d.command({ origin: 'auto', shot: 'screen', slot: 1 })
    await f.settle()
    if (reason === 'revoked') d.act(select('window:9', false))
    if (reason === 'off') d.act(mode('off'))
    if (reason === 'mute') d.disarm('Mic muted')
    if (reason === 'lost') {
      f.sources.splice(3, 1, { ...f.sources[3], identity: 'other-owner' })
      d.check()
      assert.equal(d.view().sources.find((s) => s.slot)?.ready, false)
    }
    await f.settle()
    assert.equal(d.active, false)
    assert.notEqual(d.view().id, revision)
    assert.deepEqual(f.events, [
      ['take', 'window:9'],
      ['restore', 'my original scene'],
    ])
  }
})

test('an aborted cut cannot start a second device or undo a host override; disposal never restores after stream end', async () => {
  for (const reason of ['manual', 'dispose', 'mute']) {
    const gate = Promise.withResolvers()
    const f = fixture({
      take: async (candidate, valid) => {
        await gate.promise
        if (valid()) f.events.push(['unexpected take', candidate.id])
        return true
      },
    })
    const d = f.d
    d.act(select('webcam:44'))
    d.act(mode('voice'))
    d.command(voice('host'))
    await Promise.resolve()
    d.command(voice('host'))
    if (reason === 'manual') void d.manual()
    if (reason === 'dispose') d.dispose()
    if (reason === 'mute') d.disarm('Muted')
    gate.resolve()
    await f.settle()
    assert.deepEqual(f.events, reason === 'mute' ? [['restore', 'my original scene']] : [])
    assert.equal(d.active, false)
  }
})

test('failed capture rolls back once and a failed restore leaves Director off', async () => {
  const f = fixture({
    take: async () => false,
    restore: async (saved) => {
      f.events.push(saved.id)
      return false
    },
  })
  f.d.act(select('webcam:33'))
  f.d.act(mode('voice'))
  f.d.command(voice('host'))
  await f.settle()
  assert.deepEqual(f.events, ['my original scene'])
  assert.match(f.d.view().status, /Choose a source/)
  assert.equal(f.d.active, false)
})

test('Hold stops automatic cuts until re-enabled, including after the policy cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const f = fixture()
  f.d.act(select('webcam:33'))
  f.d.act(mode('auto'))
  f.d.command(voice('hold'))
  assert.equal(f.d.view().mode, 'voice')
  t.mock.timers.tick(30_000)
  const proposal = { origin: 'auto', shot: 'camera', slot: 1 }
  f.d.command(proposal)
  await f.settle()
  assert.equal(f.events.length, 0)
  f.d.act(mode('auto'))
  f.d.command(proposal)
  await f.settle()
  assert.deepEqual(f.events, [['take', 'webcam:33']])
})
