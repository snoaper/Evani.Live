import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'evani-captions-'))
const outfile = join(dir, 'replay.cjs')
await build({ entryPoints: ['preview/youtubeCaptions.ts'], bundle: true, platform: 'node', outfile })
const { fetchReplay } = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

const channel = 'UC_rehearsal'
const video = 'testVideo01'
const title = 'Private test replay'
const event = (owner = channel, life = 'complete', id = video) =>
  Response.json({
    items: [{ id, snippet: { channelId: owner, title }, status: { lifeCycleStatus: life, privacyStatus: 'private' } }],
  })
const track = (id, change = {}) => ({
  id,
  snippet: { language: 'en', trackKind: 'ASR', status: 'serving', videoId: video, ...change },
})
const list = (...items) => Response.json({ items })
const apiError = (status, reason) =>
  Response.json({ error: { message: 'do-not-display', errors: [{ reason }] } }, { status })
const sample = 'WEBVTT\n\n00:01.100 --> 00:02.500\nHi!'
const api = 'https://youtube.googleapis.com/youtube/v3/captions'

// Use the real getBroadcast helper but only a fake signed-in session. An
// unexpected request cannot reach the network or silently pass a test.
function fixture(...responses) {
  const calls = []
  const client = {
    token: async () => 'synthetic',
    async fetch(input, init) {
      calls.push({ url: new URL(input), init })
      const next = responses.shift()
      if (!next) throw Error('Unexpected request')
      return typeof next === 'function' ? next(init) : next
    },
  }
  return { calls, client, read: () => fetchReplay(client, channel, video) }
}

test('reads only a completed replay on the selected channel, using official authenticated GETs', async () => {
  const h = fixture(
    event(),
    list(
      track('other', { language: 'da' }),
      track('manual', { trackKind: 'standard' }),
      track('draft', { isDraft: true }),
      track('forced', { trackKind: 'forced' }),
      track('bad', { status: 'failed' }),
      track('commentary', { audioTrackType: 'commentary' }),
      track('otherVideo', { videoId: 'another' }),
      track('good_ID-1=', { language: 'en-US', audioTrackType: 'primary' }),
    ),
    new Response(sample),
  )
  assert.deepEqual(await h.read(), { status: 'ready', title, cues: [{ start: 1.1, end: 2.5, text: 'Hi!' }] })
  assert.equal(h.calls.length, 3)
  const [broadcast, metadata, download] = h.calls.map((c) => c.url)
  assert.equal(broadcast.origin + broadcast.pathname, 'https://www.googleapis.com/youtube/v3/liveBroadcasts')
  assert.equal(broadcast.searchParams.get('id'), video)
  assert.equal(metadata.origin + metadata.pathname, api)
  assert.equal(metadata.searchParams.get('videoId'), video)
  assert.ok(metadata.searchParams.get('part').split(',').includes('snippet'))
  assert.equal(download.href, api + '/good_ID-1%3D?tfmt=vtt')
  for (const { url, init } of h.calls) {
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer synthetic')
    assert.doesNotMatch(url.href, /synthetic|token|key=/i)
  }
})

test('never downloads captions for another channel or video, a running stream or an API-key client', async () => {
  for (const [response, status] of [
    [event('different'), 'unavailable'],
    [event(''), 'unavailable'],
    [event(channel, 'complete', 'another'), 'unavailable'],
    [event(channel, 'live'), 'retry'],
    [event(channel, 'revoked'), 'unavailable'],
    [Response.json({ items: [] }), 'unavailable'],
  ]) {
    const h = fixture(response)
    assert.deepEqual(await h.read(), { status })
    assert.equal(h.calls.length, 1)
  }
  const h = fixture()
  assert.deepEqual(await fetchReplay(h.client, undefined, video), { status: 'unavailable' })
  assert.deepEqual(await fetchReplay(h.client, channel, '../other'), { status: 'unavailable' })
  assert.deepEqual(await fetchReplay({ ...h.client, apiKey: () => 'fake' }, channel, video), { status: 'permission' })
  assert.equal(h.calls.length, 0)
})

test('VTT parsing removes rolling captions, timestamp tags and duplicate scroll cues, preserving later speech', async () => {
  const text = `WEBVTT
Kind: captions
Language: en

NOTE metadata and bogus timing
00:00:00.001 --> 00:00:02.000
not a cue

intro
00:00:00.125 --> 00:00:01.990 align:start position:0%
Hello<00:00:00.410><c> world!</c>

00:00:01.990 --> 00:00:02.000 align:start position:0%
Hello world!

00:00:02.000 --> 00:00:03.750
Hello world!
<v Player>Look &amp; listen. &#x1F3AE;</v>

00:00:03.750 --> 00:00:04.000
Look &amp; listen. &#x1F3AE;

00:00:04.000 --> 00:00:07.500
Look &amp; listen. &#x1F3AE;
It&#39;s&nbsp;working!

00:00:08.500 --> 00:00:08.000
backwards

05:01:02.345 --> 05:01:04.050
Hello world!`
  const h = fixture(event(), list(track('valid')), new Response('\ufeff' + text.replaceAll('\n', '\r\n')))
  assert.deepEqual((await h.read()).cues, [
    { start: 0.125, end: 2, text: 'Hello world!' },
    { start: 2, end: 4, text: 'Look & listen. 🎮' },
    { start: 4, end: 7.5, text: "It's working!" },
    { start: 18062.345, end: 18064.05, text: 'Hello world!' },
  ])
})

test('chooses English manual then a different language and handles SRT without collapsing intentional repetition', async () => {
  const srt = '1\n00:00:00,800 --> 00:00:02,002\n<i>Go!</i>\n\n2\n00:00:02,002 --> 00:00:03,000\nGo!'
  const h = fixture(
    event(),
    list(track('da', { language: 'da' }), track('en', { trackKind: 'standard' })),
    apiError(400, 'couldNotConvert'),
    new Response(srt),
  )
  assert.deepEqual((await h.read()).cues, [
    { start: 0.8, end: 2.002, text: 'Go!' },
    { start: 2.002, end: 3, text: 'Go!' },
  ])
  assert.equal(h.calls[2].url.href, api + '/en?tfmt=vtt')
  assert.equal(h.calls[3].url.href, api + '/en?tfmt=srt')
  const other = fixture(event(), list(track('da', { language: 'da' })), new Response(sample.replace('Hi!', 'Hej!')))
  assert.equal((await other.read()).cues[0].text, 'Hej!')
  assert.equal(other.calls[2].url.href, api + '/da?tfmt=vtt')
})

test('does not spend a download on pending, failed, draft, mismatched or unsafe tracks', async () => {
  for (const [metadata, status] of [
    [list(), 'processing'],
    [list(track('new', { status: 'syncing' })), 'processing'],
    [list(track('failed', { status: 'failed' })), 'unavailable'],
    [list(track('private', { isDraft: true })), 'unavailable'],
    [list(track('bad', { videoId: 'no' }), track('../outside'), track('x?key=outside')), 'unavailable'],
    [new Response('<html>unexpected</html>'), 'retry'],
  ]) {
    const h = fixture(event(), metadata)
    assert.deepEqual(await h.read(), { status })
    assert.equal(h.calls.length, 2)
  }
})

test('quota, transient API failures and missing approval are distinct, without exposing error text or extra downloads', async () => {
  for (const [code, reason, status] of [
    [403, 'quotaExceeded', 'quota'],
    [403, 'dailyLimitExceeded', 'quota'],
    [403, 'rateLimitExceeded', 'retry'],
    [429, 'tooManyRequests', 'retry'],
    [500, 'backendError', 'retry'],
    [403, 'forbidden', 'permission'],
    [401, 'authError', 'permission'],
    [404, 'videoNotFound', 'unavailable'],
    [404, 'captionNotFound', 'retry'],
  ]) {
    for (const prefix of [[], [event()], [event(), list(track('ready'))]]) {
      const h = fixture(...prefix, apiError(code, reason))
      assert.deepEqual(await h.read(), { status })
      assert.equal(h.calls.length, prefix.length + 1)
    }
  }
  const h = fixture(event(), () => {
    throw Error('do-not-display')
  })
  assert.deepEqual(await h.read(), { status: 'retry' })
})

test('oversize and chunked downloads stop without parsing partial captions', async () => {
  for (const announced of [true, false]) {
    let cancelled = false
    const bytes = new Uint8Array(1024 * 1024)
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(bytes)
      },
      cancel() {
        cancelled = true
      },
    })
    const response = new Response(
      stream,
      announced ? { headers: { 'content-length': String(64 * 1024 * 1024) } } : undefined,
    )
    const h = fixture(event(), list(track('ready')), response)
    assert.deepEqual(await h.read(), { status: 'unavailable' })
    assert.equal(cancelled, true)
    assert.equal(h.calls.length, 3)
  }
})

test('an unresponsive download is aborted at the replay deadline, without retrying inside a job', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const h = fixture(
    event(),
    list(track('ready')),
    ({ signal }) =>
      new Promise((resolve, reject) => {
        started.resolve(signal)
        signal.addEventListener('abort', () => reject(Error('interrupted')), { once: true })
      }),
  )
  const result = h.read()
  const signal = await started.promise
  t.mock.timers.tick(45001)
  assert.equal(signal.aborted, true)
  assert.deepEqual(await result, { status: 'retry' })
  assert.equal(h.calls.length, 3)
})
