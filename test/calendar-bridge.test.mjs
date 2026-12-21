import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

const check = process.platform === 'win32' ? test.skip : test
const cli = resolve('scripts/evani-calendar.mjs')
const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  entryPoints: ['preview/calendarBridge.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
})

function fixture(t) {
  // A short, private temporary home keeps the socket within Darwin's 103 bytes.
  // Never read the current user's calendar or launch a real studio.
  const home = mkdtempSync('/tmp/ev-cal-')
  const root = join(home, 'Library', 'Application Support', 'Evani Live')
  const directory = join(root, 'CalendarBridge')
  const path = join(directory, 'calendar.sock')
  const bundle = join(home, 'bridge.cjs')
  writeFileSync(bundle, outputFiles[0].contents)
  const { startCalendarBridge } = require(bundle)
  const servers = []
  const actions = []
  async function start(handle = () => ({ removed: true })) {
    const server = await startCalendarBridge(async (input) => {
      actions.push(input)
      return handle(input)
    }, root)
    servers.push(server)
    return server
  }
  t.after(async () => {
    for (const server of servers) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
    delete require.cache[require.resolve(bundle)]
    rmSync(home, { recursive: true, force: true })
  })

  async function run(args = [], body = '') {
    const proc = spawn(process.execPath, [cli, ...args], {
      env: { HOME: home },
      cwd: home,
      stdio: 'pipe',
      timeout: 5000,
    })
    let stdout = '',
      stderr = ''
    proc.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk
    })
    proc.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk
    })
    proc.stdin.end(typeof body === 'string' ? body : JSON.stringify(body))
    const [code] = await once(proc, 'close')
    return { code, stdout, stderr }
  }

  async function raw(value, method = 'POST', route = '/calendar', extra = {}) {
    const body = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
    const req = request({
      socketPath: path,
      agent: false,
      method,
      path: route,
      signal: AbortSignal.timeout(3000),
      headers: { 'content-type': 'application/json', 'content-length': body.length, ...extra },
    })
    const response = once(req, 'response')
    req.end(body)
    const [res] = await response
    let text = ''
    for await (const part of res) text += part
    return { code: res.statusCode, text }
  }
  return { home, root, directory, path, actions, start, run, raw }
}

const fields = {
  title: 'Åbning 🎙',
  description: 'Welcome',
  start: '2030-05-01T18:00:00+02:00',
  privacy: 'private',
  madeForKids: false,
}

check('the CLI lists and edits over a private Unix socket, never over a TCP port', async (t) => {
  const h = fixture(t)
  const snapshot = {
    channel: 'Rehearsal',
    accountRevision: 'revision',
    timezone: 'Europe/Copenhagen',
    drafts: [],
    events: [],
  }
  const server = await h.start((input) =>
    input.action === 'list' ? { snapshot } : { draft: { ...input.fields, id: 'local', version: '1' } },
  )
  assert.equal(server.address(), h.path)
  assert.equal(lstatSync(h.directory).mode & 0o777, 0o700)
  const socket = lstatSync(h.path)
  assert.ok(socket.isSocket())
  assert.equal(socket.uid, process.getuid())
  assert.equal(socket.mode & 0o777, 0o600)
  const listed = await h.run(['list'])
  assert.equal(listed.code, 0, listed.stderr)
  assert.deepEqual(JSON.parse(listed.stdout), { snapshot })
  const save = { action: 'save', fields }
  const saved = await h.run([], save)
  assert.equal(saved.code, 0, saved.stderr)
  assert.deepEqual(JSON.parse(saved.stdout), { draft: { ...fields, id: 'local', version: '1' } })
  assert.deepEqual(h.actions, [{ action: 'list' }, save])
})

check('confirmed create and update, local removal and list each dispatch exactly once', async (t) => {
  const h = fixture(t)
  await h.start()
  const publish = { action: 'create', accountRevision: 'revision', confirm: 'SCHEDULE', fields }
  const requests = [
    { action: 'list' },
    { action: 'remove', id: 'local', version: '1' },
    publish,
    { ...publish, id: 'local', version: '1' },
    { ...publish, action: 'update', id: 'scheduled', version: '2' },
  ]
  for (const body of requests) assert.equal((await h.run([], body)).code, 0)
  assert.deepEqual(h.actions, requests)
})

check(
  'non-calendar commands, unconfirmed writes, browser requests and large or malformed input never reach the handler',
  async (t) => {
    const h = fixture(t)
    await h.start()
    const list = { action: 'list' }
    for (const args of [
      [{ action: 'start', confirm: 'GO LIVE' }],
      [{ action: 'delete' }],
      [{ action: 'create', confirm: true }],
      [{ action: 'update', confirm: 'schedule' }],
      [{ action: 'publish', confirm: 'SCHEDULE' }],
      ['{"action":"list"}{}'],
      ['not json'],
      // The listener must refuse oversize uploads before reading the rest.
      [list, 'POST', '/calendar', { 'content-length': 3 * 1024 * 1024 + 1 }],
      [{ action: 'save', fields: { ...fields, description: 'x'.repeat(33000) } }],
      [list, 'GET'],
      [list, 'POST', '/youtube/start'],
      [list, 'POST', '/calendar', { origin: 'http://127.0.0.1:41783' }],
      [list, 'POST', '/calendar', { 'content-type': 'text/plain' }],
    ])
      assert.equal((await h.raw(...args)).code, 400)
    for (const input of ['{"action":"create"}', '{"action":"stop"}', '{"action":"list"}{}', 'x'.repeat(33000)]) {
      const bad = await h.run([], input)
      assert.equal(bad.code, 1)
      assert.equal(bad.stdout, '')
    }
    assert.equal((await h.run(['save'])).code, 1)
    assert.deepEqual(h.actions, [])
  },
)

check('create can carry a base64 thumbnail up to the studio limit, while other requests stay small', async (t) => {
  const h = fixture(t)
  await h.start()
  const jpeg = Buffer.alloc(2 * 1024 * 1024)
  jpeg.set([255, 216, 255])
  const extras = { tags: 'game, art', categoryId: '20', thumbnail: 'data:image/jpeg;base64,' + jpeg.toString('base64') }
  const publish = { action: 'create', fields, confirm: 'SCHEDULE', accountRevision: 'revision', extras }
  const result = await h.run([], publish)
  assert.equal(result.code, 0, result.stderr)
  assert.equal(h.actions.length, 1)
  assert.equal(h.actions[0].extras.thumbnail.length, extras.thumbnail.length)
  assert.equal((await h.run([], { ...publish, action: 'update' })).code, 1)
  assert.equal(h.actions.length, 1)
})

check('safe validation errors reach the CLI, exceptions do not leak details or replay a write', async (t) => {
  const h = fixture(t)
  await h.start((input) => {
    if (input.action === 'save') return { error: 'Choose an audience.' }
    throw Error('private upstream text')
  })
  const invalid = await h.run([], { action: 'save', fields })
  assert.equal(invalid.code, 1)
  assert.deepEqual(JSON.parse(invalid.stdout), { error: 'Choose an audience.' })
  const failed = await h.run([], { action: 'create', fields, confirm: 'SCHEDULE', accountRevision: 'revision' })
  assert.equal(failed.code, 1)
  assert.match(JSON.parse(failed.stdout).error, /Check the calendar/)
  assert.doesNotMatch(failed.stdout + failed.stderr, /private upstream text|Åbning/)
  assert.equal(h.actions.length, 2)
})

check('the listener leaves files and links intact and refuses a shared calendar folder', async (t) => {
  const h = fixture(t)
  mkdirSync(h.directory, { recursive: true, mode: 0o700 })
  chmodSync(h.directory, 0o755)
  await assert.rejects(h.start())
  chmodSync(h.directory, 0o700)
  const other = join(h.home, 'other')
  writeFileSync(other, 'keep')
  symlinkSync(other, h.path)
  await assert.rejects(h.start())
  assert.equal(readFileSync(other, 'utf8'), 'keep')
  assert.ok(lstatSync(h.path).isSymbolicLink())
  rmSync(h.path)
  writeFileSync(h.path, 'keep')
  await assert.rejects(h.start())
  assert.equal(readFileSync(h.path, 'utf8'), 'keep')
})

check(
  'recovers a stale socket only, leaves a live listener intact and rejects unsafe socket permissions',
  async (t) => {
    const h = fixture(t)
    mkdirSync(h.directory, { recursive: true, mode: 0o700 })
    const crash = spawnSync(
      process.execPath,
      ['-e', "require('node:net').createServer().listen(process.argv[1],()=>process.exit(0))", h.path],
      { env: { HOME: h.home }, timeout: 3000 },
    )
    assert.equal(crash.status, 0)
    assert.ok(lstatSync(h.path).isSocket())
    await h.start()
    await assert.rejects(h.start())
    assert.equal((await h.run(['list'])).code, 0)
    chmodSync(h.path, 0o666)
    assert.equal((await h.run(['list'])).code, 1)
    assert.deepEqual(h.actions, [{ action: 'list' }])
  },
)

check('help needs no running studio and includes a JSON example, unavailability is explicit', async (t) => {
  const h = fixture(t)
  const help = await h.run(['--help'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /stdin/)
  assert.match(help.stdout, /"confirm":"SCHEDULE"/)
  const result = await h.run(['list'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Open Evani Live/)
  assert.ok(!result.stderr.includes(h.path))
})

check('Short uploads require distinct approval on both CLI and socket', async (t) => {
  const h = fixture(t)
  await h.start()
  const input = { action: 'scheduleShort', confirm: 'SCHEDULE' }
  assert.equal((await h.run([], input)).code, 1)
  assert.equal((await h.raw(input)).code, 400)
  assert.deepEqual(h.actions, [])
  for (const action of ['planShort', 'removeShort', 'scheduleShort']) {
    assert.equal((await h.run([], { action, confirm: 'SCHEDULE_SHORT' })).code, 0)
  }
  assert.equal(h.actions.length, 3)
})
