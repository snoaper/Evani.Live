import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const script = buildSync({
  entryPoints: ['preview/planVoice.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['react'],
}).outputFiles[0].text
const draft = 'dc08971e-cf89-4593-b87e-9dcf9d3e2e49'
const event = 'ABC_video01'
const channel = 'UC-First'
const topicsKey = (id) => 'evani-agenda-v1:' + id
const lineupKey = (id, owner) => 'evani-lineup-v1:' + JSON.stringify([owner, topicsKey(id)])
const agenda = {
  topics: ['Intro', 'Challenge', 'Wrap'],
  links: ['', 'https://game.example/one', ''],
  done: [false, false, false],
  current: 0,
}
const rows = [
  { target: 'camera', script: 'Private opening', minutes: 2 },
  { target: 'link', script: 'Private game script', minutes: 45 },
  { target: 'studio', script: 'Private close', minutes: 5 },
]

function fixture() {
  const data = new Map()
  let writes = 0,
    fail = 0
  function modify() {
    if (++writes === fail) throw Error('Storage full')
  }
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem(key, value) {
      modify()
      data.set(key, value)
    },
    removeItem(key) {
      modify()
      data.delete(key)
    },
  }
  const module = { exports: {} }
  new Function('module', 'require', 'localStorage', 'fetch', script)(module, require, storage, () =>
    assert.fail('Private lineup made a network request'),
  )
  return {
    ...module.exports,
    data,
    storage,
    failAt(n) {
      fail = writes + n
    },
    writes: () => writes,
  }
}

test('calendar storage matches live keys and saves only durable shot intent for a selected screen', () => {
  const f = fixture()
  f.savePrivateLineup('studio', channel, agenda, [rows[0], rows[1], { ...rows[2], target: 'mac:123' }])
  assert.deepEqual(JSON.parse(f.data.get(topicsKey('studio'))), agenda.topics)
  assert.deepEqual(JSON.parse(f.data.get(topicsKey('studio') + ':links')), {
    topics: agenda.topics,
    links: agenda.links,
  })
  assert.deepEqual(JSON.parse(f.data.get(lineupKey('studio', channel))), {
    order: [agenda.topics, agenda.links],
    segments: [rows[0], rows[1], { ...rows[2], target: 'choose' }],
  })
  assert.doesNotMatch(JSON.stringify([...f.data]), /mac:123/)
  assert.equal(f.agendaText('studio'), 'Intro\nChallenge\nWrap')
  assert.deepEqual(
    f.readPrivateLineup('studio', 'UC-Second').segments.map((row) => row.script),
    ['', '', ''],
  )
  assert.deepEqual(f.readPrivateLineup('studio', channel).segments[2], { ...rows[2], target: 'choose' })
})

test('scheduling copies complete private draft data into the event channel and deletes the local draft', () => {
  const f = fixture()
  f.savePrivateLineup(draft, '', agenda, rows)
  f.moveAgenda(draft, event, channel)
  assert.deepEqual(f.readPrivateLineup(event, channel), { agenda, segments: rows })
  assert.deepEqual(f.readPrivateLineup(draft, '').segments, [])
  assert.deepEqual(
    [...f.data.keys()].sort(),
    [topicsKey(event), topicsKey(event) + ':links', lineupKey(event, channel)].sort(),
  )
  assert.equal(f.agendaText(event), 'Intro\nChallenge\nWrap')
  const count = f.writes()
  f.moveAgenda(draft, event, channel)
  assert.equal(f.writes(), count)
  assert.deepEqual(f.readPrivateLineup(event, channel).segments, rows)
})

test('plain draft editing preserves repeat topics in order, and disassociates deleted scripts and links', () => {
  const f = fixture()
  const repeated = {
    ...agenda,
    topics: ['Quiz', 'Update', 'Quiz'],
    links: ['https://game.example/one', '', 'https://game.example/two'],
  }
  const lines = [
    { ...rows[0], target: 'link' },
    { ...rows[1], target: 'camera' },
    { ...rows[2], target: 'link' },
  ]
  f.savePrivateLineup(draft, '', repeated, lines)
  const count = f.writes()
  f.storeAgenda(draft, ['Quiz', '  Update   ', 'Quiz'])
  assert.equal(f.writes(), count)
  f.storeAgenda(draft, ['Update', 'Quiz', 'New item', 'Quiz'])
  const { agenda: next, segments } = f.readPrivateLineup(draft, '')
  assert.deepEqual(next.links, ['', repeated.links[0], '', repeated.links[2]])
  assert.deepEqual(segments, [lines[1], lines[0], { target: 'studio', script: '' }, lines[2]])
  f.storeAgenda(draft, ['Update'])
  assert.deepEqual(f.readPrivateLineup(draft, '').segments, [lines[1]])
  assert.equal(f.data.has(topicsKey(draft) + ':links'), false)
  f.storeAgenda(draft, [])
  assert.deepEqual(f.readPrivateLineup(draft, '').segments, [])
  assert.equal(f.data.has(lineupKey(draft, '')), false)
})

test('legacy topics without a lineup migrate and explicit deletion removes only the local draft', () => {
  const f = fixture()
  f.data.set(topicsKey(draft), JSON.stringify(['Hello']))
  f.moveAgenda(draft, event, channel)
  assert.deepEqual(f.readPrivateLineup(event, channel).segments, [{ target: 'studio', script: '' }])
  f.savePrivateLineup(draft, '', agenda, rows)
  f.moveAgenda(draft, undefined, channel)
  assert.equal(f.agendaText(draft), '')
  assert.equal(f.data.has(lineupKey(draft, '')), false)
  assert.equal(f.data.has(topicsKey(draft) + ':links'), false)
  assert.equal(f.agendaText(event), 'Hello')
})

test('quota failures at each destination write restore the previous event and keep the draft intact', () => {
  for (const fail of [1, 2, 3]) {
    for (const existing of [false, true]) {
      const f = fixture()
      f.savePrivateLineup(draft, '', agenda, rows)
      if (existing) f.savePrivateLineup(event, channel, { ...agenda, topics: ['Older', 'Existing', 'Agenda'] }, rows)
      const before = new Map(f.data)
      f.failAt(fail)
      assert.throws(() => f.moveAgenda(draft, event, channel), /Storage full/)
      assert.deepEqual(f.data, before)
      assert.deepEqual(f.readPrivateLineup(draft, ''), { agenda, segments: rows })
    }
  }
})

test('cleanup failure preserves a complete new event and restores the local draft', () => {
  const f = fixture()
  f.savePrivateLineup(draft, '', agenda, rows)
  f.failAt(6)
  assert.throws(() => f.moveAgenda(draft, event, channel), /Storage full/)
  for (const [id, owner] of [
    [event, channel],
    [draft, ''],
  ])
    assert.deepEqual(f.readPrivateLineup(id, owner), { agenda, segments: rows })
})

test('invalid scripts and mismatched counts do not overwrite a saved lineup and stale order never rebinds scripts', () => {
  const f = fixture()
  f.savePrivateLineup(draft, '', agenda, rows)
  assert.throws(() => f.savePrivateLineup(draft, '', agenda, rows.slice(1)))
  assert.throws(() =>
    f.savePrivateLineup(draft, '', agenda, [
      { target: 'camera', script: 'password=synthetic-secret' },
      ...rows.slice(1),
    ]),
  )
  assert.deepEqual(f.readPrivateLineup(draft, ''), { agenda, segments: rows })
  f.data.set(topicsKey(draft), JSON.stringify(['Only new topic']))
  assert.deepEqual(f.readPrivateLineup(draft, '').segments, [{ target: 'studio', script: '' }])
  assert.equal(f.readPrivateLineup(draft, '').agenda.links, undefined)
  f.storage.getItem = () => {
    throw Error('Storage unavailable')
  }
  assert.deepEqual(f.readPrivateLineup(draft, '').segments, [])
  assert.throws(() => f.moveAgenda(draft, event, channel), /Storage unavailable/)
})
