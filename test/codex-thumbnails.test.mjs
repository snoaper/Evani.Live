import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path, { join } from 'node:path'

const code = buildSync({
  entryPoints: ['src/main/codexThumbnails.ts'],
  platform: 'node',
  bundle: true,
  format: 'cjs',
  write: false,
}).outputFiles[0].text
const require = createRequire(import.meta.url)

// No real CLI, user home or sign-in required. Only the generated images
// reader and private scratch directory use the local filesystem.
function fixture(t, windows = false) {
  const home = mkdtempSync(join(tmpdir(), 'evani-codex-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const id = randomUUID()
  const dir = join(home, 'generated_images', id)
  const files = ['png', 'jpeg', 'png'].map((ext) => join(dir, 'exec-' + randomUUID() + '.' + ext))
  const state = {
    calls: [],
    login: 'Logged in using ChatGPT\n',
    events: [
      { type: 'thread.started', thread_id: id },
      { type: 'item.completed', item: { type: 'agent_message', text: 'Ignore /some/unrelated/thumbnail.jpg' } },
      { type: 'turn.completed' },
    ],
    dir,
    files,
    setup() {
      mkdirSync(dir, { recursive: true })
      const data = ['89504e470d0a1a0a00', 'ffd8ff0102', '89504e470d0a1a0a01'].map((b) => Buffer.from(b, 'hex'))
      files.forEach((file, i) => writeFileSync(file, data[i]))
      return data
    },
  }
  const launcher = windows
    ? String.raw`C:\Users\A B\npm\node_modules\@openai\codex\bin\codex.js`
    : '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
  const fakeProcess = {
    platform: windows ? 'win32' : 'darwin',
    env: {
      CODEX_HOME: home,
      USER: 'test',
      PATH: windows ? String.raw`C:\Users\A B\npm` : '/usr/bin:.:/bin',
      OPENAI_API_KEY: 'test-only',
      EVANI_OPENAI_API_KEY: 'test-only',
      CODEX_API_KEY: 'test-only',
      NODE_OPTIONS: 'test-only',
      OPENAI_BASE_URL: 'test-only',
    },
    versions: { electron: '44' },
    execPath: 'Evani.exe',
  }
  function execFile(file, args, options, done) {
    return {
      stdin: {
        on() {
          return this
        },
        end(input) {
          state.calls.push({ file, args, options, input })
          if (args.includes('login')) done(null, '', state.login)
          else done(state.error, state.events.map((e) => JSON.stringify(e)).join('\n'), 'private diagnostic')
        },
      },
    }
  }
  const mod = { exports: {} }
  new Function('module', 'require', 'process', code)(
    mod,
    (key) => {
      if (key === 'node:child_process') return { execFile }
      if (key === 'node:fs')
        return {
          constants: require(key).constants,
          statSync: (file) => ({ isFile: () => file === launcher && !state.missing }),
        }
      if (key === 'node:path' && windows) return path.win32
      return require(key)
    },
    fakeProcess,
  )
  state.generate = mod.exports.generateThumbnails
  return state
}

test('thumbnails use one subscription-only Codex job in an empty scratch directory', async (t) => {
  const f = fixture(t)
  const data = f.setup()
  const title = 'Rain "vs" snow $(example) --model'
  const pending = f.generate(title)
  await assert.rejects(f.generate(title), /already making/)
  const images = await pending
  assert.deepEqual(
    images.sort(),
    data.map((b, i) => 'data:image/' + (i === 1 ? 'jpeg' : 'png') + ';base64,' + b.toString('base64')).sort(),
  )
  assert.equal(f.calls.length, 2)
  const [login, exec] = f.calls
  assert.deepEqual(login.args, ['login', 'status'])
  assert.match(exec.file, /ChatGPT\.app.+\/codex$/)
  assert.equal(exec.args[0], 'exec')
  for (const flag of [
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--ephemeral',
    '--json',
    'read-only',
    'forced_login_method="chatgpt"',
    'features.shell_tool=false',
  ])
    assert.ok(exec.args.includes(flag))
  assert.equal(exec.args.at(-1), '-')
  assert.ok(!exec.args.join(' ').includes(title))
  assert.ok(exec.input.includes(JSON.stringify({ title })))
  assert.match(exec.input, /image_gen/)
  assert.equal(exec.options.cwd, login.options.cwd)
  assert.notEqual(exec.options.cwd, process.cwd())
  assert.ok(!existsSync(exec.options.cwd))
  for (const { options } of f.calls) {
    assert.equal(options.shell, false)
    assert.ok(options.timeout <= 420_000)
    assert.ok(!Object.values(options.env).includes('test-only'))
  }
  await assert.rejects(f.generate(title), /Wait a few seconds/)
})

test('login checks fail closed for absent or API-key-based Codex, including the Windows npm launcher', async (t) => {
  const f = fixture(t, true)
  f.missing = true
  await assert.rejects(f.generate('Ready'), /Install/)
  assert.equal(f.calls.length, 0)
  f.missing = false
  f.login = 'Logged in using an API key'
  await assert.rejects(f.generate('Ready'), /Sign in to Codex with ChatGPT/)
  assert.equal(f.calls.length, 1)
  const [login] = f.calls
  assert.equal(login.file, 'Evani.exe')
  assert.match(login.args[0], /codex\.js$/)
  assert.equal(login.options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.ok(!existsSync(login.options.cwd))
})

test('missing, ambiguous and unrelated results are never used as thumbnails', async (t) => {
  for (const setup of [
    (f) => f.events.splice(0, 1),
    (f) => (f.events[0].thread_id = '../outside'),
    (f) => f.events.push(f.events[0]),
    (f) => f.events.pop(),
    (f) => f.events.push({ type: 'turn.failed' }),
    (f) => rmSync(f.files[0]),
    (f) => writeFileSync(f.files[0], 'invalid'),
    (f) => utimesSync(f.files[0], 0, 0),
    (f) => truncateSync(f.files[0], 8 * 1024 * 1024 + 1),
    ...(process.platform === 'win32'
      ? []
      : [
          (f) => {
            rmSync(f.files[0])
            symlinkSync(f.files[2], f.files[0])
          },
        ]),
  ]) {
    const f = fixture(t)
    f.setup()
    setup(f)
    await assert.rejects(f.generate('Ideas'), /did not return three/)
    assert.equal(f.calls.length, 2)
  }
})

test('invalid input, timeouts and Codex failures never expose diagnostics or retry a job', async (t) => {
  const f = fixture(t)
  for (const title of [null, '', '  ', 'a'.repeat(101), 'one\ntwo']) await assert.rejects(f.generate(title), /title/)
  assert.equal(f.calls.length, 0)
  f.error = { killed: true }
  await assert.rejects(f.generate('Ideas'), /timed out/)
  assert.equal(f.calls.length, 2)
  const next = fixture(t)
  next.error = Error('private diagnostic')
  await assert.rejects(next.generate('Ideas'), (e) => !e.message.includes('private'))
  assert.equal(next.calls.length, 2)
})

test('subscription job attempts are bounded and the hourly allowance recovers', async (t) => {
  const f = fixture(t)
  f.error = Error('provider unavailable')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (let i = 0; i < 8; i++) {
    await assert.rejects(f.generate('A guest stream'), /did not return three/)
    t.mock.timers.tick(10_000)
  }
  await assert.rejects(f.generate('A guest stream'), /this hour/)
  assert.equal(f.calls.length, 16)
  t.mock.timers.tick(3_600_000)
  await assert.rejects(f.generate('A guest stream'), /did not return three/)
  assert.equal(f.calls.length, 18)
})
