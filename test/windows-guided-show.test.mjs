import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

// Simulate the real lineup file, strip actions and WindowsProducer while using
// fake shot operations. No application, device or remote connection starts.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export {WindowsProducer} from './src/main/windowsProducer'
    export {configureWindowsLineup} from './src/main/windowsLineup'
    export {producerActionOf} from './src/shared/liveProducer'
  `,
  },
  platform: 'node',
  format: 'cjs',
  write: false,
  bundle: true,
  external: ['./windowsProducerMedia', './windowsAgenda', './producerModel'],
})
const module = {}
const require = createRequire(import.meta.url)
new Function('module', 'require', outputFiles[0].text)(module, (id) => {
  if (id === './windowsAgenda')
    return {
      WindowsAgenda: class {
        sync() {}
        dispose() {}
      },
    }
  if (id === './windowsProducerMedia' || id === './producerModel') return {}
  return require(id)
})
const { WindowsProducer, configureWindowsLineup, producerActionOf } = module.exports
const tick = () => new Promise((resolve) => setImmediate(resolve))
const url = 'https://example.test/model-wars'
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evani-guided-'))
  const plan = { id: 'monday', playlist: 'Starter' }
  const request = configureWindowsLineup(
    dir,
    'project',
    { plans: () => [plan], save: () => assert.fail('No plan change') },
    () => true,
  )
  const lineup = (op, extra) => request({ op, planId: plan.id, ...extra })
  const segments = [
    { topic: 'Hello', target: '@camera', script: 'Private words' },
    { topic: 'Model Wars', link: url, target: '@link', script: 'Run the game' },
    { topic: 'Wrap', target: '@keep' },
  ]
  assert.ok(lineup('save', { revision: lineup('load').revision, segments }).ok)
  const calls = []
  const host = {
    revision: 'approval-1',
    sources: [
      { id: 'one', kind: 'camera', label: 'Host' },
      { id: 'game', kind: 'screen', label: 'Show window' },
    ],
    linkId: 'game',
    async validate(id) {
      calls.push(['validate', id])
      return true
    },
    async switchTo(id, link) {
      calls.push(['switch', id, link])
      return true
    },
    async stepAway() {
      calls.push(['away'])
      return true
    },
    async resume(id, link) {
      calls.push(['resume', id, link])
      return true
    },
    bringForward() {
      calls.push(['focus'])
      return true
    },
  }
  const state = {
    safe: true,
    live: true,
    title: 'Show',
    chat: [],
    rpc: null,
    micPipe: null,
    picture: null,
    guided: host,
  }
  const engine = new WindowsProducer(
    dir,
    'project',
    plan,
    () => state,
    () => {},
    () => assert.fail('Unrequested OpenAI connection'),
  )
  const view = () => engine.sync()
  const send = (op, extra = {}) =>
    engine.sync(producerActionOf({ type: 'guided', op, revision: view().guided.revision, ...extra }))
  const step = async (op, extra) => {
    send(op, extra)
    await tick()
    return view()
  }
  const assign = (index, target) => send('assign', { index, target })
  t.after(() => {
    engine.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  return { calls, view, send, step, state, assign, host, engine, lineup }
}

test('lineup scripts and shots coordinate with the real private agenda without enabling Producer', async (t) => {
  const { calls, view, step, state, assign, lineup } = fixture(t)
  assert.deepEqual(view().guided.scripts, ['Private words', 'Run the game', ''])
  assert.deepEqual(view().guided.targets, ['@camera', '@link', '@keep'])
  assert.equal((await step('start')).guided.phase, 'ready')
  assert.deepEqual(calls, [])
  assert.equal(assign(0, 'unapproved').guided.targets[0], '@camera')
  assign(0, 'one')
  state.live = false
  assert.match((await step('check')).guided.note, /ready/)
  assert.deepEqual(calls.splice(0), [
    ['validate', 'one'],
    ['validate', 'game'],
  ])
  state.live = true
  assert.equal((await step('start')).guided.phase, 'running')
  assert.deepEqual(calls.splice(0), [
    ['validate', 'one'],
    ['validate', 'game'],
    ['switch', 'one', undefined],
  ])
  assert.equal((await step('next', { url: 'https://example.test/other' })).agenda.current, 1)
  assert.deepEqual(calls.splice(0), [['switch', 'game', url]])
  assert.ok(view().guided.interactive)
  await step('interact')
  assert.equal((await step('away')).guided.phase, 'away')
  assert.equal(view().agenda.current, 1)
  assert.equal((await step('resume')).guided.phase, 'running')
  assert.deepEqual(calls.splice(0), [['focus'], ['away'], ['resume', 'game', url]])
  await step('away')
  const last = await step('next')
  assert.equal(last.agenda.current, 2)
  assert.deepEqual(last.agenda.done, [true, true, false])
  assert.deepEqual(calls.splice(0), [['away']])
  const finished = await step('finish')
  assert.deepEqual(calls, [['switch', '', undefined]])
  assert.equal(finished.guided.phase, 'finished')
  assert.equal(finished.enabled, false)
  assert.deepEqual(finished.agenda.done, [true, true, true])
  assert.equal(lineup('load').segments[0].target, '@camera')
  assert.equal(lineup('load').segments[0].script, 'Private words')
})

test('failed or concurrent cuts, late approvals and duplicate commands never advance a topic', async (t) => {
  const { calls, view, send, step, host, assign, engine } = fixture(t)
  assign(0, 'one')
  await step('start')
  const revision = view().guided.revision
  host.switchTo = async () => false
  assert.equal((await step('next')).agenda.current, 0)
  assert.match(view().guided.note, /unchanged/)
  let resolve
  host.switchTo = () => new Promise((r) => (resolve = r))
  assert.equal(send('next', { revision }).guided.busy, false)
  assert.equal(send('next').guided.busy, true)
  assert.equal(send('next').agenda.current, 0)
  engine.sync({ type: 'agenda', agenda: { topics: ['replace'], done: [false], current: 0 } })
  assert.equal(view().agenda.current, 0)
  host.revision = 'approval-2'
  assert.deepEqual(view().guided.targets, ['@missing', '@missing', '@keep'])
  resolve(true)
  await tick()
  assert.equal(view().guided.busy, false)
  assert.equal(view().agenda.current, 0)
  assert.equal((await step('next')).agenda.current, 0)
  assign(1, '@keep')
  assert.equal((await step('next')).agenda.current, 1)
  assert.ok(!calls.some((call) => call[1] === 'unapproved'))
})

test('preflight never opens a website and a missing source or lost privacy cancels a pending Start', async (t) => {
  const { view, send, step, state, host, assign, calls } = fixture(t)
  assign(0, 'one')
  host.validate = async (id) => id !== 'game'
  assert.match((await step('start')).guided.note, /segment 2/)
  assert.deepEqual(calls, [])
  let resolve
  host.validate = () => new Promise((r) => (resolve = r))
  send('start')
  state.safe = false
  assert.equal(view(), undefined)
  resolve(true)
  await tick()
  state.safe = true
  assert.equal(view().guided.phase, 'ready')
  assert.deepEqual(view().guided.targets, ['@missing', '@missing', '@keep'])
  assert.deepEqual(calls, [])
  for (const action of [
    { op: 'switchTo' },
    { op: 'next', revision: 0 },
    { op: 'assign', index: 0, target: '' },
    { op: 'assign', index: -1, target: 'one' },
  ])
    assert.equal(producerActionOf({ type: 'guided', revision: 3, ...action }), null)
})
