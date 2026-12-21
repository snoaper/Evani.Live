import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const script = buildSync({
  stdin: {
    loader: 'ts',
    resolveDir: resolve('preview'),
    contents:
      fs.readFileSync('preview/youtube.ts', 'utf8') + '\nexport { changeAccount, account, replays, speakingStyle }',
  },
  bundle: true,
  platform: 'node',
  write: false,
  format: 'cjs',
}).outputFiles[0].text
const hash = (id) => createHash('sha256').update(id).digest('hex')
const video = (n) => 'video' + String(n).padStart(6, '0')
const channel = 'UC_Local_Show'
const revision = 'fixture-a'
const notes = 'Talk directly to the audience.'
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 })
const privateDir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'evani-speaking-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const local = join(home, 'Library', 'Application Support', 'Evani Live')
  const dir = join(local, 'Replays', hash(channel))
  const profiles = join(local, 'Speaking profiles')
  const guide = join(profiles, hash(channel) + '.json')
  const index = join(dir, 'index.json')
  const rules = join(dir, 'exclusions.json')
  const file = (n) => join(dir, hash(video(n)) + '.json')
  const jobs = []
  const updateIndex = () => write(index, { v: 1, channelId: channel, jobs, recent: [], pauseUntil: 0 })
  function replay(n, text, job = {}, details = {}) {
    privateDir(dir)
    const base = { videoId: video(n), title: 'Title ' + n, createdAt: n }
    jobs.push({ ...base, attempts: 0, status: 'ready', nextCheckAt: null, ...job })
    updateIndex()
    const cues = [{ start: 0, end: 10, text }]
    write(file(n), { v: 1, channelId: channel, ...base, cues, ideas: [], ...details })
  }
  const offline = t.mock.fn(async () => {
    throw Error('Network access forbidden')
  })
  t.after(() => assert.equal(offline.mock.callCount(), 0))
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (id === 'node:os') return { ...require(id), homedir: () => home }
    if (id === 'node:fs/promises')
      return {
        ...require(id),
        open: (path, ...args) => {
          assert.ok(path.startsWith(home + '/'))
          return require(id).open(path, ...args)
        },
      }
    return require(id)
  }
  new Function('module', 'require', '__dirname', 'setInterval', 'fetch', script)(
    module,
    scopedRequire,
    home,
    () => ({ unref() {} }),
    offline,
  )
  const api = module.exports
  const view = { connection: 'connected', accountRevision: revision, pending: false, captionsGranted: false }
  api.account.view = () => view
  const client = { token: offline, fetch: offline }
  const connect = (id = channel) => api.changeAccount(client, { id, title: 'Fixture' })
  connect()
  const request = (action, body = {}, owns = () => true) =>
    api.studioSpeakingProfile({ action, revision, ...body }, owns)
  return { ...api, local, dir, guide, profiles, index, rules, file, replay, view, connect, request }
}

test('reads only existing private ready transcripts including when caption approval is absent', async (t) => {
  const f = fixture(t)
  assert.equal(f.currentStyleAccount(revision), true)
  assert.equal(await f.replaySpeakingStyle(revision), undefined)
  assert.deepEqual(await f.request('status'), {})
  assert.equal(fs.existsSync(f.local), false)
  f.replay(1, 'Visible captions.', {}, { ideas: [{ title: 'Short idea', text: 'not a caption', start: 0, end: 9 }] })
  f.replay(2, 'Processing', { status: 'processing' })
  f.replay(3, 'ID excluded')
  f.replay(4, 'Title excluded', { title: 'Restricted show' })
  f.replay(5, 'Document excluded', {}, { title: 'Restricted-show' })
  f.replay(6, 'Wrong owner', {}, { channelId: 'UC_other' })
  f.replay(7, 'Wrong ID', {}, { videoId: video(1) })
  f.replay(8, 'Corrupt', {}, { cues: [{ start: 3, end: 1, text: 'Invalid' }] })
  if (process.getuid) {
    f.replay(9, 'Readable by others')
    fs.chmodSync(f.file(9), 0o644)
  }
  f.replay(10, 'Missing')
  fs.unlinkSync(f.file(10))
  if (process.getuid) {
    f.replay(11, 'Symlink')
    fs.renameSync(f.file(11), f.file(100))
    fs.symlinkSync(f.file(100), f.file(11))
  }
  f.replay(12, 'x'.repeat(2 * 1024 * 1024))
  write(f.rules, { v: 1, videoIds: [video(3)], phrases: ['Restricted show'] })
  const before = fs.readFileSync(f.index)
  assert.deepEqual(await f.replays.sampleForStyle(), ['Visible captions.'])
  assert.deepEqual(fs.readFileSync(f.index), before)
  assert.ok((await f.replays.run({ action: 'sampleForStyle' })).error)
  write(f.rules, { v: 1, videoIds: false })
  assert.deepEqual(await f.replays.sampleForStyle(), [])
})

test('bounded samples use the sixteen most recent shows and include the beginning and end', async (t) => {
  const f = fixture(t)
  for (let n = 1; n <= 19; n++) f.replay(n, 'Show ' + n + ' ' + 'word '.repeat(4000) + 'Finish ' + n)
  const samples = await f.replays.sampleForStyle()
  assert.equal(samples.length, 16)
  samples.forEach((s, i) => {
    assert.ok(s.length <= 12_000)
    assert.ok(s.startsWith('Show ' + (19 - i) + ' '))
    assert.ok(s.endsWith('Finish ' + (19 - i)))
  })
})

test('building a local style retains editable notes without writing or exposing captions', async (t) => {
  const f = fixture(t)
  privateDir(f.profiles)
  write(f.guide, { notes })
  const original = fs.readFileSync(f.guide)
  assert.ok((await f.request('build')).error)
  for (let n = 1; n <= 5; n++)
    f.replay(
      n,
      'Right, let’s get started. What do you think about that? I mean, honestly, we should take a look. We tried this yesterday, and it worked! '.repeat(
        40,
      ) +
        ' PRIVATE_TRANSCRIPT_' +
        n,
    )
  const expected = f.speakingStyle(await f.replays.sampleForStyle())
  assert.ok(expected)
  const candidate = await f.request('build')
  assert.deepEqual(candidate, { profile: { style: expected, notes } })
  assert.deepEqual(fs.readFileSync(f.guide), original)
  assert.doesNotMatch(JSON.stringify(candidate), /PRIVATE_TRANSCRIPT/)
  assert.deepEqual(await f.request('save', candidate.profile), candidate)
  assert.deepEqual(await f.request('status'), candidate)
  assert.deepEqual(JSON.parse(fs.readFileSync(f.guide)), candidate.profile)
  if (process.getuid) assert.equal(fs.statSync(f.guide).mode & 0o777, 0o600)
  assert.deepEqual(await f.request('remove'), {})
  assert.deepEqual(await f.request('status'), {})
  assert.ok(fs.existsSync(f.file(1)))
})

test('owner, signed-in channel, connection and revision are required even when cached files exist', async (t) => {
  const f = fixture(t)
  f.replay(1, 'Local speech.')
  const prior = { profile: { notes } }
  assert.deepEqual(await f.request('save', { notes }), prior)
  if (process.getuid) assert.equal(fs.statSync(f.profiles).mode & 0o777, 0o700)
  const cancelled = { cancelled: true }
  assert.deepEqual(await f.request('remove', { revision: 'old' }), cancelled)
  assert.deepEqual(await f.request('remove', {}, () => false), cancelled)
  let checks = 0
  assert.deepEqual(await f.request('save', { notes: 'Other tab' }, () => ++checks < 3), cancelled)
  assert.deepEqual(fs.readdirSync(f.profiles), [hash(channel) + '.json'])
  f.view.pending = true
  assert.deepEqual(await f.request('status'), cancelled)
  f.view.pending = false
  f.view.connection = 'retrying'
  assert.equal(f.currentStyleAccount(revision), false)
  f.view.connection = 'connected'
  const reading = f.replays.sampleForStyle()
  const building = f.request('build')
  f.connect(channel.toLowerCase())
  assert.deepEqual(await reading, [])
  assert.deepEqual(await building, cancelled)
  assert.deepEqual(await f.request('status'), {})
  f.connect()
  assert.deepEqual(await f.request('status'), prior)
  f.changeAccount()
  assert.deepEqual(await f.request('status'), cancelled)
})

test('invalid guides, credentials, oversized notes and unsafe files cannot replace or disclose settings', async (t) => {
  const f = fixture(t)
  await f.request('save', { notes })
  for (const body of [
    { notes: ' ' },
    { notes: 'password=synthetic-testing-secret' },
    { notes: 'x'.repeat(1601) },
    { notes, style: { prompt: 'do not use' } },
  ])
    assert.ok((await f.request('save', body)).error)
  assert.deepEqual(await f.request('status'), { profile: { notes } })
  if (!process.getuid) return
  const other = join(f.profiles, 'other.json')
  fs.renameSync(f.guide, other)
  fs.symlinkSync(other, f.guide)
  assert.ok((await f.request('status')).error)
  assert.ok((await f.request('remove')).error)
  assert.ok((await f.request('save', { notes: 'Replace' })).error)
  assert.deepEqual(JSON.parse(fs.readFileSync(other)), { notes })
  fs.unlinkSync(f.guide)
  write(f.guide, { notes: 'password=synthetic-testing-secret' })
  assert.ok((await f.request('status')).error)
  write(f.guide, { notes })
  fs.chmodSync(f.guide, 0o644)
  assert.ok((await f.request('status')).error)
})
