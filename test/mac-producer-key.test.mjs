import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const output = await build({
  entryPoints: ['preview/macProducerKey.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  define: { __dirname: JSON.stringify('/fake') },
  write: false,
})
const { createMacProducerKey } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64')
)
const sample = 'sk-' + 'synthetic'.repeat(4)
const fallback = () => 'from-fixture'
function fixture() {
  let item = null,
    locked = false
  const ops = []
  async function run(op, raw) {
    ops.push(op)
    if (locked) throw Error(sample)
    if (op === 'write') item = raw
    else if (op === 'delete') item = null
    else if (op === 'read') return item
    else throw Error()
    return ''
  }
  return {
    run,
    ops,
    lock(on) {
      locked = on
    },
  }
}
const yes = () => true
test('Mac key status uses the configured value in place without exposing or copying it', async () => {
  const { run, ops } = fixture()
  const keys = createMacProducerKey(fallback, run)
  assert.deepEqual(await keys.request({ action: 'status' }, yes), { configured: true, saved: false })
  assert.deepEqual(ops, ['read'])
  assert.equal(keys.current(), fallback())
  assert.ok((await keys.request({ action: 'save', value: sample }, () => false)).error)
  assert.ok((await keys.request({ action: 'save', value: sample + '\\ninvalid' }, yes)).error)
  assert.deepEqual(ops, ['read'])
})
test('Mac settings save, reload, replace and remove only the private item with verified readback', async () => {
  const { run } = fixture()
  const keys = createMacProducerKey(fallback, run)
  assert.deepEqual(await keys.request({ action: 'save', value: sample }, yes), { configured: true, saved: true })
  const next = createMacProducerKey(fallback, run)
  await next.ready
  assert.equal(next.current(), sample)
  await next.request({ action: 'save', value: sample + '2' }, yes)
  assert.equal(next.current(), sample + '2')
  assert.ok((await keys.request({ action: 'remove' }, yes)).error)
  assert.deepEqual(await next.request({ action: 'remove' }, yes), { configured: true, saved: false })
  assert.equal(next.current(), fallback())
})
test('unreadable protected keys block billing a different project and errors never echo input', async () => {
  const f = fixture()
  f.lock(true)
  const keys = createMacProducerKey(fallback, f.run)
  for (const action of ['status', 'save', 'remove']) {
    const result = await keys.request({ action, value: sample }, yes)
    assert.ok(result.error)
    assert.equal(result.configured, false)
    assert.equal(JSON.stringify(result).includes(sample), false)
    assert.equal(keys.current(), '')
  }
  f.lock(false)
  assert.deepEqual(await keys.request({ action: 'status' }, yes), { configured: true, saved: false })
})
