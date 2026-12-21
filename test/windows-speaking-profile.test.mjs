import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

// Use the production preload, local analyzer and storage with a fake native
// picker. Never open a studio, the user's profile, a service or a transcript.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { configureWindowsSpeakingProfile, windowsSpeakingProfile, windowsSpeakingGuide } from './src/main/windowsSpeakingProfile'
      export { bridge } from './src/preload'
    `,
  },
  platform: 'node',
  format: 'cjs',
  write: false,
  bundle: true,
  external: ['electron'],
})
const load = new Function('module', 'require', outputFiles[0].text)
const require = createRequire(import.meta.url)
const speech = `Okay, I think we can get this working in one take. What do you think about that?
  I like the way you can see exactly what I'm doing with this camera.
  Now we can test the sound by listening to the clock in the corner.
  What do you think will happen if I move it a few feet away?
  So let's see what changes when I walk across the room towards the window.
  Only Aunt Privatecanary knows what happens next.`

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'evani-speaking-test-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const options = { pick: () => undefined }
  const folder = join(root, 'Evani Live')
  const file = join(folder, 'speaking-profile.json')
  const write = (name, data) => {
    const path = join(root, name)
    fs.writeFileSync(path, data)
    return path
  }
  const module = {}
  let handler
  const electron = {
    contextBridge: { exposeInMainWorld() {} },
    ipcRenderer: {
      invoke(channel, request) {
        assert.equal(channel, 'studio:speakingProfile')
        return handler(request)
      },
    },
  }
  load(module, (name) => (name === 'electron' ? electron : require(name)))
  const { configureWindowsSpeakingProfile, windowsSpeakingProfile, windowsSpeakingGuide, bridge } = module.exports
  const restart = () => {
    handler = configureWindowsSpeakingProfile(root, async () => options.pick())
  }
  restart()
  return {
    root,
    folder,
    file,
    options,
    write,
    restart,
    request: bridge.speakingProfile,
    current: windowsSpeakingProfile,
    guide: windowsSpeakingGuide,
  }
}

test('Windows analyzes selected text and captions privately, then saves only the approved guide and metrics', async (t) => {
  const x = fixture(t)
  const notes = 'Use short sentences and ask an occasional question.'
  const sources = [
    x.write('private-show.TXT', speech),
    x.write('private-show.srt', '1\n00:00:00,000 --> 00:01:00,000\n' + speech + ' This is the second show.'),
    x.write('private-show.vtt', 'WEBVTT\n\n00:00:00.000 --> 00:01:00.000\n' + speech + ' This is the third show.'),
  ]
  x.options.pick = () => sources
  assert.deepEqual(await x.request({ action: 'status' }), {})
  const preview = await x.request({ action: 'build', notes })
  assert.equal(preview.profile.notes, notes)
  assert.equal(preview.profile.style.streams, 3)
  assert.doesNotMatch(JSON.stringify(preview), /privatecanary|private-show|evani-speaking-test/i)
  assert.equal(x.current(), undefined)
  assert.equal(fs.existsSync(x.file), false)
  assert.deepEqual(await x.request({ action: 'save', ...preview.profile, transcript: speech }), preview)
  assert.deepEqual(fs.readdirSync(x.folder), ['speaking-profile.json'])
  assert.deepEqual(JSON.parse(fs.readFileSync(x.file)), preview.profile)
  x.restart()
  assert.deepEqual(x.current(), preview.profile)
  assert.deepEqual(await x.request({ action: 'status' }), preview)
  const edited = await x.request({ action: 'save', notes: 'Speak plainly.' })
  assert.deepEqual(edited.profile.style, preview.profile.style)
  assert.equal(x.current().notes, 'Speak plainly.')
  assert.deepEqual(await x.request({ action: 'remove' }), {})
  assert.equal(x.current(), undefined)
  assert.ok(sources.every((file) => fs.existsSync(file)))
})

test('a manually approved local guide works immediately, including after edits, and malformed content fails closed', async (t) => {
  const x = fixture(t)
  fs.mkdirSync(x.folder)
  const profile = { notes: 'Start with a direct question.' }
  fs.writeFileSync(x.file, '\uFEFF' + JSON.stringify(profile))
  assert.deepEqual(x.current(), profile)
  fs.writeFileSync(x.file, JSON.stringify({ notes: 'New note', unrelated: speech }))
  assert.deepEqual(x.current(), { notes: 'New note' })
  for (const data of ['bad JSON', '{"notes":""}', JSON.stringify({ notes: 'x'.repeat(1601) }), ' '.repeat(17000)]) {
    fs.writeFileSync(x.file, data)
    assert.equal(x.current(), undefined)
    assert.ok((await x.request({ action: 'status' })).error)
  }
  assert.deepEqual(await x.request({ action: 'save', ...profile }), { profile })
  for (const input of [
    { notes: '\u0000' },
    { notes: 'sk-' + 'fake'.repeat(8) },
    { notes: 'x'.repeat(1601) },
    { style: { leadIns: [speech] } },
  ]) {
    assert.ok((await x.request({ action: 'save', ...input })).error)
    assert.deepEqual(x.current(), profile)
  }
})

test('cancellation, unexpected renderer paths and overlapping dialogs leave the existing profile unchanged', async (t) => {
  const x = fixture(t)
  const profile = { notes: 'Stay curious.' }
  await x.request({ action: 'save', ...profile })
  const fromRenderer = x.write('renderer.txt', speech)
  assert.deepEqual(await x.request({ action: 'build', paths: [fromRenderer] }), { cancelled: true })
  let cancel
  x.options.pick = () =>
    new Promise((resolve) => {
      cancel = resolve
    })
  const pending = x.request({ action: 'build' })
  for (const action of ['build', 'save', 'remove']) assert.ok((await x.request({ action })).error)
  cancel([])
  assert.deepEqual(await pending, { cancelled: true })
  assert.deepEqual(x.current(), profile)
  x.options.pick = () => {
    throw Error(fromRenderer)
  }
  const failure = await x.request({ action: 'build' })
  assert.ok(failure.error)
  assert.ok(!JSON.stringify(failure).includes(fromRenderer))
})

test('rejects unsupported, invalid, oversized, excessive, insufficient and linked inputs', async (t) => {
  const x = fixture(t)
  const clip = x.write('clip.txt', speech)
  const limited = Array.from({ length: 5 }, (_, i) => {
    const name = x.write('large' + i + '.txt', '')
    fs.truncateSync(name, 2 * 1024 * 1024)
    return name
  })
  const huge = x.write('huge.srt', '')
  fs.truncateSync(huge, 2 * 1024 * 1024 + 1)
  for (const paths of [
    [x.write('wrong.json', speech)],
    [x.write('invalid.txt', Buffer.from([0xff, 0xff]))],
    [x.write('tiny.txt', 'Just three words.')],
    [huge],
    limited,
    Array(17).fill(clip),
  ]) {
    x.options.pick = () => paths
    const result = await x.request({ action: 'build' })
    assert.ok(result.error)
    if (paths === limited) assert.match(result.error, /8 MB in total/)
    assert.equal(result.profile, undefined)
    assert.equal(x.current(), undefined)
  }
  fs.mkdirSync(x.folder)
  fs.linkSync(clip, x.file)
  x.options.pick = () => [clip]
  for (const action of ['status', 'save', 'build', 'remove'])
    assert.ok((await x.request({ action, notes: 'New guide' })).error)
  assert.equal(fs.readFileSync(clip, 'utf8'), speech)
  assert.equal(fs.readFileSync(x.file, 'utf8'), speech)
})

test('reviewed guide edits retain analyzed style and fail closed on changed files, picker use or different host', async (t) => {
  const x = fixture(t)
  x.options.pick = () => [x.write('my-show.txt', speech)]
  const { profile } = await x.request({ action: 'build', notes: 'Original guide' })
  await x.request({ action: 'save', ...profile })
  const edit = x.guide()
  assert.equal(edit.configured, true)
  assert.equal(edit.available, true)
  assert.equal(await edit.save('My approved guide'), true)
  assert.deepEqual(x.current(), { notes: 'My approved guide', style: profile.style })
  assert.equal(edit.current(), false)
  assert.equal(await edit.save('Unexpected second change'), false)
  const pending = x.guide()
  let cancel
  x.options.pick = () =>
    new Promise((resolve) => {
      cancel = resolve
    })
  const busy = x.request({ action: 'build' })
  assert.equal(x.guide().available, false)
  assert.equal(await pending.save('Ignore picker'), false)
  cancel([])
  await busy
  x.restart()
  assert.equal(pending.current(), false)
  const external = x.guide()
  fs.writeFileSync(x.file, 'malformed')
  assert.equal(external.current(), false)
  assert.equal(x.guide(), undefined)
  assert.equal(await external.save('Ignore malformed profile'), false)
  assert.equal(fs.readFileSync(x.file, 'utf8'), 'malformed')
})
