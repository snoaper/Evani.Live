import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'short-upload-'))
const outfile = join(dir, 'upload.cjs')
await build({ entryPoints: ['preview/youtubeShorts.ts'], bundle: true, platform: 'node', outfile })
const { uploadShort, ShortUploadError } = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

const channelId = 'UC_fixture'
const videoId = 'vId_123-abc'
const start = '2099-12-01T18:00:00+01:00'
const utc = '2099-12-01T17:00:00.000Z'
const data = {
  title: 'One tree',
  description: 'From tree to forest 🌳',
  tags: ['AI', 'game development'],
  madeForKids: false,
  start,
}
const media = Buffer.from('0000ftypisom')
const api = 'https://www.googleapis.com/upload/youtube/v3/videos'
const session = api + '?upload_id=DO_NOT_LOG'
const status = { uploadStatus: 'uploaded', privacyStatus: 'private', publishAt: utc, selfDeclaredMadeForKids: false }

function fixture(t, opts = {}) {
  const blocked = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Network disabled')
  })
  t.after(() => assert.equal(blocked.mock.callCount(), 0))
  const calls = [],
    ids = []
  let stale = false
  const client = {
    token: async () => {
      if (opts.stale === 'token') stale = true
      return 'DO_NOT_LOG'
    },
    fetch: async (url, init) => {
      const u = new URL(url)
      calls.push({ path: u.pathname, params: Object.fromEntries(u.searchParams), ...init })
      const n = calls.length
      if (opts.stale === n) stale = true
      if (opts.fail === n) throw Error('DO_NOT_LOG')
      if (opts.deny === n) return new Response('DO_NOT_LOG', { status: 403 })
      if (n === 1) return Response.json({ items: [{ id: opts.channelId ?? channelId }] })
      if (n === 2) return new Response(null, { headers: { Location: opts.location ?? session } })
      if (n === 3) return Response.json({ id: opts.id ?? videoId })
      if (n === 4)
        return Response.json({
          items: [{ id: videoId, snippet: { channelId }, status: { ...status, ...opts.status }, ...opts.saved }],
        })
      throw Error('Unexpected request')
    },
  }
  const run = (fields = {}, bytes = media) =>
    uploadShort(
      client,
      channelId,
      { ...data, ...fields },
      bytes,
      () => {
        if (stale) throw Error('DO_NOT_LOG')
      },
      (id) => {
        ids.push([id, calls.length])
        if (opts.disk) throw Error('DO_NOT_LOG')
      },
    )
  return { client, calls, ids, run }
}
test('a Short is private until the scheduled time, with subscriber notifications off and no broadcast', async (t) => {
  const { calls, ids, run } = fixture(t)
  assert.deepEqual(await run(), { id: videoId, start: utc })
  assert.deepEqual(ids, [[videoId, 3]])
  assert.deepEqual(
    calls.map((c) => [c.method, c.path]),
    [
      ['GET', '/youtube/v3/channels'],
      ['POST', '/upload/youtube/v3/videos'],
      ['PUT', '/upload/youtube/v3/videos'],
      ['GET', '/youtube/v3/videos'],
    ],
  )
  assert(
    calls.every(
      (c) =>
        c.headers.Authorization === 'Bearer DO_NOT_LOG' && c.redirect === 'error' && c.signal instanceof AbortSignal,
    ),
  )
  assert.deepEqual(calls[0].params, { part: 'id', mine: 'true' })
  assert.deepEqual(calls[1].params, { part: 'snippet,status', notifySubscribers: 'false', uploadType: 'resumable' })
  assert.deepEqual(JSON.parse(calls[1].body), {
    snippet: { title: data.title, description: data.description, tags: data.tags, categoryId: '20' },
    status: { privacyStatus: 'private', publishAt: utc, selfDeclaredMadeForKids: false },
  })
  assert.equal(calls[1].headers['X-Upload-Content-Length'], String(media.length))
  assert.deepEqual(calls[2].body, media)
  assert.equal(calls[2].headers['Content-Type'], 'video/mp4')
  assert.equal(calls[3].params.id, videoId)
})
test('explicit child-directed setting survives upload and independent readback', async (t) => {
  const { calls, run } = fixture(t, {
    status: {
      selfDeclaredMadeForKids: true,
      madeForKids: true,
      uploadStatus: 'processed',
      publishAt: '2099-12-01T17:00:00Z',
    },
  })
  await run({ madeForKids: true })
  assert.equal(JSON.parse(calls[1].body).status.selfDeclaredMadeForKids, true)
})
test('an invalid time, wrong credentials, missing audience or invalid media makes no upload request', async (t) => {
  const { client, calls, run } = fixture(t)
  for (const bad of [
    { start: '2020-01-01T12:00Z' },
    { start: '2099-02-29T14:00Z' },
    { start: '2099-02-20T12:00' },
    { madeForKids: null },
    { tags: ['bad<tag'] },
    { title: '' },
  ]) {
    await assert.rejects(run(bad), { uncertain: false })
  }
  await assert.rejects(run({}, Buffer.from('not video')), { uncertain: false })
  client.apiKey = () => 'DO_NOT_LOG'
  await assert.rejects(run(), { uncertain: false })
  assert.equal(calls.length, 0)
})
test('the verified session never sends media to another channel or an untrusted upload host', async (t) => {
  for (const opts of [
    { channelId: 'other' },
    ...[
      'https://evil.invalid',
      'http://www.googleapis.com/upload/youtube/v3/videos',
      api + '/bad',
      api.replace('https://', 'https://user@'),
    ].map((base) => ({ location: base + '?upload_id=DO_NOT_LOG' })),
  ]) {
    const { run, calls } = fixture(t, opts)
    await assert.rejects(
      run(),
      (e) => e instanceof ShortUploadError && !e.uncertain && !e.message.includes('DO_NOT_LOG'),
    )
    assert.equal(calls.length, opts.channelId ? 1 : 2)
  }
})
test('loss of account, network or disk confirmation never causes a second transfer or leaked errors', async (t) => {
  for (const options of [
    { stale: 'token' },
    { stale: 1 },
    { stale: 2 },
    { stale: 3 },
    { stale: 4 },
    { fail: 1 },
    { fail: 2 },
    { fail: 3 },
    { fail: 4 },
    { deny: 2 },
    { deny: 3 },
    { deny: 4 },
    { id: 'invalid' },
    { disk: true },
  ]) {
    const { run, calls, ids } = fixture(t, options)
    await assert.rejects(
      run(),
      (e) => e instanceof ShortUploadError && e.uncertain === calls.length >= 3 && !e.message.includes('DO_NOT_LOG'),
    )
    assert(calls.filter((c) => c.method === 'PUT').length <= 1)
    if (options.stale === 3 || options.disk) assert.deepEqual(ids, [[videoId, 3]])
  }
})
test('missing schedule, failed processing or a mismatched readback always preserves the ID for review', async (t) => {
  for (const opts of [
    { saved: { snippet: { channelId: 'other' } } },
    { saved: { id: 'another' } },
    ...[
      { privacyStatus: 'public' },
      { publishAt: null },
      { publishAt: '2099-12-01T18:00:00Z' },
      { uploadStatus: 'rejected' },
      { uploadStatus: 'failed' },
      { selfDeclaredMadeForKids: true },
      { madeForKids: true },
    ].map((s) => ({ status: s })),
  ]) {
    const { run, ids } = fixture(t, opts)
    await assert.rejects(run(), { uncertain: true })
    assert.deepEqual(ids, [[videoId, 3]])
  }
})
