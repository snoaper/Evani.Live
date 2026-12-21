import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export * from './src/main/liveStreamCore'",
      "export * from './src/main/liveVerticalCore'",
      "export * from './preview/portrait'",
    ].join('\n'),
  },
  platform: 'node',
  bundle: true,
  write: false,
  format: 'esm',
})
const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const plan = {
  video: { kind: 'test' },
  srcWidth: 320,
  srcHeight: 180,
  height: 180,
  fps: 10,
  kbps: 500,
  latency: 'normal',
  encoder: 'libopenh264',
  clock: false,
  fonts: { mono: 'font.ttf', text: 'font.ttf' },
  taglineFile: null,
  desktop: null,
  mic: null,
  output: 'wide.flv',
}
const custom = { mode: 'custom', output: 'phone.flv' }
const graphOf = (args) => args[args.indexOf('-filter_complex') + 1]

test('Studio fit and center keep the ordinary single FLV, custom maps two videos with one AAC mix', () => {
  const horizontal = api.buildStreamArgs(plan)
  for (const mode of ['fit', 'center']) {
    assert.deepEqual(api.buildStreamArgs({ ...plan, vertical: { mode } }), horizontal)
  }
  const args = api.buildStreamArgs({ ...plan, vertical: custom, taglineFile: 'current.txt' })
  assert.deepEqual(args.slice(args.indexOf('-map'), args.indexOf('-c:v')), [
    '-map',
    '[vout]',
    '-map',
    '[portrait]',
    '-map',
    '[a0]',
  ])
  assert.match(graphOf(args), /drawtext@portraitClock=/)
  assert.match(graphOf(args), /drawtext@portraitTagline=/)
  assert.ok(args.includes('tee'))
  assert.match(args.at(-1), /select=0,2:onfail=abort\]wide\.flv\|.*select=1,2:use_fifo=1:onfail=ignore\]phone\.flv$/)
  assert.match(args[args.indexOf('-fifo_options') + 1], /drop_pkts_on_overflow=1/)
  assert.throws(() => api.dualOutputArgs('a.flv', 'a.flv'))
  assert.throws(() => api.dualOutputArgs('rtmps://one.example/key', 'rtmps://two.example/key'))
  assert.throws(() => api.dualOutputArgs('a.flv', 'b.flv|unsafe'))
})

test('custom framing follows the same fit, fill and drag coordinates as the portrait editor', () => {
  for (const [width, height] of [
    [1280, 720],
    [1920, 1080],
    [854, 480],
  ]) {
    for (const crop of [0, 0.5, 1])
      for (const x of [0, 0.5, 1]) {
        const layout = api.cleanPortrait({ x, y: 1 - x, crop, camera: { x, y: x } })
        const expected = api.screenRect(layout, width / height)
        const g = api.portraitGeometry(width, height, layout)
        assert.equal(g.width, height)
        assert.equal(g.height, width)
        assert.ok(Math.abs(g.scale.w - expected.w * height) <= 1)
        assert.ok(Math.abs(g.scale.h - expected.h * width) <= 1)
        assert.ok(Math.abs(g.pad.x - g.crop.x - expected.x * height) <= 2)
        assert.ok(Math.abs(g.pad.y - g.crop.y - expected.y * width) <= 2)
        assert.ok(g.crop.x + g.crop.w <= g.scale.w && g.crop.y + g.crop.h <= g.scale.h)
        assert.ok(g.pad.x + g.crop.w <= height && g.pad.y + g.crop.h <= width)
        assert.ok(g.camera.x + g.camera.w <= height && g.camera.y + g.camera.h <= width)
      }
  }
})

test('live commands mirror visibility and intro controls while keeping portrait camera placement independent', () => {
  const layers = ['camera', 'screen', 'banner']
  const visible = { camera: true, screen: true, banner: true }
  const from = api.stackEnableState(layers, visible)
  assert.doesNotMatch(api.stackEnableCommands([...layers].reverse(), visible, from, true), /portrait/)
  assert.match(
    api.stackEnableCommands(layers, { ...visible, camera: false }, from, true),
    /portrait_camera -1 enable 0/,
  )
  assert.match(api.stackMoveCommands('banner', 3, { x: 8, y: 22 }, true), /portrait_banner -1 y 22/)
  assert.match(api.clockCommand(true, true), /portraitClock -1 enable 1/)
  assert.match(api.portraitCoverCommand(true), /portraitCover -1 enable 1/)
  assert.match(api.portraitCoverCommand(false), /portraitCover -1 enable 0/)
  assert.match(api.introStopCommands(true), /portraitIntro -1 enable 0/)
  const spot = { x: 0, y: 0, w: 320, h: 180 }
  assert.doesNotMatch(api.cameraSpotChange(spot, { ...spot, x: 40 }, 3, true).commands, /portrait/)
  assert.match(api.cameraSpotChange(spot, { ...spot, w: 400 }, 3, true).commands, /crop@portraitSpot -1 w 400/)
  const args = api.buildStreamArgs({ ...plan, vertical: custom, intro: { file: 'clip.mp4', volume: 1 } })
  assert.match(graphOf(args), /overlay@portraitIntro=/)
  assert.match(graphOf(args), /amix=inputs=2/)
  assert.deepEqual(args.slice(args.indexOf('-map'), args.indexOf('-c:v')), [
    '-map',
    '[vout]',
    '-map',
    '[portrait]',
    '-map',
    '[aout]',
  ])
})

// Optional offline end-to-end checks. Feed generated pixel buffers into the
// relay inputs, write two temporary FLVs and inspect their decoded pictures.
const ffmpeg = process.env.EVANI_TEST_FFMPEG
function run(...args) {
  const result = spawnSync(ffmpeg, ['-nostdin', '-y', ...args], { timeout: 15000 })
  assert.equal(result.status, 0, String(result.error || result.stderr))
  return result
}
function encode(p, commands = '') {
  const font = [
    'C:/Windows/Fonts/arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  ].find(existsSync)
  const args = api.buildStreamArgs({ ...p, fonts: { mono: font, text: font } })
  const graph = args.indexOf('-filter_complex') + 1
  if (commands) {
    // Feed the same commands as the live stdin controller, on the fixture's
    // video clock so no wall-time sleeps are needed.
    const actions = commands
      .trim()
      .split('\n')
      .map((line) => line.slice(1).replace(' -1 ', ' '))
      .join(',')
    args[graph] = args[graph].replace('[portrait_camera]crop', `[portrait_camera]sendcmd=c='0.4 ${actions}',crop`)
  }
  // Mac preview builds omit drawtext and use x264 instead of OpenH264.
  if (!font || !run('-hide_banner', '-filters').stdout.toString().includes('drawtext')) {
    args[graph] = args[graph].replace(/drawtext@[^,;\[]+/g, 'null')
  }
  if (!run('-hide_banner', '-encoders').stdout.toString().includes('libopenh264')) {
    const start = args.indexOf('-c:v')
    args.splice(
      start,
      args.indexOf('-fps_mode') - start,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-bf',
      '0',
    )
  }
  // Windows ships FFmpeg 9.0. The Mac 9.1 preview no longer accepts
  // thread_queue_size before an input, so omit only that hint on 9.1+.
  const version = /^ffmpeg version (\d+\.\d+)/.exec(run('-version').stdout.toString())
  if (Number(version?.[1]) >= 9.1) {
    while (args.includes('-thread_queue_size')) args.splice(args.indexOf('-thread_queue_size'), 2)
  }
  // Match finite video EOF with finite audio in the relay fixture.
  if (p.video.kind === 'pipe') args[args.indexOf('anullsrc=r=48000:cl=stereo')] += ':d=1.2'
  else args.splice(args.indexOf('-flags:v'), 0, '-t', '1')
  return run(...args).stderr.toString()
}
function firstFrame(file, width, height, seek = 0) {
  const { stdout, stderr } = run(
    '-hide_banner',
    '-i',
    file,
    '-ss',
    String(seek),
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  assert.match(stderr.toString(), /Audio: aac/)
  assert.match(stderr.toString(), new RegExp(width + 'x' + height))
  assert.equal(stdout.length, width * height * 3)
  return (x, y) => stdout.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)
}
function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evani-portrait-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return (name) => join(dir, name)
}

test('two actual FLVs show one camera at different positions over the same screen', { skip: !ffmpeg }, (t) => {
  const file = sandbox(t)
  const width = 320,
    height = 180,
    pixels = width * height
  const relay = (name, buffer, x = 0, y = 0) => {
    const path = file(name)
    writeFileSync(path, Buffer.concat(Array(12).fill(buffer)))
    return { path, width, height, fps: plan.fps, x, y }
  }
  const video = { kind: 'pipe', ...relay('base', Buffer.alloc(pixels * 1.5, 128)) }
  const red = Buffer.alloc(pixels * 4)
  for (let y = 0; y < 60; y++) red.fill(Buffer.from([255, 0, 0, 255]), y * width * 4, (y * width + 80) * 4)
  const stack = {
    order: ['screen', 'camera'],
    screen: relay('screen', Buffer.alloc(pixels * 4, Buffer.from([0, 0, 255, 255]))),
    camera: { ...relay('camera', red, 12, 12), format: 'rgba' },
  }
  const layout = api.cleanPortrait({ crop: 0, y: 0, camera: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 } })
  const vertical = { ...custom, output: file(custom.output), layout, camera: { w: 80, h: 60 } }
  const output = file(plan.output)
  encode({ ...plan, output, video, stack, vertical })
  const wide = firstFrame(output, 320, 180),
    phone = firstFrame(vertical.output, 180, 320)
  assert.ok(wide(30, 30)[0] > 220)
  assert.ok(wide(140, 140)[2] > 220)
  assert.ok(phone(16, 16)[2] > 220)
  assert.ok(phone(90, 200)[0] > 220)
  assert.ok(phone(90, 300)[0] < 60)

  // Keep the desktop blue and the camera cutout small to simulate the
  // transition before a full-size camera frame has arrived.
  encode({ ...plan, output, video, stack, vertical: { ...vertical, full: true } })
  const solo = firstFrame(vertical.output, 180, 320)
  assert.ok(solo(90, 160)[0] > 220)
  assert.ok(solo(16, 16)[2] < 60)

  const old = { x: 12, y: 12, w: 80, h: 60 }
  const resize = api.cameraSpotChange(old, { ...old, w: 160, h: 90 }, 2, true)
  encode({ ...plan, output, video, stack, vertical }, api.portraitCoverCommand(true) + resize.commands)
  assert.ok(firstFrame(vertical.output, 180, 320, 0.8)(16, 16)[2] < 60)

  // Director's host camera replaces the main relay (solid gray here).
  // Even if desktop blue and PiP red frames linger, only the host fills 9:16.
  encode({ ...plan, output, video, stack, vertical }, api.directorHostCommand(true))
  const host = firstFrame(vertical.output, 180, 320, 0.8)
  for (const [x, y] of [
    [16, 16],
    [90, 200],
    [90, 300],
  ]) {
    assert.ok(host(x, y).every((channel) => channel > 110 && channel < 150))
  }
})

test('camera-only cannot expose the underlying desktop if the camera relay is missing', { skip: !ffmpeg }, (t) => {
  const file = sandbox(t)
  const vertical = { ...custom, output: file(custom.output), full: true }
  encode({ ...plan, output: file(plan.output), vertical })
  const masked = firstFrame(vertical.output, 180, 320)
  for (const [x, y] of [
    [16, 16],
    [90, 160],
    [170, 300],
  ])
    assert.ok(masked(x, y).every((channel) => channel < 60))
})

test('a failed portrait destination keeps the primary stream running with audio', { skip: !ffmpeg }, (t) => {
  const file = sandbox(t)
  const output = file(plan.output)
  const stderr = encode({ ...plan, output, vertical: { ...custom, output: file('missing/phone.flv') } })
  assert.match(stderr, /Slave muxer #1 failed/i)
  firstFrame(output, 320, 180)
})

test('both canvases show a local intro and share its soundtrack', { skip: !ffmpeg }, (t) => {
  const file = sandbox(t)
  const clip = file('intro.mp4')
  run(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=10:d=0.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=0.5',
    '-c:v',
    'mpeg4',
    '-c:a',
    'aac',
    clip,
  )
  const output = file(plan.output)
  const vertical = { ...custom, output: file(custom.output) }
  encode({ ...plan, output, vertical, intro: { file: clip, volume: 1 } })
  assert.ok(firstFrame(output, 320, 180)(160, 90)[0] > 220)
  assert.ok(firstFrame(vertical.output, 180, 320)(90, 160)[0] > 220)
  const pcm = (path) => run('-loglevel', 'error', '-i', path, '-map', '0:a:0', '-f', 's16le', '-').stdout
  const soundtrack = pcm(output)
  assert.ok(soundtrack.some((byte) => byte !== 0))
  assert.deepEqual(pcm(vertical.output), soundtrack)
})
