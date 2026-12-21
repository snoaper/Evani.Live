import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

// Only a temp directory, fake keys and in-memory protection. No OS key store,
// user profile, network access, Electron instance or live media in these tests.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { configureWindowsProducerKey, windowsProducerKey } from './src/main/windowsProducerKey'
      export { WindowsProducer } from './src/main/windowsProducer'
      export { createPlannerBridge } from './src/main/plannerBridge'
      export { bridge } from './src/preload'
    `,
  },
  platform: 'node',
  format: 'cjs',
  write: false,
  bundle: true,
  external: ['electron', './windowsAgenda', './producerModel'],
  define: { 'process.env.EVANI_OPENAI_API_KEY': '""', 'process.env.OPENAI_API_KEY': '""' },
})
const load = new Function('module', 'require', outputFiles[0].text)
const require = createRequire(import.meta.url)
const fake = (letter) => 'sk-' + 'test_only-' + letter.repeat(20)
const first = fake('a')
const second = fake('b')
const empty = { configured: false, saved: false }
const saved = { configured: true, saved: true }

function fixture(t, fallback = '') {
  const root = fs.mkdtempSync(join(tmpdir(), 'evani-key-test-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const file = join(root, 'Evani Live', 'Producer', 'openai.bin')
  const protectedValues = new Map()
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const id = randomUUID()
      protectedValues.set(id, value)
      return Buffer.from(id)
    },
    decryptString: t.mock.fn((sealed) => {
      const id = sealed.toString()
      if (!protectedValues.has(id)) throw Error('unreadable ' + first)
      return protectedValues.get(id)
    }),
  }
  const exchanges = []
  const exchange = async (value) => {
    exchanges.push(value)
    return 'answer'
  }
  let request
  const stubs = {
    electron: {
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: {
        async invoke(channel, ...args) {
          assert.equal(channel, 'studio:openAIKey')
          return request(...args)
        },
      },
    },
    './windowsAgenda': {
      WindowsAgenda: class {
        sync() {}
        dispose() {}
      },
    },
    './producerModel': { exchangeLive: exchange, exchangeProducer: exchange, ProducerModelError: Error },
  }
  const module = {}
  load(module, (name) => stubs[name] ?? require(name))
  const api = module.exports
  const restart = () => {
    request = api.configureWindowsProducerKey(root, protection, () => fallback)
  }
  restart()
  return {
    ...api,
    root,
    file,
    protection,
    restart,
    exchanges,
    get request() {
      return request
    },
  }
}

test('only protected bytes persist, and preload returns no key on save, replacement, restart or removal', async (t) => {
  const x = fixture(t)
  const settings = x.bridge.openAIKey
  assert.deepEqual(await settings('status'), empty)
  assert.deepEqual(fs.readdirSync(x.root), [])
  assert.deepEqual(await settings('save', '  ' + first + '\n'), saved)
  assert.equal(x.windowsProducerKey(), first)
  const bytes = fs.readFileSync(x.file)
  assert.ok(!bytes.includes(first))
  assert.deepEqual(await settings('save', second), saved)
  assert.notDeepEqual(fs.readFileSync(x.file), bytes)
  assert.deepEqual(fs.readdirSync(join(x.root, 'Evani Live', 'Producer')), ['openai.bin'])
  x.restart()
  assert.deepEqual(await settings('status'), saved)
  assert.equal(x.windowsProducerKey(), second)
  assert.deepEqual(await settings('remove'), empty)
  assert.equal(fs.existsSync(x.file), false)
  x.restart()
  assert.equal(x.windowsProducerKey(), '')
  assert.deepEqual(await settings('remove'), empty)
})

test('invalid input, disabled protection, broken encryption and exceptions never replace a good key', (t) => {
  const x = fixture(t)
  x.request('save', first)
  const before = fs.readFileSync(x.file)
  for (const value of [
    undefined,
    7,
    {},
    '',
    'test',
    'sk-' + 'x'.repeat(16),
    'sk-' + 'x'.repeat(510),
    first + ' ' + first,
  ])
    assert.ok(x.request('save', value).error)
  assert.ok(x.request('get', first).error)
  const fails = () => {
    const result = x.request('save', second)
    assert.equal(result.configured, true)
    assert.ok(result.error)
    assert.ok(!JSON.stringify(result).includes(second))
    assert.deepEqual(fs.readFileSync(x.file), before)
    assert.equal(x.windowsProducerKey(), first)
  }
  x.protection.isEncryptionAvailable = () => false
  fails()
  x.protection.isEncryptionAvailable = () => true
  x.protection.encryptString = (value) => Buffer.from(value)
  fails()
  x.protection.encryptString = () => {
    throw Error(second)
  }
  fails()
})

test('environment fallback returns after forgetting the saved entry, never silently on corruption', (t) => {
  const x = fixture(t, second)
  assert.deepEqual(x.request('status'), { configured: true, saved: false })
  assert.equal(x.windowsProducerKey(), second)
  assert.deepEqual(x.request('save', first), saved)
  fs.writeFileSync(x.file, 'invalid data')
  x.restart()
  const result = x.request('status')
  assert.equal(result.saved, true)
  assert.equal(result.configured, false)
  assert.ok(result.error && !result.error.includes(first))
  assert.equal(x.windowsProducerKey(), '')
  assert.deepEqual(x.request('remove'), { configured: true, saved: false })
  assert.equal(x.windowsProducerKey(), second)
})

test('refuses linked credential files on read, replacement and removal', (t) => {
  const x = fixture(t, second)
  x.request('save', first)
  const target = join(x.root, 'other.bin')
  fs.linkSync(x.file, target)
  const before = fs.readFileSync(target)
  x.restart()
  assert.equal(x.windowsProducerKey(), '')
  for (const action of ['status', 'save', 'remove']) assert.ok(x.request(action, second).error)
  assert.deepEqual(fs.readFileSync(target), before)
  assert.deepEqual(fs.readFileSync(x.file), before)
})

test('existing live and planning engines use the new key on their next private exchange without polling disk', async (t) => {
  const x = fixture(t)
  const sent = []
  const host = { title: '', chat: [], safe: true, live: true, rpc: {}, micPipe: 'fake' }
  const engine = new x.WindowsProducer(
    x.root,
    'project',
    undefined,
    () => host,
    () => {},
    (msg) => !!sent.push(msg),
  )
  const planner = x.createPlannerBridge(() => true, x.windowsProducerKey)
  t.after(() => {
    engine.dispose()
    planner.stop()
  })
  const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'
  const ready = async (expected) => {
    assert.equal(engine.sync().ready, expected)
    assert.deepEqual(await planner.receive({ type: 'ready' }, 'studio'), { ready: expected })
  }
  await ready(false)
  for (const key of [first, second]) {
    assert.deepEqual(x.request('save', key), saved)
    const reads = x.protection.decryptString.mock.callCount()
    await ready(true)
    const view = engine.sync({ type: 'enable', on: true })
    const command = sent.findLast((msg) => msg.type === 'start')
    assert.equal(await engine.reply({ type: 'offer', id: command.id, sdp }), 'answer')
    assert.ok(!JSON.stringify([view, sent]).includes(key))
    engine.sync({ type: 'enable', on: false })
    const id = randomUUID()
    const send = (type) => planner.receive({ type, id, sdp }, 'studio')
    assert.deepEqual(await send('begin'), { active: true })
    assert.deepEqual(await send('offer'), { answer: 'answer' })
    await send('stop')
    assert.deepEqual(x.exchanges.splice(0), [key, key])
    assert.equal(x.protection.decryptString.mock.callCount(), reads)
  }
  x.request('remove')
  await ready(false)
})
