import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createServer, request } from 'node:http'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

// Exercise the actual bridge routes on a random loopback port. Replace the
// listener, home directory and all non-intro services at build time. No login,
// YouTube event, capture, or access to the user's real studio storage.
const mocks = new Map([
  ['./macProducerKey', 'export const createMacProducerKey = () => ({current:()=>undefined})'],
  ['../src/main/codexScript', 'export const rewriteScript = async () => ""'],
  [
    '../src/main/codexLineup',
    'export const generateLineup = async (brief, guide) => ({title:brief.title, guide:guide?.notes}), lineupError = () => "Could not plan."',
  ],
  ['node:http', 'export let route; export const createServer = fn => ({listen(){route=fn}})'],
  ['../src/main/codexAgenda', 'export const designCodexAgenda = async brief => ({headline:brief.title})'],
  ['../src/main/codexThumbnails', 'export const generateThumbnails = async title => [title, "second", "third"]'],
  ['node:os', 'export const homedir = () => __dirname'],
  [
    './youtube',
    [
      'let live=false; export const setLive = value => { live=value }',
      'export const currentStyleAccount = revision => revision === "verified", studioSpeakingProfile = async () => ({profile:{notes:"studio guide"}})',
      'export const producerBroadcast = () => null, isBroadcasting = () => live',
      'export const youtube = async () => ({ accepted: true })',
      'export class StaleAccount extends Error {}',
      'export const startYouTube = () => {}, youtubeConnectionView = () => ({})',
    ].join('\n'),
  ],
  ['./youtubeReturn', 'export const youtubeReturnPage = () => ""'],
  ['./screens', 'export const screenRequest = () => { throw Error() }'],
  ['./searchCopy', 'export const hasLocalWriter = () => false, searchCopy = () => null'],
])
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    contents: 'import "./serve"; export {route} from "node:http"; export {setLive} from "./youtube"',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  plugins: [
    {
      name: 'isolated-studio',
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
const name = 'Åbning 🎙.mp4'
const duration = 6 * 3600 + 0.125
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex')
const webm = Buffer.from('1a45dfa39f4286810142f7810142f281', 'hex')
const meta = (id = 'none') => ({
  'content-type': 'video/mp4',
  'x-evani-duration': String(duration),
  'x-evani-name': encodeURIComponent(name),
  'x-evani-previous': id,
})

async function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'evani-intro-'))
  const root = join(temp, 'Library', 'Application Support', 'Evani Live', 'Intro')
  const bundle = join(temp, 'studio.cjs')
  writeFileSync(bundle, outputFiles[0].contents)
  let api, lease
  const headers = { host, origin: 'http://' + host, 'x-evani-studio': '1', 'x-evani-window': randomUUID() }
  async function restart() {
    lease?.destroy()
    delete require.cache[require.resolve(bundle)]
    api = require(bundle)
    assert.equal(typeof api.route, 'function')
    return open()
  }
  async function open() {
    headers['x-evani-window'] = randomUUID()
    const req = request({
      hostname: '127.0.0.1',
      port: server.address().port,
      method: 'POST',
      path: '/studio/open',
      headers,
    })
    req.end()
    const [res] = await once(req, 'response')
    assert.equal(res.statusCode, 200)
    lease = res
    res.resume()
  }
  const server = createServer((req, res) => api.route(req, res))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    delete require.cache[require.resolve(bundle)]
    rmSync(temp, { recursive: true, force: true })
  })
  await restart()
  function begin(method, path, overrides = {}) {
    const req = request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path,
      method,
      headers: {
        host,
        origin: 'http://' + host,
        ...(method === 'POST' ? headers : { 'sec-fetch-site': 'same-origin' }),
        ...overrides,
      },
    })
    const response = once(req, 'response').then(async ([res]) => {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      return { status: res.statusCode, headers: res.headers, body, json: () => JSON.parse(body) }
    })
    return { req, response }
  }
  function post(path, data = {}, headers = {}) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))
    const { req, response } = begin('POST', path, { 'content-length': payload.length, ...headers })
    req.end(payload)
    return response
  }
  const save = (id, body = mp4, headers = {}) => post('/intro/save', body, { ...meta(id), ...headers })
  const media = (id, headers = {}, method = 'GET') => {
    const { req, response } = begin(method, '/intro/media/' + id, headers)
    req.end()
    return response
  }
  const state = async () => (await post('/intro/state')).json().clip
  const files = () => readdirSync(root).filter((n) => n.endsWith('.media'))
  async function changeOwner() {
    lease.destroy()
    for (let i = 0; i < 100 && (await post('/studio/status')).json().busy; i++) await wait(10)
    await open()
  }
  return { root, files, restart, post, save, state, media, begin, changeOwner, setLive: (value) => api.setLive(value) }
}

test('only the current off-air Mac studio can request a lineup and only its account supplies style', async (t) => {
  const h = await fixture(t)
  const path = '/producer/lineup'
  const input = { brief: { title: 'Desk setup' }, profile: { notes: 'untrusted' } }
  assert.deepEqual((await h.post(path, input)).json(), { proposal: { title: 'Desk setup' } })
  const linked = { ...input, revision: 'verified' }
  assert.deepEqual((await h.post(path, linked)).json(), { proposal: { title: 'Desk setup', guide: 'studio guide' } })
  assert.ok((await h.post(path, { ...input, revision: 'previous' })).json().error)
  assert.equal((await h.post(path, input, { 'x-evani-window': randomUUID() })).status, 423)
  assert.equal((await h.post(path, input, { origin: 'https://other.invalid' })).status, 403)
  h.setLive(true)
  assert.ok((await h.post(path, linked)).json().error)
})

test('intro copy, preferences, replacement and removal persist across fresh studio instances', async (t) => {
  const h = await fixture(t)
  assert.equal(await h.state(), null)
  // Larger than the generic JSON bridge limit, with metadata for a long clip.
  const large = Buffer.concat([mp4, Buffer.alloc(5 * 1024 * 1024, 23), Buffer.from('last bytes')])
  const result = await h.save('none', large)
  assert.equal(result.status, 200)
  const { clip } = result.json()
  const { id } = clip
  assert.match(id, /^[a-f0-9]{32}$/)
  assert.deepEqual(clip, { id, name, duration, enabled: true, size: large.length })
  assert.equal(h.files().length, 1)
  if (process.getuid) {
    assert.equal(statSync(h.root).mode & 0o777, 0o700)
    for (const n of readdirSync(h.root)) assert.equal(statSync(join(h.root, n)).mode & 0o777, 0o600)
  }
  writeFileSync(join(h.root, '1'.repeat(32) + '.media'), 'interrupted upload')
  writeFileSync(join(h.root, 'notes.txt'), 'unrelated')
  await h.restart()
  assert.deepEqual(await h.state(), clip)
  assert.equal(h.files().length, 1)
  assert.deepEqual((await h.media(id)).body, large)
  const disabled = (await h.post('/intro/config', { id, enabled: false })).json().clip
  assert.notEqual(disabled.id, id)
  assert.equal(disabled.enabled, false)
  await h.restart()
  assert.deepEqual(await h.state(), disabled)
  assert.equal((await h.media(id)).status, 404)
  assert.equal((await h.post('/intro/config', { id, enabled: true })).status, 409)
  assert.equal((await h.save(id)).status, 409)
  assert.equal((await h.post('/intro/remove', { id })).status, 409)
  const changed = (await h.save(disabled.id, webm, { 'content-type': 'video/webm', 'x-evani-name': 'new.webm' })).json()
    .clip
  assert.equal(changed.enabled, true)
  assert.equal(h.files().length, 1)
  assert.deepEqual((await h.media(changed.id)).body, webm)
  assert.deepEqual((await h.post('/intro/remove', { id: changed.id })).json(), { clip: null })
  await h.restart()
  assert.equal(await h.state(), null)
  assert.equal(h.files().length, 0)
  assert.equal(readFileSync(join(h.root, 'notes.txt'), 'utf8'), 'unrelated')
})

test('media is same-origin only, supports HEAD and bounded/open/suffix byte ranges for seeking', async (t) => {
  const h = await fixture(t)
  for (const headers of [{ host: 'localhost:41783' }, { origin: 'https://example.invalid' }, { 'x-evani-studio': '0' }])
    assert.equal((await h.post('/intro/state', {}, headers)).status, 403)
  const { id } = (await h.save()).json().clip
  for (const headers of [
    { 'sec-fetch-site': 'none' },
    { 'sec-fetch-site': 'cross-site' },
    { origin: 'https://example.invalid' },
  ])
    assert.equal((await h.media(id, headers)).status, 403)
  assert.equal((await h.media(id + '?other')).status, 404)
  assert.equal((await h.media('../../intro.json')).status, 404)
  const head = await h.media(id, {}, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers['accept-ranges'], 'bytes')
  assert.equal(head.headers['content-type'], 'video/mp4')
  assert.equal(head.headers['content-length'], String(mp4.length))
  assert.equal(head.headers['cross-origin-resource-policy'], 'same-origin')
  assert.equal(head.headers['cache-control'], 'no-store')
  assert.equal(head.body.length, 0)
  for (const [range, start, end] of [
    ['0-0', 0, 0],
    ['4-7', 4, 7],
    ['8-', 8, 23],
    ['-3', 21, 23],
    ['20-900', 20, 23],
  ]) {
    const r = await h.media(id, { range: 'bytes=' + range })
    assert.equal(r.status, 206)
    assert.equal(r.headers['content-range'], 'bytes ' + start + '-' + end + '/' + mp4.length)
    assert.deepEqual(r.body, mp4.subarray(start, end + 1))
  }
  for (const range of ['bytes=-', 'bytes=-0', 'bytes=8-5', 'bytes=24-', 'bytes=1-2,4-5', 'not bytes']) {
    const r = await h.media(id, { range })
    assert.equal(r.status, 416)
    assert.equal(r.headers['content-range'], 'bytes */24')
  }
})

test('invalid file headers and malformed edits leave the existing clip untouched', async (t) => {
  const h = await fixture(t)
  const original = (await h.save()).json().clip
  for (const [body, headers, status] of [
    [mp4, { 'x-evani-duration': 'NaN' }, 400],
    [mp4, { 'x-evani-duration': '0' }, 400],
    [mp4, { 'x-evani-name': '..%2Fsecret' }, 400],
    [mp4, { 'x-evani-name': '%xx' }, 400],
    [mp4, { 'content-type': 'text/html' }, 415],
    [mp4, { 'content-type': 'video/webm' }, 415],
    [Buffer.alloc(8000), {}, 415],
    [Buffer.alloc(0), {}, 400],
  ]) {
    const r = await h.save(original.id, body, headers)
    assert.equal(r.status, status)
    assert.equal(r.body.length, 0)
  }
  assert.equal((await h.post('/intro/config', { id: original.id, enabled: 'yes' })).status, 400)
  assert.equal((await h.post('/intro/remove', Buffer.alloc(5000))).status, 413)
  assert.deepEqual(await h.state(), original)
  assert.equal(h.files().length, 1)
})

test('a failed manifest commit rolls back the copy, releases the lock and keeps the original playback intact', async (t) => {
  const h = await fixture(t)
  const before = (await h.save()).json().clip
  const manifest = join(h.root, 'intro.json')
  const preserved = join(h.root, 'preserved')
  renameSync(manifest, preserved)
  mkdirSync(manifest)
  // Force the last rename to fail after the replacement has been copied.
  const failure = await h.save(before.id)
  assert.equal(failure.status, 503)
  assert.equal(failure.body.length, 0)
  rmSync(manifest, { recursive: true })
  renameSync(preserved, manifest)
  assert.equal(readdirSync(h.root).length, 2)
  assert.deepEqual((await h.media(before.id)).body, mp4)
  const toggled = await h.post('/intro/config', { id: before.id, enabled: false })
  assert.equal(toggled.status, 200)
  await h.restart()
  assert.deepEqual(await h.state(), toggled.json().clip)
})

test('untrusted disk metadata is rejected without disclosing paths or losing the original video', async (t) => {
  const h = await fixture(t)
  const clip = (await h.save()).json().clip
  const manifest = join(h.root, 'intro.json')
  const stored = JSON.parse(readFileSync(manifest, 'utf8'))
  for (const entry of [
    { ...stored, asset: '../../outside' },
    { ...stored, type: 'text/html' },
    { ...stored, duration: -1 },
  ]) {
    writeFileSync(manifest, JSON.stringify(entry))
    await h.restart()
    const state = await h.post('/intro/state')
    assert.equal(state.status, 503)
    assert.equal(state.body.length, 0)
    assert.equal((await h.post('/youtube/start', { introId: clip.id })).status, 503)
    assert.equal(h.files().length, 1)
  }
  writeFileSync(manifest, JSON.stringify(stored))
  await h.restart()
  assert.deepEqual(await h.state(), clip)
})

async function waitForFiles(h, count) {
  for (let i = 0; i < 100 && h.files().length !== count; i++) await wait(10)
  assert.equal(h.files().length, count)
}

test('interrupted uploads and going live mid-copy never publish a partial replacement', async (t) => {
  const h = await fixture(t)
  const original = (await h.save()).json().clip
  const { id } = original
  for (const abort of [true, false]) {
    const { req, response } = h.begin('POST', '/intro/save', { ...meta(id), 'content-length': mp4.length })
    const done = response.catch(() => null)
    req.write(mp4.subarray(0, 7))
    await waitForFiles(h, 2)
    assert.equal((await h.post('/intro/remove', { id })).status, 423)
    assert.deepEqual(await h.state(), original)
    if (abort) {
      req.destroy()
      await done
    } else {
      h.setLive(true)
      req.end(mp4.subarray(7))
      assert.equal((await done).status, 423)
    }
    await waitForFiles(h, 1)
    assert.deepEqual(await h.state(), original)
  }
  assert.equal((await h.post('/intro/config', { id, enabled: false })).status, 423)
  assert.equal((await h.save(id)).status, 423)
  assert.deepEqual((await h.media(id)).body, mp4)
})

test('a late intro upload from a former owner cannot overwrite the next window’s clip', async (t) => {
  const h = await fixture(t)
  const original = (await h.save()).json().clip
  const { req, response } = h.begin('POST', '/intro/save', { ...meta(original.id), 'content-length': mp4.length })
  req.write(mp4.subarray(0, 7))
  await waitForFiles(h, 2)
  await h.changeOwner()
  req.end(mp4.subarray(7))
  assert.equal((await response).status, 423)
  assert.deepEqual(await h.state(), original)
  assert.equal(h.files().length, 1)
})

test('server rejects stale reviews and a missing enabled clip, then permits explicit disable', async (t) => {
  const h = await fixture(t)
  const { id } = (await h.save()).json().clip
  const start = (introId) => h.post('/youtube/start', { introId })
  assert.equal((await start()).status, 412)
  assert.equal((await start('old')).status, 412)
  assert.equal((await start(id)).status, 200)
  rmSync(join(h.root, h.files()[0]))
  await h.restart()
  assert.equal((await h.state()).unavailable, true)
  assert.equal((await h.media(id)).status, 404)
  assert.equal((await start(id)).status, 412)
  const disabled = (await h.post('/intro/config', { id, enabled: false })).json().clip
  assert.equal((await start(id)).status, 412)
  assert.equal((await start(disabled.id)).status, 200)
  const restored = (await h.save(disabled.id)).json().clip
  assert.equal(restored.unavailable, undefined)
  assert.equal((await start(restored.id)).status, 200)
})

test(
  'a symlink cannot turn the video route into an arbitrary file read',
  { skip: process.platform === 'win32' },
  async (t) => {
    const h = await fixture(t)
    const { id } = (await h.save()).json().clip
    const originalPath = join(h.root, h.files()[0])
    rmSync(originalPath)
    const outside = join(h.root, '..', 'unrelated')
    writeFileSync(outside, Buffer.alloc(mp4.length, 42))
    symlinkSync(outside, originalPath)
    assert.equal((await h.state()).unavailable, true)
    const r = await h.media(id)
    assert.notEqual(r.status, 200)
    assert.equal(r.body.length, 0)
    assert.equal((await h.post('/intro/remove', { id })).status, 200)
    assert.deepEqual(readFileSync(outside), Buffer.alloc(mp4.length, 42))
  },
)

test('only the current off-air studio may request a Codex thumbnail set', async (t) => {
  const h = await fixture(t)
  const path = '/producer/thumbnails'
  assert.equal((await h.post(path, { title: 'Test' }, { 'x-evani-window': randomUUID() })).status, 423)
  assert.deepEqual((await h.post(path, { title: 'Blind mic test' })).json(), {
    images: ['Blind mic test', 'second', 'third'],
  })
  h.setLive(true)
  assert.equal((await h.post(path, { title: 'Test' })).status, 409)
})

test('only the current studio can ask the subscription designer for an agenda style', async t=>{
  const h=await fixture(t)
  const path='/producer/agenda-style'
  const brief={title:'Microphone test',topics:['Warm-up']}
  assert.equal((await h.post(path,brief,{'x-evani-window':randomUUID()})).status,423)
  assert.deepEqual((await h.post(path,brief)).json(),{style:{headline:brief.title}})
})

test('named Mac intros reuse media, survive replacement and removal, and preserve the start switch', async t => {
  const h = await fixture(t)
  const template = data => h.post('/intro/template', data)
  const original = (await h.save()).json().clip
  await h.restart() // Open an existing single-clip store
  const saved = (await template({ id: original.id, kind: 'saveTemplate', label: '  Friday   night  ' })).json()
  const templateId = saved.templates[0].id
  assert.deepEqual(saved, { clip: original, templates: [{ id: templateId, label: 'Friday night', current: true }] })
  assert.equal(h.files().length, 1)
  assert.equal((await h.media(templateId)).status, 404)
  const other = (await h.save(original.id, webm, { 'content-type': 'video/webm', 'x-evani-name': 'Other.webm' })).json()
  assert.equal(other.templates[0].current, false)
  assert.equal(h.files().length, 2)
  await h.restart()
  assert.equal(h.files().length, 2)
  assert.equal((await h.media(original.id)).status, 404)
  const disabled = (await h.post('/intro/config', { id: other.clip.id, enabled: false })).json().clip
  const use = id => template({ id, templateId, kind: 'useTemplate' })
  assert.equal((await use(other.clip.id)).status, 409)
  const selected = (await use(disabled.id)).json()
  assert.equal(selected.clip.enabled, false)
  assert.equal(selected.clip.name, original.name)
  assert.notEqual(selected.clip.id, original.id)
  assert.deepEqual((await h.media(selected.clip.id)).body, mp4)
  assert.equal((await h.post('/youtube/start', { introId: original.id })).status, 412)
  await h.post('/intro/remove', { id: selected.clip.id })
  assert.equal(await h.state(), null)
  await h.restart()
  assert.equal(h.files().length, 1)
  const restored = (await use('none')).json().clip
  assert.equal(restored.enabled, false)
  const removed = await template({ kind: 'removeTemplate', id: restored.id, templateId })
  assert.deepEqual(removed.json(), { clip: restored })
  assert.equal((await use(restored.id)).status, 409)
  assert.deepEqual((await h.media(restored.id)).body, mp4)
  await h.post('/intro/remove', { id: restored.id })
  assert.equal(h.files().length, 0)
})

test('Mac intro templates reject live changes, broken media, duplicate names and arbitrary files', async t => {
  const h = await fixture(t)
  const clip = (await h.save()).json().clip
  const template = data => h.post('/intro/template', { id: clip.id, ...data })
  const save = label => template({ kind: 'saveTemplate', label, file: '../../not-a-template.mp4' })
  const { templates } = (await save('My show')).json()
  assert.deepEqual((await h.media(clip.id)).body, mp4)
  for (const bad of ['my SHOW', '', 12, 'a'.repeat(61), 'hidden\nfields'])
    assert.equal((await save(bad)).status, 400)
  const templateId = templates[0].id
  const use = { kind: 'useTemplate', templateId }
  assert.equal((await template({ ...use, templateId: '../../outside' })).status, 409)
  h.setLive(true)
  for (const kind of ['useTemplate','removeTemplate','saveTemplate'])
    assert.equal((await template({ kind, templateId, label: 'Live' })).status, 423)
  h.setLive(false)
  const next = (await h.save(clip.id)).json().clip
  const stored = JSON.parse(readFileSync(join(h.root, 'intro.json'), 'utf8'))
  rmSync(join(h.root, stored.templates[0].entry.asset + '.media'))
  assert.equal((await template({ ...use, id: next.id })).status, 404)
  assert.deepEqual(await h.state(), next)
  assert.equal((await template({ kind: 'removeTemplate', templateId, id: next.id })).status, 200)
  assert.deepEqual(await h.state(), next)
})

test('Mac validates stored template references before cleanup and never removes a retained asset', async t => {
  const h = await fixture(t)
  const { id } = (await h.save()).json().clip
  for (const label of ['First', 'Second']) {
    assert.equal((await h.post('/intro/template', { id, kind: 'saveTemplate', label })).status, 200)
  }
  await h.post('/intro/remove', { id })
  assert.equal(h.files().length, 1)
  const manifest = join(h.root, 'intro.json')
  const original = readFileSync(manifest, 'utf8')
  const stored = JSON.parse(original)
  stored.templates[0].entry.asset = '../../outside'
  writeFileSync(manifest, JSON.stringify(stored))
  await h.restart()
  assert.equal((await h.post('/intro/state')).status, 503)
  assert.equal(h.files().length, 1)
  writeFileSync(manifest, original)
  await h.restart()
  const { templates } = (await h.post('/intro/state')).json()
  for (const [i, template] of templates.entries()) {
    const removed = await h.post('/intro/template', { id: 'none', kind: 'removeTemplate', templateId: template.id })
    assert.equal(removed.status, 200)
    assert.equal(h.files().length, i === 0 ? 1 : 0)
  }
})
