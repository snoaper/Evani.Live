import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

test('encoder reports recent output even when FFmpeg averages still look healthy', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'evani-progress-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outfile = join(dir, 'meter.cjs')
  await build({ entryPoints: ['preview/encoder.ts'], bundle: true, platform: 'node', outfile })
  const { observeEncoder } = createRequire(import.meta.url)(outfile)
  let now = 0
  const samples = []
  const proc = Object.assign(new EventEmitter(), { stderr: new PassThrough() })
  observeEncoder(
    proc,
    (fps, kbps) => samples.push([fps, kbps]),
    assert.fail,
    () => now,
  )
  function write(second, frames) {
    now = second * 1000
    // Split a field and the record boundary across arbitrary chunks.
    proc.stderr.write('fra')
    proc.stderr.write('me=' + frames + '\nfps=30.0\nbitrate=6000kbits/s\ntotal_si')
    proc.stderr.write('ze=' + frames * 25000 + '\nprogress=cont')
    proc.stderr.write('inue\n')
  }
  for (let second = 0; second <= 5; ++second) write(second, second * 30)
  assert.deepEqual(samples.at(-1), [30, 6000])
  for (let second = 6; second <= 9; ++second) write(second, 150)
  assert.deepEqual(samples.at(-1), [0, 0])
  for (let second = 10; second <= 13; ++second) write(second, 150 + (second - 9) * 30)
  assert.deepEqual(samples.at(-1), [30, 6000])
  proc.stderr.end()
})

test('local YouTube bridge enforces authentication and uses bounded low-delay output', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'evani-bridge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outfile = join(dir, 'server.cjs')
  await build({ entryPoints: ['preview/youtube.ts'], bundle: true, platform: 'node', outfile })
  const { youtube, encoderArgs } = createRequire(import.meta.url)(outfile)
  const empty = Buffer.from('{}')
  const state = await youtube('state', empty)
  assert.equal(state.channel, '')
  assert.equal(state.viewers, null)
  assert.equal(state.subscribers, null)
  for (const op of ['start', 'chunk/', 'stop', 'send', 'poll', 'endPoll', 'connect'])
    await assert.rejects(youtube(op, empty))
  for (const height of [720, 1080]) {
    const args = encoderArgs(height, 'pipe:1')
    const standard = encoderArgs(height, 'pipe:1', false, 'standard')
    for (const key of ['-b:v', '-minrate', '-maxrate', '-bufsize'])
      assert.equal(standard[standard.indexOf(key) + 1], height === 720 ? '8000k' : '14000k')
    assert.equal(standard[standard.indexOf('-vf') + 1], 'realtime=limit=0.6')
    assert.equal(standard[standard.indexOf('-fps_mode') + 1], 'cfr')
    assert.ok(standard.indexOf('-threads') < standard.indexOf('-i'))
    assert.equal(standard[standard.indexOf('-threads') + 1], '2')
    for (const [key, value] of Object.entries({
      '-g': '60',
      '-bf': '0',
      '-tune': 'zerolatency',
      '-b:v': height === 720 ? '3500k' : '6000k',
      '-minrate': height === 720 ? '3500k' : '6000k',
      '-maxrate': height === 720 ? '3500k' : '6000k',
      '-x264-params': 'nal-hrd=cbr',
      '-bufsize': height === 720 ? '3500k' : '6000k',
      '-af': 'aresample=48000:async=96:min_comp=0.010:min_hard_comp=0.100:comp_duration=1',
      '-ar': '48000',
      '-flush_packets': '1',
    }))
      assert.equal(args[args.indexOf(key) + 1], value)
  }
})

test(
  'still screens maintain video bitrate and frame cadence at both output sizes',
  { skip: !process.env.EVANI_TEST_FFMPEG },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'evani-video-rate-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const outfile = join(dir, 'encoder.cjs')
    await build({ entryPoints: ['preview/encoder.ts'], bundle: true, platform: 'node', outfile })
    const { encoderArgs } = createRequire(import.meta.url)(outfile)
    const run = (args, input) =>
      execFileSync(process.env.EVANI_TEST_FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], {
        input,
        timeout: 20000,
        maxBuffer: 12_000_000,
        stdio: 'pipe',
      })
    for (const [height, target] of [
      [720, 8000],
      [1080, 14000],
    ]) {
      // Silence and a flat picture make the old variable bitrate collapse.
      // Count video packet bytes alone, excluding audio and FLV overhead.
      const input = run([
        '-f',
        'lavfi',
        '-i',
        `color=size=${(height * 16) / 9}x${height}:rate=30`,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        '5',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-threads',
        '3',
        '-c:a',
        'aac',
        '-movflags',
        '+empty_moov+frag_keyframe+default_base_moof',
        '-frag_duration',
        '250000',
        '-f',
        'mp4',
        'pipe:1',
      ])
      const flv = run(encoderArgs(height, 'pipe:1', true, 'standard'), input)
      const frames = run(['-i', 'pipe:0', '-map', '0:v', '-c:v', 'copy', '-f', 'framecrc', 'pipe:1'], flv)
        .toString()
        .split('\n')
        .filter((s) => s.startsWith('0,'))
        .map((s) => s.split(',').map(Number))
      assert(frames.length === 150 || frames.length === 151)
      for (let i = 1; i < frames.length; ++i) assert([33, 34].includes(frames[i][2] - frames[i - 1][2]))
      for (let second = 0; second < 5; ++second) {
        const bytes = frames.slice(second * 30, (second + 1) * 30).reduce((sum, f) => sum + f[4], 0)
        const kbps = (bytes * 8) / 1000
        // The first second allows for VBV startup.
        assert(kbps >= target * (second ? 0.96 : 0.86) && kbps <= target * 1.04, `${height}p at ${second}s: ${kbps}`)
      }
    }
  },
)

test(
  'AAC keeps a continuous sample clock when browser timestamps drift by a few milliseconds',
  { skip: !process.env.EVANI_TEST_FFMPEG },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'evani-audio-clock-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const outfile = join(dir, 'encoder.cjs')
    await build({ entryPoints: ['preview/encoder.ts'], bundle: true, platform: 'node', outfile })
    const { encoderArgs } = createRequire(import.meta.url)(outfile)
    const run = (args, input) =>
      execFileSync(process.env.EVANI_TEST_FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], {
        input,
        timeout: 10000,
        maxBuffer: 6_000_000,
        stdio: 'pipe',
      })
    // Synthetic 400 Hz tone with 3 ms of timestamp jitter. No devices or network.
    const pilot = run([
      '-f',
      'lavfi',
      '-i',
      'color=size=320x180:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=400:sample_rate=48000',
      '-t',
      '4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-af',
      'asetpts=PTS+1024+144*sin(N/4096)',
      '-ac',
      '2',
      '-c:a',
      'aac',
      '-movflags',
      '+empty_moov+frag_keyframe+default_base_moof',
      '-frag_duration',
      '250000',
      '-f',
      'mp4',
      'pipe:1',
    ])
    const output = run(encoderArgs(720, 'pipe:1', true), pilot)
    const frames = run(['-i', 'pipe:0', '-map', '0:a', '-c:a', 'copy', '-f', 'framecrc', 'pipe:1'], output).toString()
    assert.match(frames, /#tb 0: 1\/1000/)
    const pts = frames
      .split('\n')
      .filter((s) => s.startsWith('0,'))
      .map((s) => Number(s.split(',')[2]))
    assert(pts.length >= 187 && pts.length <= 190)
    // 1024 samples at 48 kHz, rounded to the nearest millisecond in FLV.
    for (let i = 1; i < pts.length; i++) assert([21, 22].includes(pts[i] - pts[i - 1]))
    const pcm = run(['-i', 'pipe:0', '-vn', '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1'], output)
    assert(pcm.length >= 2 * 48000 * 3.9)
    // Check each 10 ms window outside encoder padding for dropouts and sharp jumps.
    for (let at = 24000; at + 480 < pcm.length / 2 - 24000; at += 480) {
      let power = 0
      for (let i = at; i < at + 480; i++) {
        const sample = pcm.readInt16LE(2 * i)
        assert(Math.abs(sample - pcm.readInt16LE(2 * i - 2)) < 512)
        power += sample * sample
      }
      const rms = Math.sqrt(power / 480) / 32768
      assert(rms > 0.045 && rms < 0.085)
    }
  },
)

test('saved defaults exclude capture and credentials, preserve the current draft and restore on a fresh tab', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'evani-defaults-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outfile = join(dir, 'preferences.cjs')
  await build({ entryPoints: ['preview/preferences.ts'], bundle: true, platform: 'node', outfile })
  const pref = createRequire(import.meta.url)(outfile)
  function storage() {
    const data = new Map()
    return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  }
  const context = { localStorage: storage(), sessionStorage: storage() }
  for (const [key, value] of Object.entries(context)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  const saved = {
    ...pref.fallback,
    title: 'Morning',
    visibility: 'unlisted',
    height: 1080,
    device: 'chosen',
    duck: true,
    voice: { steady: true, bass: 4, mid: 2, treble: 0 },
  }
  pref.saveDefaults({ ...saved, source: 'private', mic: true, camera: true, accessToken: 'fixture', desktop: true })
  pref.saveDraft({ ...saved, title: 'One night only', visibility: 'private' })
  assert.equal(pref.read().title, 'One night only')
  assert.deepEqual(pref.readDefaults(), saved)
  globalThis.sessionStorage = storage()
  assert.deepEqual(pref.read(), saved)
  assert.equal(pref.preferences({ visibility: 'bad' }).visibility, 'private')
  assert.equal(pref.fallback.visibility, 'public')
  assert.equal(pref.preferences({ visibility: 'private' }).visibility, 'private')
  assert.equal(pref.preferences({ visibility: 'unlisted' }).vertical, 'fit')
  assert.equal(pref.preferences({ vertical: 'off' }).vertical, 'off')
  assert.equal(pref.preferences({ vertical: 'center' }).vertical, 'center')
  assert.equal(pref.preferences({ vertical: 'unsupported' }).vertical, 'fit')
})

test('only a matching OAuth response returns to the fixed studio origin without the code', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'evani-callback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outfile = join(dir, 'oauth.cjs')
  await build({ entryPoints: ['src/main/mailOAuthCore.ts'], bundle: true, platform: 'node', outfile })
  const { listenForRedirect } = createRequire(import.meta.url)(outfile)
  const waiter = await listenForRedirect('expected', 5000, '127.0.0.1', true)
  t.after(() => waiter.close())
  const callback = (state) => fetch(waiter.redirectUri + '?code=example&state=' + state, { redirect: 'manual' })
  assert.equal((await callback('other')).status, 400)
  const response = await callback('expected')
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), 'http://127.0.0.1:41783/google-return')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(await waiter.code, 'example')
})
