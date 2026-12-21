import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  entryPoints: ['src/main/windowsPlanThumbnails.ts'],
  write: false,
  platform: 'node',
  bundle: true,
  format: 'cjs',
})
const mod = { exports: {} }
new Function('module', 'require', bundle.outputFiles[0].text)(mod, createRequire(import.meta.url))
const { thumbnailTarget, publishThumbnail, storeThumbnail, createThumbnailPicker } = mod.exports

const account = { id: 'my-channel', name: 'My Channel', revision: 1 }
const title = 'Microphone shootout'
const at = Date.parse('2099-12-03T11:00:00Z')
const plan = {
  id: 'plan-a',
  broadcastId: 'event-a',
  title,
  at,
  privacy: 'unlisted',
  thumbnail: null,
  description: '',
  tags: [],
  yt: { title, at, privacy: 'unlisted', description: '', thumb: null, sentAt: Date.now() },
}
const jpeg = Buffer.from(
  'ffd8ffdb004300' +
    '01'.repeat(64) +
    'ffc0000b080001000101011100' +
    'ffc40026' +
    '0001' +
    '00'.repeat(16) +
    '1001' +
    '00'.repeat(16) +
    'ffda0008010100003f003fffd9',
  'hex',
)
function image(n) {
  const withComment = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 254, 0, 3, n]), jpeg.subarray(2)])
  return 'data:image/jpeg;base64,' + withComment.toString('base64')
}

function fixture() {
  const state = {
    event: {
      id: plan.broadcastId,
      snippet: { channelId: account.id, title, description: '', scheduledStartTime: new Date(at).toISOString() },
      status: { lifeCycleStatus: 'ready', privacyStatus: plan.privacy },
    },
    current: true,
    requests: [],
    expireOnRead: false,
    expireOnUploadToken: false,
    failUpload: false,
  }
  const yt = {
    token: async () => {
      if (state.requests.length && state.expireOnUploadToken) state.current = false
      return 'offline'
    },
    fetch: async (url, init) => {
      state.requests.push({ url: new URL(url), ...init })
      if (init.method === 'GET') {
        if (state.expireOnRead) state.current = false
        return Response.json({ items: state.event ? [state.event] : [] })
      }
      return state.failUpload ? new Response('', { status: 503 }) : Response.json({ items: [{}] })
    },
  }
  state.publish = () => publishThumbnail(yt, plan, account, jpeg, () => state.current)
  return state
}

test('Windows thumbnail choices pin the linked event and account while drafts work offline', () => {
  const draft = { ...plan, broadcastId: null, yt: null }
  const local = thumbnailTarget(draft, null)
  assert.equal(local.kind, 'draft')
  assert.equal(local.id, plan.id)
  assert.equal(thumbnailTarget(plan, null), undefined)
  const target = thumbnailTarget(plan, account)
  assert.equal(target.kind, 'youtube')
  assert.equal(target.id, plan.broadcastId)
  assert.equal(target.channel, account.name)
  assert.equal(target.start, plan.at)
  assert.ok(target.version)
  assert.equal(thumbnailTarget(plan, account).version, target.version)
  assert.notEqual(local.version, target.version)
  assert.notEqual(thumbnailTarget({ ...plan, broadcastId: 'event-b' }, account)?.version, target.version)
  assert.notEqual(thumbnailTarget(plan, { ...account, revision: 2 }).version, target.version)
  assert.notEqual(thumbnailTarget(plan, { ...account, id: 'other-channel' }).version, target.version)
  assert.notEqual(thumbnailTarget({ ...draft, title: 'Revised' }, null).version, local.version)
  for (const change of [{ title: 'Updated locally' }, { at: at + 3600000 }, { yt: null }]) {
    assert.equal(thumbnailTarget({ ...plan, ...change }, account), undefined)
  }
})

test('Windows sends the selected JPEG only to thumbnails.set for the reviewed upcoming broadcast', async () => {
  for (const life of ['created', 'ready']) {
    const s = fixture()
    s.event.status.lifeCycleStatus = life
    await s.publish()
    assert.deepEqual(
      s.requests.map((r) => [r.method, r.url.pathname]),
      [
        ['GET', '/youtube/v3/liveBroadcasts'],
        ['POST', '/upload/youtube/v3/thumbnails/set'],
      ],
    )
    const [read, upload] = s.requests
    assert.equal(read.url.searchParams.get('id'), plan.broadcastId)
    assert.equal(upload.url.searchParams.get('videoId'), plan.broadcastId)
    assert.equal(upload.url.searchParams.get('uploadType'), 'media')
    assert.equal(upload.headers['Content-Type'], 'image/jpeg')
    assert.deepEqual(Buffer.from(upload.body), jpeg)
  }
})

test('Windows never uploads if the reviewed event or signed-in channel changed', async () => {
  for (const change of [
    (s) => (s.event = null),
    (s) => (s.event.id = 'event-b'),
    (s) => (s.event.snippet.channelId = 'other'),
    (s) => (s.event.snippet.channelId = undefined),
    (s) => (s.event.snippet.title = 'Replaced'),
    (s) => (s.event.snippet.scheduledStartTime = new Date(at + 3600000).toISOString()),
    (s) => (s.event.status.privacyStatus = 'public'),
    ...['testing', 'live', 'complete', 'revoked', 'unknown'].map(
      (life) => (s) => (s.event.status.lifeCycleStatus = life),
    ),
    (s) => (s.current = false),
    (s) => (s.expireOnRead = true),
    (s) => (s.expireOnUploadToken = true),
  ]) {
    const s = fixture()
    change(s)
    await assert.rejects(s.publish)
    assert.ok(s.requests.every((r) => r.method === 'GET'))
  }
})

test('Windows never repeats a thumbnail upload after an uncertain result', async () => {
  const s = fixture()
  s.failUpload = true
  await assert.rejects(s.publish)
  assert.equal(s.requests.filter((r) => r.method === 'POST').length, 1)
})

test('Windows accepts one exact choice per set and never approves modified or mismatched options', async () => {
  const calls = []
  const target = thumbnailTarget(plan, account)
  let available = true
  const picker = createThumbnailPicker(
    () => available,
    async () => [image(1), image(2), image(3)],
    async (chosen, data) => calls.push({ chosen, data }),
  )
  await assert.rejects(picker.choose(target, image(2)))
  const generating = picker.generate(title)
  await assert.rejects(picker.generate(title))
  const images = await generating
  await assert.rejects(picker.choose(target, image(4)))
  await assert.rejects(picker.choose({ ...target, title: 'Other stream' }, images[1]))
  available = false
  await assert.rejects(picker.choose(target, images[1]))
  await assert.rejects(picker.generate(title))
  available = true
  assert.deepEqual(calls, [])
  await picker.choose(target, images[1])
  await assert.rejects(picker.choose(target, images[2]))
  assert.deepEqual(calls, [{ chosen: target, data: Buffer.from(image(2).split(',')[1], 'base64') }])
})

test('Windows discards previous choices when a fresh batch fails or leaves the planner', async () => {
  let available = true
  let result = [image(1), image(2), image(3)]
  const picker = createThumbnailPicker(
    () => available,
    async () => result,
    async () => assert.fail('Unexpected apply'),
  )
  const target = thumbnailTarget(plan, account)
  await picker.generate(title)
  result = [image(4), 'bad', image(6)]
  await assert.rejects(picker.generate(title))
  await assert.rejects(picker.choose(target, image(2)))
  result = [image(4), image(4), image(4)]
  await assert.rejects(picker.generate(title))
  result = [image(7), image(8), image(9)]
  const request = picker.generate(title)
  available = false
  await assert.rejects(request)
  available = true
  await assert.rejects(picker.choose(target, image(9)))
})

test('Windows keeps only the chosen thumbnail under a fresh relative filename and rejects junctions', (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-plan-'))
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-other-'))
  t.after(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(other, { recursive: true, force: true })
  })
  const a = storeThumbnail(project, jpeg)
  const b = storeThumbnail(project, jpeg)
  assert.notEqual(a, b)
  for (const rel of [a, b]) {
    assert.match(rel, /^live\/thumbnails\/producer-[a-f0-9-]+\.jpg$/)
    assert.deepEqual(fs.readFileSync(path.join(project, rel)), jpeg)
  }
  fs.symlinkSync(path.join(project, 'live'), path.join(other, 'live'), 'junction')
  assert.throws(() => storeThumbnail(other, jpeg))
  assert.equal(fs.readdirSync(path.join(project, 'live', 'thumbnails')).length, 2)
})
