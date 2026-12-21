import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['preview/producerBridge.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
  plugins: [
    {
      name: 'offline',
      setup(b) {
        b.onLoad({ filter: /[\\/]youtube\.ts$/ }, () => ({ contents: 'export const producerBroadcast=()=>null' }))
        b.onLoad({ filter: /[\\/]producerModel\.ts$/ }, () => ({
          contents: `
      export class ProducerModelError extends Error {}
      export async function exchangeProducer(key, sdp, context, signal){
        return signal.aborted ? '' : 'answer'
      }`,
        }))
      },
    },
  ],
})
const { createProducerBridge } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const command = { enabled: true, mic: true, safe: true, screen: false, agenda: { topics: ['Speed', 'Memory'] } }
const sdp = 'v=0'
const payload = { kind: 'try', text: 'Let chat pick the next prompt.' }
test('Mac Studio requires a live session, keeps the key on the server and ignores superseded peers', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 })
  const state = { id: 'video', live: false, title: 'The show', chat: [] }
  const bridge = createProducerBridge(
    () => state,
    () => 'fixture-credential',
  )
  const op = (path, data = {}, seq = 1) => bridge.receive(path, Buffer.from(JSON.stringify(data)), 'one', seq)
  assert.deepEqual(await op('ready'), { ready: true })
  assert.deepEqual(await op('sync', command), { waiting: true })
  assert.deepEqual(await op('offer', { sdp }), { stale: true })
  state.live = true
  await assert.rejects(op('sync', { ...command, safe: false }))
  await assert.rejects(op('sync', { ...command, mic: false }))
  const initial = await op('sync', command)
  assert.equal(initial.context.topic, 'Speed')
  assert.equal(initial.context.next, 'Memory')
  assert.equal(initial.view.active, true)
  assert.doesNotMatch(JSON.stringify(initial), /fixture-credential/)
  assert.deepEqual(await op('offer', { sdp }), { answer: 'answer' })
  await op('connected')
  assert.deepEqual((await op('cue', payload)).view.cues, [payload])
  const next = await op('sync', { ...command, agenda: { ...command.agenda, current: 1 } })
  assert.equal(next.context.topic, 'Memory')
  assert.deepEqual(next.view.cues, [])
  await op('stop', {}, 2)
  assert.deepEqual(await op('sync', command), { stale: true })
  assert.deepEqual(await op('cue', payload), { stale: true })
  const resumed = await op('sync', command, 3)
  assert.ok(resumed.view.cost > 0)
  t.mock.timers.tick(6000)
  assert.deepEqual(await op('offer', { sdp }, 3), { stale: true })
  state.id = 'new'
  assert.equal((await op('sync', command, 5)).view.cost, 0)
  state.live = false
  assert.deepEqual(await op('connected', {}, 5), { stale: true })
})
