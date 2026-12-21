import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { build } from 'esbuild'

// Only synthetic inputs and two temporary local sinks. No YouTube, audio
// devices or browser capture are involved. Use the actual studio binary.
const binary = process.env.EVANI_TEST_FFMPEG
// The studio build decodes WebM but does not ship a VP8 encoder. A separate
// fixture encoder with libvpx + libopus enables the browser WebM cases.
const webmSource = process.env.EVANI_TEST_WEBM_SOURCE_FFMPEG
const formats = webmSource ? ['mp4', 'webm'] : ['mp4']
for (const format of formats)
  for (const height of [720, 1080]) {
    const mp4 = format === 'mp4'
    test(
      format + ' simultaneous encoder outputs preserve widescreen and portrait at ' + height + 'p plus stereo AAC',
      {
        skip: !binary,
        timeout: 30000,
      },
      async (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'evani-dual-'))
        t.after(() => rmSync(dir, { recursive: true, force: true }))
        const outfile = join(dir, 'test.cjs')
        await build({
          stdin: {
            contents: `export * from './preview/encoder'; export * from './preview/verticalEncoder'`,
            resolveDir: process.cwd(),
          },
          bundle: true,
          platform: 'node',
          outfile,
        })
        const { encoderArgs, startVerticalEncoder } = createRequire(import.meta.url)(outfile)
        const run = (args, executable = binary) =>
          execFileSync(executable, ['-nostdin', '-hide_banner', '-v', 'error', ...args], {
            timeout: 10000,
            maxBuffer: 40 * 1024 * 1024,
          })
        const width = (height * 16) / 9
        const wide = width + 'x' + height
        const tall = height + 'x' + width
        const seconds = 2
        const encode = mp4
          ? [
              '-af',
              'asetpts=PTS+1024',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-tune',
              'zerolatency',
              '-c:a',
              'aac',
              '-movflags',
              '+empty_moov+frag_keyframe+default_base_moof',
              '-frag_duration',
              '250000',
            ]
          : [
              '-c:v',
              'libvpx',
              '-deadline',
              'realtime',
              '-cpu-used',
              '8',
              '-threads',
              '4',
              '-b:v',
              '3M',
              '-c:a',
              'libopus',
              '-cluster_time_limit',
              '250',
              '-live',
              '1',
            ]
        const source = (size) =>
          run(
            [
              '-f',
              'lavfi',
              '-i',
              'testsrc2=size=' + size + ':rate=30',
              '-f',
              'lavfi',
              '-i',
              'sine=frequency=440:sample_rate=48000',
              '-t',
              String(seconds),
              '-ac',
              '2',
              ...encode,
              '-f',
              format,
              'pipe:1',
            ],
            mp4 ? binary : webmSource,
          )
        const first = source(wide)
        const second = source(tall)
        const wideOut = join(dir, 'wide.flv')
        const portraitOut = join(dir, 'portrait.flv')
        const primary = spawn(binary, encoderArgs(height, wideOut, mp4, 'standard'), {
          stdio: ['pipe', 'ignore', 'pipe'],
        })
        let lastError = ''
        primary.stderr.setEncoding('utf8').on('data', (chunk) => {
          lastError = (lastError + chunk).slice(-4096)
        })
        const done = new Promise((resolve, reject) => {
          primary.once('error', reject)
          primary.stdin.once('error', reject)
          primary.once('close', (code) => (code === 0 ? resolve() : reject(new Error(lastError))))
        })
        const failed = t.mock.fn(),
          progress = t.mock.fn()
        const secondary = startVerticalEncoder(binary, portraitOut, { height, mp4, rate: 'standard' }, failed, progress)
        t.after(() => {
          if (primary.exitCode === null) primary.kill('SIGKILL')
          secondary.stop()
        })
        primary.stdin.end(first)
        async function sendPortrait() {
          for (let off = 0; off < second.length; off += 65536) await secondary.write(second.subarray(off, off + 65536))
          secondary.stop()
          await secondary.closed
        }
        await Promise.all([done, sendPortrait()])
        assert.equal(failed.mock.callCount(), 0)
        assert.ok(progress.mock.callCount() > 0)
        for (const [path, size] of [
          [wideOut, wide],
          [portraitOut, tall],
        ]) {
          const probe = run([
            '-i',
            path,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0',
            '-c',
            'copy',
            '-f',
            'framecrc',
            'pipe:1',
          ]).toString()
          assert.ok(probe.includes('#dimensions 0: ' + size))
          assert.match(probe, /#codec_id 0: h264/)
          assert.match(probe, /#codec_id 1: aac/)
          assert.match(probe, /#sample_rate 1: 48000/)
          assert.match(probe, /#channel_layout_name 1: stereo/)
          assert.equal(probe.match(/^0,/gm)?.length, seconds * 30)
          assert.ok(probe.match(/^1,/gm)?.length >= seconds * 45)
        }
      },
    )
  }
