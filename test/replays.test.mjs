import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Only static React rendering and synthetic captions. No studio or YouTube
// connection, device, filesystem replay or clipboard is used by these tests.
async function loadView() {
  const dir = mkdtempSync(join(tmpdir(), 'evani-replays-view-'))
  const outfile = join(dir, 'replays.cjs')
  try {
    await build({
      bundle: true,
      platform: 'node',
      outfile,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { renderToStaticMarkup } from 'react-dom/server'
          import { Replays, ReplayReader, NextCheck, replayLabel } from './preview/Replays'
          export { replayId, transcriptText, importSummary } from './preview/Replays'
          export const library = (channel, allowed) => renderToStaticMarkup(
            <Replays channel={channel} allowed={allowed} accountRevision="test" />
          )
          export const status = item => renderToStaticMarkup(<>{replayLabel(item)}<NextCheck item={item} /></>)
          export const reader = detail => renderToStaticMarkup(<ReplayReader detail={detail} />)
        `,
      },
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { library, reader, status, replayId, transcriptText, importSummary } = await loadView()
const id = 'aBC9-xy_123'
const cues = [
  { start: 5.19, end: 6.1, text: 'Drag the camera' },
  { start: 63.95, end: 68.5, text: 'A & B\nCopenhagen → 東京' },
  { start: 3661.759, end: 3664.8, text: 'Round the corners' },
]
const detail = {
  videoId: id,
  cues,
  ideas: [{ start: 63.95, end: 92.4, title: 'The reveal', text: 'What <script> can do.' }],
}

test('import extracts only a case-sensitive YouTube ID from direct, live, short and studio links', () => {
  for (const link of [
    '  ' + id + ' ',
    'https://www.youtube.com/watch?list=other&v=' + id + '&t=20s',
    'https://m.youtube.com/watch?v=' + id,
    'youtu.be/' + id + '?si=ignored',
    'youtube.com/live/' + id + '?feature=shared',
    'https://www.youtube.com/embed/' + id + '/',
    'https://www.youtube.com/shorts/' + id,
    'https://studio.youtube.com/video/' + id + '/livestreaming',
  ])
    assert.equal(replayId(link), id, link)
})

test('import refuses malformed IDs, ambiguous links and unrelated or disguised hosts', () => {
  for (const value of [
    '',
    'too short',
    id + 'a',
    'https://youtube.com/watch?v=' + id + '&v=abcdefghijkl',
    'https://youtube.com/playlist?list=' + id,
    'https://youtu.be/' + id + '/other',
    'https://youtube.com.example.org/watch?v=' + id,
    'https://youtube.com@other.example/live/' + id,
    'https://name@youtube.com/live/' + id,
    'javascript:alert(1)',
    'file:///watch?v=' + id,
  ])
    assert.equal(replayId(value), '', value)
})

test('plain text exports every cue with whole-second timestamps and Unicode', () => {
  assert.equal(
    transcriptText(cues, 'txt'),
    '00:00:05  Drag the camera\r\n00:01:03  A & B Copenhagen → 東京\r\n01:01:01  Round the corners\r\n',
  )
})

test('SRT exports numbered cues with millisecond carry and a positive duration', () => {
  const short = { start: 59.9998, end: 60.0001, text: 'Next minute' }
  assert.equal(
    transcriptText([short, cues[2]], 'srt'),
    '1\r\n00:01:00,000 --> 00:01:00,001\r\nNext minute\r\n\r\n' +
      '2\r\n01:01:01,759 --> 01:01:04,800\r\nRound the corners\r\n\r\n',
  )
})

test('timestamps in the transcript and Shorts ideas target the real video at the cue start', () => {
  const html = reader(detail)
  assert.equal(html.split('https://www.youtube.com/watch?v=' + id + '&amp;t=63s').length, 3)
  assert.match(html, /00:01:03 – 00:01:32/)
  assert.match(html, /The reveal/)
  assert.match(html, /What &lt;script&gt; can do/)
  assert.match(html, /Search transcript/)
  assert.match(html, /Copy full transcript/)
  assert.match(html, /Download captions as \.srt/)
  assert.doesNotMatch(html, /<script>|Publish|Upload/)
})

test('large replays render a bounded first page while the export includes later captions', () => {
  const lines = Array.from({ length: 1200 }, (_, i) => ({ start: i, end: i + 1, text: 'Line ' + i }))
  const html = reader({ videoId: id, cues: lines, ideas: [] })
  assert.equal(html.match(/class="rp-cue"/g).length, 100)
  assert.match(html, /Show more captions/)
  assert.match(html, /No Shorts ideas/)
  assert.doesNotMatch(html, /Line 1199/)
  assert.match(transcriptText(lines, 'txt'), /Line 1199/)
})

test('disconnected, read-only and caption-enabled views expose only their available actions', () => {
  const disconnected = library('', false)
  assert.match(disconnected, /Connect YouTube/)
  assert.doesNotMatch(disconnected, /Allow captions|Import/)
  const limited = library('Test channel', false)
  assert.match(limited, /Allow captions/)
  assert.match(limited, /Your streams/)
  assert.doesNotMatch(limited, /Import|Auto-import/)
  const approved = library('Test channel', true)
  assert.match(approved, /YouTube link or video ID/)
  assert.match(approved, />Import all</)
  assert.match(approved, /Auto-import channel streams/)
  assert.match(approved, /every 30 minutes/)
  assert.doesNotMatch(approved, /Allow captions/)
})

test('import all distinguishes new background work, repeated history scans and an empty channel', () => {
  assert.equal(importSummary(3, 5), '3 added · 5 already in Replays. Captions will be checked in the background.')
  assert.equal(importSummary(0, 8), '0 added · 8 already in Replays.')
  assert.equal(importSummary(0, 1, 2), '0 added · 1 already in Replays · 2 excluded.')
  assert.equal(importSummary(0, 0), 'No past streams found on this channel.')
})

test('queued replays never present a past time as the next caption check', () => {
  const item = { status: 'processing', nextCheckAt: Date.now() - 60000 }
  assert.equal(status(item), 'Caption check queued')
  assert.match(status({ ...item, nextCheckAt: Date.now() + 60000 }), /Waiting for captions.*Check after.*<time/)
  assert.equal(status({ status: 'ready', nextCheckAt: null }), 'Ready')
})
