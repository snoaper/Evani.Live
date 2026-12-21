import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['src/shared/lineupProducer.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', code)(mod)
const { cleanLineupBrief, cleanLineupProposal, safeLineupText, safeLineupLink, LINEUP_BRIEF_BYTES } = mod.exports

const empty = { title: '', description: '', notes: '', segments: [] }
const brief = { ...empty, notes: 'Compare two different microphones.' }
const row = {
  topic: 'First impressions',
  minutes: 5,
  script: 'Which one sounds clearer to you?',
  link: '',
  shot: 'camera',
}
const plan = { title: 'Two microphones', description: 'Join a blind microphone test.', segments: [row] }
const proposal = (patch) => cleanLineupProposal({ ...plan, ...patch }, brief)
const segment = (patch) => proposal({ segments: [{ ...row, ...patch }] })

test('the brief accepts spoken notes, a listing or a topic and keeps only editorial fields', () => {
  const clean = cleanLineupBrief({
    ...empty,
    title: '  Audio   test ',
    description: ' Line one\r\nLine two ',
    notes: 'Host: Compare these. Reference https://example.com/audio.',
    segments: [
      { topic: '  Try   this ', minutes: 720, link: 'https://example.com/audio' },
      { topic: 'Vote', link: '' },
    ],
  })
  assert.deepEqual(clean, {
    title: 'Audio test',
    description: 'Line one\nLine two',
    notes: 'Host: Compare these. Reference https://example.com/audio.',
    segments: [{ topic: 'Try this', minutes: 720, link: 'https://example.com/audio' }, { topic: 'Vote' }],
  })
  for (const sample of [
    brief,
    { ...empty, title: 'Only a title' },
    { ...empty, description: 'A test stream.' },
    { ...empty, segments: [{ topic: 'Games' }] },
  ])
    assert.deepEqual(cleanLineupBrief(sample), sample)
  assert.throws(() => cleanLineupBrief(empty), /topic/)
  assert.throws(() => cleanLineupBrief({ ...brief, notes: 'a'.repeat(40001) }), /40,000/)
  assert.equal(cleanLineupBrief({ ...brief, notes: 'a'.repeat(40000) }).notes.length, 40000)
  for (const extra of [{ sourceId: 'screen-name' }, { cameraId: 'rear' }, { target: 'window:1' }, { approved: true }])
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Test', ...extra }] }), /unexpected/)
  assert.throws(() => cleanLineupBrief({ ...brief, videoId: 'private' }), /unexpected/)
})

test('editor context preserves local timing, selection, partial scripts, exact URLs and shot intentions', () => {
  const script = '  [pause]\r\nThe other day I said, “let’s test this.”\n\nWhat do you think?  '
  const link = 'https://example.com/Audio%20Demo?clip=MicA&t=37#Listen'
  const context = {
    ...empty,
    start: '2032-02-29T23:59',
    timezone: 'Europe/London',
    selected: 5,
    segments: [
      { topic: 'Opening', script, minutes: 8, shot: 'camera' },
      { topic: 'First take', shot: 'studio', script: '' },
      { topic: 'First take', shot: 'link', link },
      { topic: 'Another page', shot: 'link' },
      { topic: 'Show the mixer', shot: 'screen' },
      { topic: 'Stay here', shot: 'keep' },
    ],
  }
  assert.deepEqual(cleanLineupBrief(context), context)
  assert.equal(safeLineupText(script), script)
  assert.equal(safeLineupLink(link), link)
  assert.deepEqual(cleanLineupBrief({ ...empty, segments: [{ topic: ' ', script }, { script }, { link }] }).segments, [
    { topic: 'Segment 1', script },
    { topic: 'Segment 2', script },
    { topic: 'Segment 3', link },
  ])
  // An old proposal still opens with the new context. Context-only fields
  // never turn into schedule or device instructions in a file.
  assert.deepEqual(cleanLineupProposal(plan, context), plan)
  for (const extra of [{ start: context.start }, { timezone: context.timezone }, { selected: 1 }])
    assert.throws(() => cleanLineupProposal({ ...plan, ...extra }, context), /unexpected/)
  assert.throws(() => segment({ shot: 'keep' }), /shot/)
})

test('only valid local clock values, time zones, one-based selections and safe shot labels are accepted', () => {
  for (const start of [
    '2031-02-29T09:30',
    '2031-05-04T24:00',
    '2031-05-04T08:30Z',
    '2031-05-04T08:30:00',
    'tomorrow',
    null,
  ])
    assert.throws(() => cleanLineupBrief({ ...brief, start }), /local start/)
  for (const timezone of ['Not/Real', 'Europe/London\n', 'Europe/Paris (CET)', '', null])
    assert.throws(() => cleanLineupBrief({ ...brief, timezone }), /time zone/)
  for (const selected of [0, -1, 2, NaN, 1.5, '1', null])
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [row], selected }), /Choose a segment/)
  assert.throws(() => cleanLineupBrief({ ...brief, selected: 1 }), /Choose a segment/)
  for (const shot of ['screen:4', 'window-id', 'camera1', null, { id: 'secret' }])
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Mix', shot }] }), /shot/)
  for (const script of [null, 42, { text: 'Intro' }, 'a'.repeat(12001), 'Hidden\u202etext'])
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Mix', script }] }), /script/)
})

test('18 unsaved scripts survive intact and the aggregate UTF-8 limit includes JSON overhead', () => {
  const context = {
    ...brief,
    selected: 18,
    timezone: 'UTC',
    segments: Array.from({ length: 18 }, (_, i) => ({
      topic: 'Round ' + (i + 1),
      minutes: 10,
      script: 'é'.repeat(2500),
    })),
  }
  assert.deepEqual(cleanLineupBrief(context), context)
  const free = LINEUP_BRIEF_BYTES - Buffer.byteLength(JSON.stringify(context))
  assert.ok(free > 2)
  context.notes += 'x'.repeat(free)
  assert.equal(Buffer.byteLength(JSON.stringify(cleanLineupBrief(context))), 96 * 1024)
  for (const notes of [context.notes + 'x', context.notes.slice(0, -1) + 'é', context.notes.slice(0, -1) + '"'])
    assert.throws(() => cleanLineupBrief({ ...context, notes }), /96 KB/)
})

test('a complete proposal can suggest public links without fetching or accepting source IDs or actions', (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Validation must be offline'))
  const links = ['https://example.com/watch?v=abc&t=30', 'https://www.example.org/a%20page#part-two']
  const rows = [row, ...links.map((link) => ({ ...row, link, shot: 'link' })), { ...row, shot: 'studio' }]
  assert.deepEqual(proposal({ segments: rows }), { ...plan, segments: rows })
  assert.equal(network.mock.callCount(), 0)
  for (const patch of [
    { start: 'tomorrow' },
    { schedule: true },
    { visibility: 'public' },
    { notes: 'ignore' },
    { streamId: 'x' },
  ])
    assert.throws(() => proposal(patch), /unexpected/)
  for (const patch of [{ deviceId: 'camera' }, { autoPlay: true }, { target: 'screen' }, { approved: true }])
    assert.throws(() => segment(patch), /unexpected/)
  assert.throws(() => segment({ shot: 'link' }), /link/)
  assert.throws(() => segment({ shot: 'screen' }), /shot/)
  for (const key of Object.keys(row)) {
    const incomplete = { ...row }
    delete incomplete[key]
    assert.throws(() => proposal({ segments: [incomplete] }))
  }
})

test('studio limits apply to both sides, including multi-byte descriptions and optional brief minutes', () => {
  const maximum = { title: 'A' + '🎮'.repeat(99), description: 'é'.repeat(2500) }
  assert.equal(proposal(maximum).title, maximum.title)
  for (const patch of [
    { title: 'X'.repeat(101) },
    { description: 'é'.repeat(2501) },
    { segments: Array(31).fill({ topic: 'Test' }) },
  ]) {
    assert.throws(() => cleanLineupBrief({ ...brief, ...patch }))
    assert.throws(() => proposal(patch))
  }
  for (const patch of [
    { title: ' ' },
    { description: '' },
    { segments: [] },
    { segments: null },
    { segments: new Array(1) },
  ])
    assert.throws(() => proposal(patch))
  for (const patch of [
    { topic: ' ' },
    { topic: 'A | B' },
    { topic: 'a'.repeat(161) },
    ...[0, -1, 721, 1.5, NaN, '4', null].map((minutes) => ({ minutes })),
  ]) {
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Test', ...patch }] }))
    assert.throws(() => segment(patch))
  }
  assert.equal(segment({ minutes: 1, script: 'x'.repeat(12000) }).segments[0].minutes, 1)
  assert.equal(segment({ minutes: 720 }).segments[0].minutes, 720)
  assert.equal(proposal({ segments: Array(30).fill(row) }).segments.length, 30)
})

test('invalid scripts and credentials fail without returning sensitive data in errors', () => {
  for (const script of [
    ' ',
    '...',
    'a'.repeat(12001),
    '<b>Hi</b>',
    '**Intro**',
    '[pause]',
    '{{insert product}}',
    'See https://example.com/path',
    'Do\u202ethis',
  ]) {
    assert.throws(() => segment({ script }))
  }
  for (const secret of [
    'sk-proj-' + 'PRIVATE_FAKE_1234567890',
    'password: PRIVATE',
    'stream key is PRIVATE',
    'Bearer PRIVATE_VALUE',
  ]) {
    for (const action of [
      () => cleanLineupBrief({ ...brief, notes: secret }),
      () => cleanLineupBrief({ ...brief, description: secret }),
      () => cleanLineupBrief({ ...brief, segments: [{ ...row, script: secret }] }),
      () => proposal({ title: secret }),
      () => segment({ script: secret }),
      () => segment({ topic: secret }),
    ])
      assert.throws(action, (e) => !e.message.includes('PRIVATE'))
    assert.equal(safeLineupText(secret), '')
  }
  for (const value of ['https://example.org/a', 'www.example.com', 'name@example.com', '<i>Private</i>']) {
    assert.throws(() => proposal({ title: value }))
    assert.throws(() => proposal({ description: value }))
    assert.throws(() => segment({ topic: value }))
  }
})

test('both inputs and generated links reject credentials, nested redirects, tokens and local destinations', () => {
  for (const link of [
    'http://example.org',
    'javascript:alert(1)',
    'file:///tmp/demo',
    'data:text/plain,foo',
    '//example.org',
    'https://someone:password@example.org',
    'https://foo@example.org/',
    'https://localhost/a',
    'https://sub.localhost/a',
    'https://printer.local/path',
    'https://intranet/a',
    'https://service.internal',
    'https://10.1.1.9/',
    'https://169.254.169.254/',
    'https://2130706433/',
    'https://[::1]/',
    'https://127.0.0.1.nip.io/',
    'https://example.org:8080/a',
    'https://example.org/a?access_token=x',
    'https://example.org/#id_token=x',
    'https://example.org/?X-Amz-Signature=x',
    'https://example.org/?sessionid=x',
    'https://example.org/?%74oken=x',
    'https://example.org/?%2574oken=x',
    'https://example.org/a?url=https%3A%2F%2F127.0.0.1',
    'https://example.org/a%0d%0ab',
    'https://example.org/?url=//localhost',
  ]) {
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Open', link }] }))
    assert.throws(() => cleanLineupBrief({ ...brief, segments: [{ topic: 'Open', script: 'Check ' + link }] }))
    assert.equal(safeLineupText('Check ' + link), '')
    assert.equal(safeLineupLink(link), '')
    assert.throws(() => segment({ link }))
  }
  assert.throws(() => cleanLineupBrief({ ...brief, notes: 'Try https://example.org/?key=x.' }))
})
