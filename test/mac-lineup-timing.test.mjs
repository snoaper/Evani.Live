import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['preview/showPlan.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  external: ['react'],
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'require', code)(mod, createRequire(import.meta.url))
const { compileLineup, readSegments, reorder, segmentTimes, storeSegments } = mod.exports

const rows = (...durations) =>
  durations.map((minutes, i) => ({
    topic: 'Topic ' + i,
    script: 'Script ' + i,
    target: 'studio',
    link: '',
    ...(minutes !== undefined && { minutes }),
  }))

test('segment durations move with their scripts, persist privately and remain optional for old plans', () => {
  const { agenda, segments } = compileLineup(reorder(rows(1, undefined, 720), 2, 0))
  assert.deepEqual(
    segments.map((s) => s.minutes),
    [720, 1, undefined],
  )
  assert.equal(segments[0].script, 'Script 2')
  assert.ok(!Object.hasOwn(segments[2], 'minutes'))
  assert.ok(!Object.hasOwn(agenda, 'minutes'))
  const saved = storeSegments(agenda, segments)
  assert.deepEqual(readSegments(saved, agenda), segments)
  const changed = { ...agenda, topics: [...agenda.topics].reverse() }
  assert.ok(readSegments(saved, changed).every((s) => !Object.hasOwn(s, 'minutes')))
})

test('only whole minutes in range can be saved or restored', () => {
  const { agenda, segments } = compileLineup(rows(10, 20))
  for (const invalid of [-1, 0, 0.5, 720.1, 721, NaN, Infinity, '10', null, false]) {
    assert.throws(() => compileLineup(rows(10, invalid)), /Segment 2.*minutes/)
    const object = JSON.parse(storeSegments(agenda, segments))
    object.segments[1].minutes = invalid
    const saved = storeSegments(agenda, object.segments)
    assert.ok(!Object.hasOwn(JSON.parse(saved).segments[1], 'minutes'))
    const restored = readSegments(JSON.stringify(object), agenda)
    assert.equal(restored[0].minutes, 10)
    assert.deepEqual(restored[1], { target: 'studio', script: 'Script 1' })
  }
})

test('an unscheduled lineup retains its runtime, and only unknown durations interrupt later times', () => {
  for (const start of [undefined, '', 'not a date', '13:00']) {
    assert.deepEqual(segmentTimes(rows(12, 8), start), { labels: ['', ''], total: 20 })
  }
  assert.deepEqual(segmentTimes(rows(12, undefined, 20, 10), '2026-12-01T10:00'), {
    labels: ['10:00', '10:12', '', ''],
    total: 0,
  })
  assert.deepEqual(segmentTimes(rows(10, 20, undefined), '2026-12-01T10:00'), {
    labels: ['10:00', '10:10', '10:30'],
    total: 0,
  })
  assert.deepEqual(segmentTimes([], ''), { labels: [], total: 0 })
})

test('local 24-hour labels include calendar day offsets across the year boundary', () => {
  assert.deepEqual(segmentTimes(rows(90, 720, 720, 1), '2026-12-31T23:30'), {
    labels: ['23:30', '01:00 +1d', '13:00 +1d', '01:00 +2d'],
    total: 1531,
  })
})

test('elapsed minutes cross both DST transitions without introducing a phantom day', (t) => {
  const old = process.env.TZ
  process.env.TZ = 'Europe/London'
  t.after(() => {
    if (old === undefined) delete process.env.TZ
    else process.env.TZ = old
  })
  assert.deepEqual(segmentTimes(rows(20, 660, 660, 10), '2026-03-29T00:50:00Z'), {
    labels: ['00:50', '02:10', '13:10', '00:10 +1d'],
    total: 1350,
  })
  assert.deepEqual(segmentTimes(rows(20, 10), '2026-10-25T01:50:00+01:00'), {
    labels: ['01:50', '01:10'],
    total: 30,
  })
  assert.deepEqual(segmentTimes(rows(720, 720, 30, 10), '2026-10-25T00:30:00+01:00'), {
    labels: ['00:30', '11:30', '23:30', '00:00 +1d'],
    total: 1480,
  })
})
