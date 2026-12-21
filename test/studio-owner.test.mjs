import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'esbuild'

// Use the real bridge and socket lifetimes on isolated ports. No requests
// reach another studio, the local Link agent or the user's YouTube account.
const mocks = new Map([
  ['./youtubeKeychain', 'export const runKeychain = async () => null'],
  [
    './producerBridge',
    'export const producerKey = () => "", createProducerBridge = ()=>({receive:()=>({ready:false})})',
  ],
  ['node:http', 'export let route; export const createServer = fn => ({ listen(){route=fn} })'],
  [
    './youtube',
    `
    let live = false
    export const setLive = value => { live=value }
    export const producerBroadcast = () => null, isBroadcasting = () => live
    export const currentStyleAccount = id => id === 'current'
    export const studioSpeakingProfile = async (input, owns) => input?.revision === 'current' && owns() ? {profile:{notes:'Use direct language.'}} : {cancelled:true}
    export const calls = []
    export const youtube = async action => {
      calls.push(action)
      if (action === 'start') live = true
      if (action === 'stop') live = false
      return {accepted:true}
    }
    export class StaleAccount extends Error {}
    export const startYouTube = () => {}, youtubeConnectionView = () => ({})
  `,
  ],
  ['./youtubeReturn', 'export const youtubeReturnPage = () => "return"'],
  ['./introStore', 'export const createIntroStore = () => ({current:()=>null,request:(req,res)=>res.end("intro")})'],
  [
    './screens',
    `
    export const screenRequest = (req,res) => {
      if (req.url === '/sources') res.end('[]')
      else res.write('relay')
    }
  `,
  ],
  ['./searchCopy', 'export const hasLocalWriter = () => false, searchCopy = () => ({})'],
])
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    contents: 'import "./serve"; export {route} from "node:http"; export {calls,setLive} from "./youtube"',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  plugins: [
    {
      name: 'owner-fixture',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (args) =>
          mocks.has(args.path) ? { path: args.path, namespace: 'mock' } : undefined,
        )
        b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({ contents: mocks.get(args.path) }))
      },
    },
  ],
})
const require = createRequire(import.meta.url)
const host = '127.0.0.1:41783'
const statusPath = '/studio/status'
const openPath = '/studio/open'

async function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'evani-owner-'))
  const bundle = join(temp, 'studio.cjs')
  writeFileSync(bundle, outputFiles[0].contents)
  writeFileSync(join(temp, 'Evani-Studio.html'), '<title>Test</title>')
  const api = require(bundle)
  const server = createServer(api.route)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    api.setLive(false)
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    delete require.cache[require.resolve(bundle)]
    rmSync(temp, { recursive: true, force: true })
  })

  function begin(path, id, overrides = {}, method = 'POST') {
    return request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path,
      method,
      headers: {
        host,
        ...(method === 'POST' ? { origin: 'http://' + host, 'x-evani-studio': '1' } : {}),
        ...(id ? { 'x-evani-window': id } : {}),
        ...overrides,
      },
      signal: AbortSignal.timeout(10000),
    })
  }
  async function send(path, id, headers, method = 'POST') {
    const req = begin(path, id, headers, method)
    req.end(method === 'POST' ? '{}' : undefined)
    const [res] = await once(req, 'response')
    if (res.statusCode === 200 && (path === openPath || path.startsWith('/watch/') || path.startsWith('/sound/'))) {
      const [data] = await once(res, 'data')
      assert.equal(data.toString(), path === openPath ? 'ready\n' : 'relay')
      return res
    }
    let body = ''
    for await (const part of res) body += part
    return { statusCode: res.statusCode, body }
  }
  async function status() {
    const reply = await send(statusPath)
    assert.equal(reply.statusCode, 200)
    return JSON.parse(reply.body)
  }
  async function idle() {
    for (let i = 0; i < 100 && (await status()).busy; i++) await wait(10)
    assert.deepEqual(await status(), { busy: false, broadcasting: false })
  }
  async function open(id) {
    const res = await send(openPath, id)
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /^text\/plain/)
    return res
  }
  return { api, server, send, begin, status, idle, open }
}

test('open and status require the studio origin, status exposes only availability', async (t) => {
  const h = await fixture(t)
  for (const path of [openPath, statusPath]) {
    for (const bad of [{ host: 'localhost:41783' }, { origin: 'https://example.invalid' }, { 'x-evani-studio': '0' }])
      assert.equal((await h.send(path, randomUUID(), bad)).statusCode, 403)
    assert.equal((await h.send(path, undefined, {}, 'GET')).statusCode, 403)
  }
  for (const id of [undefined, 'bad', randomUUID() + ', ' + randomUUID()]) {
    assert.equal((await h.send(openPath, id)).statusCode, 423)
  }
  await h.idle()
  const id = randomUUID()
  const lease = await h.open(id)
  assert.deepEqual(await h.status(), { busy: true, broadcasting: false })
  assert.equal((await h.send('/', undefined, {}, 'GET')).body, '<title>Test</title>')
  assert.equal((await h.send('/google-return', undefined, {}, 'GET')).body, 'return')
  assert.equal((await h.send('/intro/media/test', undefined, {}, 'GET')).body, 'intro')
  lease.destroy()
  await h.idle()
})

test('key settings stay inside the owning studio and reject writes during a stream', async (t) => {
  const h = await fixture(t)
  const id = randomUUID()
  const lease = await h.open(id)
  const path = '/producer/key'
  assert.equal((await h.send(path, id, { origin: 'https://example.invalid' })).statusCode, 403)
  assert.equal((await h.send(path, randomUUID())).statusCode, 423)
  const submit = async (data) => {
    const req = h.begin(path, id)
    req.end(JSON.stringify(data))
    const [res] = await once(req, 'response')
    let response = ''
    for await (const part of res) response += part
    return { status: res.statusCode, response }
  }
  const result = await submit({ action: 'status' })
  assert.equal(result.status, 200)
  assert.deepEqual(JSON.parse(result.response), { configured: false, saved: false })
  assert.equal((await submit({ action: 'save', value: 'x'.repeat(1234) })).status, 413)
  h.api.setLive(true)
  assert.match((await submit({ action: 'remove' })).response, /Finish the stream/)
  h.api.setLive(false)
  lease.destroy()
  await h.idle()
})

test('only one simultaneous window wins, blocking missing or stale IDs on every POST route', async (t) => {
  const h = await fixture(t)
  const ids = [randomUUID(), randomUUID()]
  const replies = await Promise.all(ids.map((id) => h.send(openPath, id)))
  const winner = replies.findIndex((res) => res.statusCode === 200)
  assert.notEqual(winner, -1)
  assert.equal(replies[1 - winner].statusCode, 423)
  const active = ids[winner],
    other = ids[1 - winner]
  for (const path of [
    '/youtube/state',
    '/youtube/calendar',
    '/youtube/start',
    '/youtube/chunk/test',
    '/youtube/stop',
    '/youtube/send',
    '/youtube/disconnect',
    '/sources',
    '/watch/test',
    '/sound/test',
    '/intro/state',
    '/intro/save',
    '/intro/config',
    '/intro/remove',
    '/seo',
  ]) {
    for (const id of [undefined, other]) {
      const res = await h.send(path, id)
      assert.equal(res.statusCode, 423, path)
      assert.equal(res.body, '')
    }
  }
  assert.deepEqual(h.api.calls, [])
  for (const path of ['/youtube/state', '/sources', '/intro/state', '/seo'])
    assert.equal((await h.send(path, active)).statusCode, 200)
  const relay = await h.send('/watch/test', active)
  const closed = new Promise((resolve) => relay.once('close', resolve))
  replies[winner].destroy()
  await h.idle()
  await closed
  await h.open(other)
  assert.equal((await h.send('/youtube/state', active)).statusCode, 423)
  assert.equal((await h.send('/youtube/state', other)).statusCode, 200)
})

test(
  'replacement connections survive stale close and stream keepalives after the request completes',
  { timeout: 8000 },
  async (t) => {
    const h = await fixture(t)
    h.server.requestTimeout = 1000
    const id = randomUUID()
    const first = await h.open(id)
    const finished = once(first, 'end')
    const second = await h.open(id)
    await finished
    assert.equal((await h.send(openPath, randomUUID())).statusCode, 423)
    const [heartbeat] = await once(second, 'data')
    assert.equal(heartbeat.toString(), 'keepalive\n')
    assert.equal((await h.send('/youtube/state', id)).statusCode, 200)
    second.destroy()
    await h.idle()
  },
)

test('an active sender retains chunk and stop access after keepalive loss and can reconnect', async (t) => {
  const h = await fixture(t)
  const sender = randomUUID(),
    other = randomUUID()
  const lease = await h.open(sender)
  assert.equal((await h.send('/youtube/start', sender)).statusCode, 200)
  lease.destroy()
  assert.deepEqual(await h.status(), { busy: true, broadcasting: true })
  assert.equal((await h.send(openPath, other)).statusCode, 423)
  assert.equal((await h.send('/youtube/chunk/test', sender)).statusCode, 200)
  assert.equal((await h.send('/youtube/stop', other)).statusCode, 423)
  const retry = await h.open(sender)
  assert.equal((await h.send(openPath, other)).statusCode, 423)
  retry.destroy()
  assert.equal((await h.send('/youtube/stop', sender)).statusCode, 200)
  await h.idle()
  await h.open(other)
  assert.deepEqual(h.api.calls, ['start', 'chunk/test', 'stop'])
})

test('a live bridge without a known owner cannot be claimed', async (t) => {
  const h = await fixture(t)
  h.api.setLive(true)
  assert.deepEqual(await h.status(), { busy: true, broadcasting: true })
  assert.equal((await h.send(openPath, randomUUID())).statusCode, 423)
  h.api.setLive(false)
  await h.open(randomUUID())
})

test('loss of ownership mid-request blocks a late Go live click before dispatch', async (t) => {
  const h = await fixture(t)
  const sender = randomUUID()
  const lease = await h.open(sender)
  const received = once(h.server, 'request')
  const request = h.begin('/youtube/start', sender, { 'content-length': 2 })
  const result = once(request, 'response')
  request.write('{')
  await received
  lease.destroy()
  await h.idle()
  await h.open(randomUUID())
  request.end('}')
  const [res] = await result
  assert.equal(res.statusCode, 423)
  res.resume()
  assert.deepEqual(h.api.calls, [])
  assert.deepEqual(await h.status(), { busy: true, broadcasting: false })
})
