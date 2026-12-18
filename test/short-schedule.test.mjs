import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const mocks = {
  shortHistory: 'export const shortHistory=async c=>c.history()',
  shortMedia: 'export const readShort=path=>Buffer.from(path)',
  youtubeLiveCore: "export const YT_API='https://invalid.example'; export const listUpcomingCalendar=async c=>c.live",
  youtubeShorts:
    'export class ShortUploadError extends Error{};export const uploadShort=async (c,channel,data,bytes,current,save)=>c.upload(save)',
}
const { outputFiles } = await build({
  entryPoints: ['preview/shortSchedule.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  plugins: [
    {
      name: 'fake',
      setup(b) {
        b.onLoad({ filter: /(shortHistory|shortMedia|youtubeLiveCore|youtubeShorts)\.ts$/ }, ({ path }) => ({
          contents: mocks[path.split(/[\\/]/).at(-1).slice(0, -3)],
        }))
      },
    },
  ],
})
const mod = { exports: {} }
new Function('module', 'require', outputFiles[0].text)(mod, createRequire(import.meta.url))
const { nextShortTime, createShortSchedule } = mod.exports
const hour = 3600000
const check = process.platform === 'win32' ? test.skip : test
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'shorts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const client = {
    history: () => [],
    live: [],
    calls: 0,
    upload(save) {
      this.calls++
      save('short_test1')
      return { id: 'short_test1' }
    },
  }
  const db = createShortSchedule(root)
  const run = (input) => db.run(input, client, 'channel', () => {})
  const plan = (title) => ({
    action: 'planShort',
    path: '/test/' + title + '.mp4',
    fields: { title, description: 'Short description', tags: ['AI'] },
  })
  const schedule = ({ id, start }) => ({
    action: 'scheduleShort',
    id,
    start,
    madeForKids: false,
    confirm: 'SCHEDULE_SHORT',
  })
  return { client, run, root, db, plan, schedule }
}

test('random gaps include both endpoints in elapsed time and avoid nearby live events', () => {
  const now = Date.parse('2026-03-28T15:00:00Z')
  assert.equal(new Date(nextShortTime(now, [], [])).getHours(), 18)
  assert.equal(
    nextShortTime(now, [now], [], () => 0),
    now + 18 * hour,
  )
  assert.equal(
    nextShortTime(now, [now], [], (n) => n - 1),
    now + 24 * hour,
  )
  assert.equal(
    nextShortTime(now, [now], [now + 19 * hour], () => 0),
    now + 21 * hour,
  )
  assert.throws(() => nextShortTime(now, [now], [now + 19 * hour, now + 22.5 * hour]), /No open time/)
})
check('local planning is stable, per channel, private and duplicate-safe', async (t) => {
  const { client, run, root, db, plan } = setup(t)
  const a = await run(plan('Oak')),
    b = await run(plan('Bus'))
  const gap = (Date.parse(b.short.start) - Date.parse(a.short.start)) / hour
  assert.ok(gap >= 18 && gap <= 24)
  assert.deepEqual(createShortSchedule(root).local('channel'), [a.short, b.short])
  assert.deepEqual(db.local('other'), [])
  assert.equal('path' in a.short, false)
  assert.equal((await run(plan('Oak'))).existing, true)
  assert.equal(client.calls, 0)
  await run({ ...b.short, action: 'removeShort' })
  assert.deepEqual(db.local('channel'), [a.short])
})
check('rechecks audience, date, current upload and livestream conflicts before transfer', async (t) => {
  const { client, run, plan, schedule, db } = setup(t)
  const { short } = await run(plan('Oak'))
  const input = schedule(short)
  for (const change of [{ madeForKids: null }, { confirm: 'SCHEDULE' }, { start: 'bad' }])
    await assert.rejects(run({ ...input, ...change }), /Review/)
  client.live = [{ scheduledStart: short.start }]
  await assert.rejects(run(input), /too close/)
  client.live = []
  client.history = () => [{ title: 'Another release', start: short.start }]
  await assert.rejects(run(input), /too close/)
  client.history = () => {
    throw Error()
  }
  await assert.rejects(run(input), /verify/)
  assert.equal(client.calls, 0)
  client.history = () => []
  assert.equal((await run(input)).short.status, 'scheduled')
  await assert.rejects(run(input), /Review/)
  assert.equal(client.calls, 1)
  client.token = async () => 'mock'
  client.fetch = async () =>
    Response.json({
      items: [
        {
          id: 'short_test1',
          snippet: { channelId: 'channel', publishedAt: new Date().toISOString() },
          status: { uploadStatus: 'processed', privacyStatus: 'public' },
        },
      ],
    })
  assert.equal((await db.list('channel', client, () => {}))[0].status, 'published')
})
check('ambiguous writes require review even after restarting', async (t) => {
  const { client, run, root, plan, schedule } = setup(t)
  const { short } = await run(plan('Oak'))
  client.upload = () => {
    throw Error()
  }
  await assert.rejects(run(schedule(short)), /Studio/)
  assert.equal(createShortSchedule(root).local('channel')[0].status, 'review')
  await assert.rejects(run(schedule(short)), /Review/)
})
