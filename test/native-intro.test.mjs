import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'esbuild'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-win-intro-'))
const outfile = path.join(dir, 'native-intro.cjs')
const ffmpeg = process.env.EVANI_TEST_FFMPEG
process.env.VIBEDECK_HEADLESS = '1'
process.env.EVANI_LIVE_TEST_DIR = dir
test.after(async () => {
  await wait(100)
  fs.rmSync(dir, { force: true, recursive: true })
})

// The native module sees an isolated project folder and an inert Electron
// shell. The clock driver below never starts an encoder or requests a device.
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export * from './src/shared/liveOpening'",
      "export { cleanLiveSettings } from './src/shared/liveStream'",
      "export { cleanSaved, defaultsOf, withDefaults } from './src/main/liveStudioCore'",
      "export { introParts, introMediaInfo } from './src/main/liveStreamCore'",
      "export { selectIntro, fixture } from './src/main/liveStream'",
      "export { selectProject } from './src/main/store'",
    ].join('\n'),
  },
  outfile,
  platform: 'node',
  format: 'cjs',
  bundle: true,
  plugins: [
    {
      name: 'native-intro-fixture',
      setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents:
            "module.exports={app:{getPath:()=>process.env.EVANI_LIVE_TEST_DIR,getVersion:()=>'test',getAppPath:()=>process.env.EVANI_LIVE_TEST_DIR}}",
        }))
        b.onResolve({ filter: /\?raw$/ }, (a) => ({
          path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
          namespace: 'raw',
        }))
        b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path), loader: 'text' }))
        b.onLoad({ filter: /[\\/]main[\\/]liveStream\.ts$/ }, (a) => ({
          loader: 'ts',
          contents:
            fs.readFileSync(a.path, 'utf8') +
            [
              '',
              'export const fixture = {',
              '  introOp, introView, introBegin, introProgress, introFor, introRuns, introPlaying,',
              '  ask, answer, studioOf, sameIntro,',
              '  reload() { introSaved = null; return introView() },',
              '  probe(file) { ffmpegPath = process.env.EVANI_TEST_FFMPEG; selectIntro(file); return prepareIntro() },',
              '}',
            ].join('\n'),
        }))
      },
    },
  ],
})
const studio = createRequire(import.meta.url)(outfile)
const fixture = studio.fixture

test('enable, opt out and re-enable keep the chosen scene and never select the intro recursively', () => {
  const settings = { startScene: 'screen-only' }
  const enabled = studio.introSetting(settings, true)
  assert.deepEqual(enabled, { startScene: 'intro', introThen: 'screen-only' })
  const off = studio.cleanLiveSettings(studio.introSetting(enabled, false), studio.cleanLiveSettings(enabled))
  assert.deepEqual(studio.openingOf(off), { intro: false, scene: 'screen-only' })
  assert.deepEqual(studio.introSetting(off, true), enabled)
  assert.deepEqual(studio.openingOf(enabled, 'camera-only'), { intro: false, scene: 'camera-only' })
  assert.deepEqual(studio.openingOf(settings, null, true), { intro: true, scene: 'screen-only' })
  assert.deepEqual(studio.openingOf({ startScene: 'intro', introThen: 'intro' }), { intro: true, scene: null })
  assert.deepEqual(studio.openingOf(studio.introSetting({}, true)), { intro: true, scene: null })
})

test('relaunch keeps a later intro, destination and opt-out, explicit defaults restore still works', () => {
  const before = studio.cleanSaved({})
  const cleanIntro = { file: null, volume: 1 }
  const defaults = studio.defaultsOf(before, cleanIntro, 1)
  const after = studio.cleanSaved({
    ...before,
    scenes: [...before.scenes, { ...before.scenes[0], id: 'later', name: 'Later' }],
    settings: { ...before.settings, startScene: 'intro', introThen: 'later' },
  })
  const launched = studio.withDefaults(after, defaults, { keepTicks: true })
  assert.deepEqual(studio.openingOf(launched.settings), { intro: true, scene: 'later' })
  assert.equal(
    launched.scenes.some((s) => s.id === 'later'),
    true,
  )
  assert.equal(studio.withDefaults(after, defaults).settings.startScene, defaults.settings.startScene)
  const saved = studio.defaultsOf(after, cleanIntro, 2)
  assert.equal(studio.withDefaults(before, saved, { keepTicks: true }).settings.startScene, undefined)
})

test('select and remove persist without arming, broadcasting or deleting the original', async () => {
  const file = path.join(dir, 'original.mp4')
  fs.writeFileSync(file, 'fixture')
  assert.equal(studio.selectIntro(file).ok, true)
  const view = fixture.reload()
  assert.equal(view.name, 'original.mp4')
  assert.equal(view.armed || view.playing || view.live, false)
  assert.equal((await fixture.introOp({ kind: 'clear' })).ok, true)
  assert.equal(fixture.reload().file, null)
  assert.equal(fs.readFileSync(file, 'utf8'), 'fixture')
})

test('preflight recognizes silent clips and rejects invalid durations and audio-only tracks', () => {
  const video = 'Duration: 01:02:03.45\n Stream #0:0: Video: hevc'
  assert.deepEqual(studio.introMediaInfo(video), { duration: 3723.45, audio: false })
  assert.equal(studio.introMediaInfo(video + '\n Stream #0:1: Audio: aac').audio, true)
  assert.equal(studio.introMediaInfo('Duration: 00:01:00.00\nStream #0:0: Audio: aac'), null)
  assert.equal(studio.introMediaInfo('Duration: N/A\nStream #0:0: Video: h264'), null)
})

test('preparing an intro leaves the normal manual confirmation gate in place', async () => {
  const project = studio.selectProject(dir)
  let starts = 0
  const review = (id) =>
    fixture.ask(
      fixture.studioOf(project.id),
      {
        id,
        kind: 'goLive',
        question: 'Simulated intro',
      },
      async () => {
        starts++
      },
    )
  review('cancel')
  assert.equal(starts, 0)
  await fixture.answer(project.id, 'cancel', false)
  assert.equal(starts, 0)
  review('approve')
  await fixture.answer(project.id, 'cancel', true)
  assert.equal(starts, 0)
  await fixture.answer(project.id, 'approve', true)
  await fixture.answer(project.id, 'approve', true)
  assert.equal(starts, 1)
})

test('only encoded time advances the intro and reconnect resumes even a short clip', () => {
  const session = { projectId: 'clock', ended: false, stream: null }
  fixture.introBegin(session, false, { file: 'clip.mp4', duration: 1.25, audio: false })
  const run = fixture.introRuns.get(session)
  assert.equal(run.startedAt, null)
  fixture.introProgress(session, run, 0.4)
  assert.equal(fixture.introFor(run).from, 0.4)
  fixture.introProgress(session, run, 0.1)
  assert.equal(fixture.introFor(run).from, 0.4)
  fixture.introProgress(session, run, 1.24)
  assert.equal(fixture.introPlaying(session), true)
  fixture.introProgress(session, run, 1.25)
  assert.equal(fixture.introPlaying(session), false)
  assert.equal(fixture.introFor(run), null)
})

test('synthetic FFmpeg video covers the destination until EOF with and without sound', { skip: !ffmpeg }, async () => {
  const run = (args) => execFileSync(ffmpeg, ['-loglevel', 'error', '-nostdin', ...args], { timeout: 10000 })
  const broken = path.join(dir, 'broken.mp4')
  fs.writeFileSync(broken, 'not a video')
  assert.equal(await fixture.probe(broken), null)
  for (const audio of [false, true]) {
    const file = path.join(dir, audio ? 'sound.mkv' : 'silent.mkv')
    const sound = audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-c:a', 'pcm_s16le'] : []
    run(['-f', 'lavfi', '-i', 'color=white:size=64x36:r=10:d=0.6', ...sound, '-c:v', 'ffv1', file])
    const opening = await fixture.probe(file)
    assert.equal(opening.audio, audio)
    assert.equal(opening.duration, 0.6)
    assert.equal(fixture.sameIntro(opening), true)
    const parts = studio.introParts({ ...opening, volume: 1 }, 1, { width: 64, height: 36 }, 10, 0)
    const filters = [parts.video('[0:v]format=nv12[vout]'), parts.audio].filter(Boolean).join(';')
    const frames = run([
      '-f',
      'lavfi',
      '-i',
      'color=black:size=64x36:r=10:d=1.2',
      ...parts.input,
      '-filter_complex',
      filters,
      '-map',
      '[vout]',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
      ...(audio ? ['-map', '[a0]', '-f', 'null', '-'] : []),
    ])
    const luminance = Array.from({ length: 12 }, (_, frame) => frames[frame * 64 * 36])
    assert.equal(frames.length, 12 * 64 * 36)
    assert.ok(
      luminance.slice(0, 6).every((v) => v > 200),
      'intro covers the scene for all six frames',
    )
    assert.ok(
      luminance.slice(6).every((v) => v < 40),
      'the very next frame is the designated scene',
    )
    fs.appendFileSync(file, 'changed after review')
    assert.equal(fixture.sameIntro(opening), false)
    fs.unlinkSync(file)
    assert.equal(fixture.sameIntro(opening), false)
  }
})

test('Windows intro templates restore only the original file and volume, with no playback or file deletion', async () => {
  const original = path.join(dir, 'friday.mp4')
  const replacement = path.join(dir, 'sunday.mp4')
  fs.writeFileSync(original, 'original')
  fs.writeFileSync(replacement, 'other')
  const edit = (action, current = fixture.introView()) =>
    fixture.introOp({ ...action, expectedUrl: current.url, expectedVolume: current.volume })
  assert.ok(studio.selectIntro(original).ok)
  const first = await fixture.introOp({ kind: 'volume', volume: 0.6 })
  const action = { kind: 'saveTemplate', label: '  Weekly   review ', file: replacement }
  const saved = await edit(action)
  assert.ok(saved.ok)
  const templateId = saved.templates[0].id
  assert.deepEqual(saved.templates, [{ id: templateId, label: 'Weekly review', current: true }])
  assert.equal((await edit({ ...action, label: 'WEEKLY REVIEW' })).ok, false)
  assert.equal((await edit({ ...action, label: 'a'.repeat(61) })).ok, false)
  assert.equal((await edit({ kind: 'useTemplate', templateId: replacement })).ok, false)
  studio.selectIntro(replacement)
  await fixture.introOp({ kind: 'volume', volume: 1.4 })
  assert.equal(fixture.reload().templates[0].current, false)
  const use = { kind: 'useTemplate', templateId }
  assert.equal((await edit(use, first)).ok, false)
  assert.equal(fixture.introView().file, replacement)
  assert.ok((await fixture.introOp({ kind: 'play' })).armed)
  assert.equal((await edit(use)).ok, false)
  assert.equal((await edit({ kind: 'removeTemplate', templateId })).ok, false)
  await fixture.introOp({ kind: 'stop' })
  assert.equal((await edit(use)).ok, true)
  const restored = fixture.reload()
  assert.equal(restored.file, original)
  assert.equal(restored.volume, 0.6)
  assert.equal(restored.live || restored.playing || restored.armed, false)
  await fixture.introOp({ kind: 'clear' })
  assert.ok((await edit(use)).ok)
  assert.ok((await edit({ kind: 'removeTemplate', templateId })).ok)
  assert.deepEqual(fixture.reload().templates, [])
  assert.equal(fixture.introView().file, original)
  assert.equal(fs.readFileSync(original, 'utf8'), 'original')
  assert.equal(fs.readFileSync(replacement, 'utf8'), 'other')
  const again = (await edit(action)).templates[0]
  studio.selectIntro(replacement)
  fs.unlinkSync(original)
  assert.equal((await edit({ kind: 'useTemplate', templateId: again.id })).ok, false)
  assert.equal(fixture.reload().file, replacement)
  await edit({ kind: 'removeTemplate', templateId: again.id })
  await fixture.introOp({ kind: 'clear' })
})
