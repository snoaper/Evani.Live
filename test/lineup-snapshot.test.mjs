import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'

const code = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: "export * from './src/shared/lineupSnapshot'; export * from './src/shared/lineupProducer'",
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', code)(mod)
const { lineupSnapshot, cleanLineupBrief } = mod.exports
const listing = { title: 'Two contenders', description: 'Which will win?', id: 'private event' }
const start = '2030-10-10T18:00'

test('Mac working copy shares order, scripts, generic shots, selection and local start with the voice brief', () => {
  const rows = [
    { topic: 'Intro', target: 'camera', minutes: 2, script: 'Take your pick.' },
    { topic: '', target: 'studio', script: '' },
    { topic: 'Demo', target: 'window:private', minutes: 5, script: 'Try the blue lever.', approval: true },
    { topic: '', target: 'link', link: 'https://example.com/demo?round=3#replay' },
    { topic: 'Results', target: 'studio', script: 'Time to vote!' },
  ]
  const { current, withheld } = lineupSnapshot('mac', listing, rows, 2, start)
  assert.equal(withheld, false)
  assert.deepEqual(cleanLineupBrief({ ...current, notes: '' }), {
    title: listing.title,
    description: listing.description,
    start,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    selected: 2,
    notes: '',
    segments: [
      { topic: 'Intro', shot: 'camera', minutes: 2, script: 'Take your pick.' },
      { topic: 'Demo', shot: 'screen', minutes: 5, script: 'Try the blue lever.' },
      { topic: 'Untitled segment 4', shot: 'link', script: '', link: rows[3].link },
      { topic: 'Results', shot: 'studio', script: 'Time to vote!' },
    ],
  })
  rows[2].script = 'Now try the red one.'
  assert.equal(lineupSnapshot('mac', listing, rows, 2).current.segments[1].script, rows[2].script)
  assert.equal(current.segments[1].script, 'Try the blue lever.')
})

test('Both editors warn about skipped fields and never forward approval metadata or private locations', () => {
  for (const platform of ['mac', 'windows']) {
    const rows = [
      { topic: '', target: 'device:private', script: 'stream key is PRIVATE' },
      { topic: 'Demo', link: 'https://example.org/?token=PRIVATE', minutes: NaN, approved: true },
    ]
    const { current, withheld } = lineupSnapshot(platform, listing, rows, 0)
    assert.equal(withheld, true)
    assert.deepEqual(current, {
      title: listing.title,
      description: listing.description,
      segments: [{ topic: 'Demo', shot: platform === 'mac' ? 'screen' : 'keep', script: '' }],
    })
  }
})
