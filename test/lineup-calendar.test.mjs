import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['preview/lineupCalendar.ts'],
  platform: 'node',
  bundle: true,
  format: 'cjs',
  write: false,
}).outputFiles[0].text

// Freeze the clock just before midnight in the test runner's local zone.
class Clock extends Date {
  static now() {
    return new Date(2036, 11, 31, 23, 45).getTime()
  }
  constructor(...args) {
    super(...(args.length ? args : [Clock.now()]))
  }
}
const mod = { exports: {} }
new Function('module', 'Date', code)(mod, Clock)
const { initialStream, startOf, bookingRequest, writeBooking } = mod.exports

const day = '2037-01-03'
const listing = {
  title: 'The microphone test',
  description: 'Which sounds better?',
  privacy: 'unlisted',
  madeForKids: false,
}
const fields = { ...listing, start: new Date(2037, 0, 3, 17, 15).toISOString() }
const form = { ...listing, day, time: '17:15', extras: false }
const draft = { ...fields, id: 'draft-id', version: 'draft-v1' }
const event = { ...fields, id: 'event-id', version: 'event-v1', watchUrl: 'https://example.test/watch' }
const studio = {
  title: 'Current show',
  description: 'Current description',
  visibility: 'public',
  tags: 'sound, studio',
  categoryId: '28',
  thumbnail: 'studio-art',
}
const context = { channelName: 'Channel', channelId: 'channel-id', accountRevision: 'account-v1', studio }
const snapshot = {
  channel: context.channelName,
  accountRevision: context.accountRevision,
  drafts: [draft],
  events: [event],
}
const online = { fields, confirm: 'SCHEDULE', accountRevision: context.accountRevision }
const list = { action: 'list' }

// A finite response queue also catches unexpected refreshes and retries.
function transport(...responses) {
  const calls = []
  async function send(input) {
    calls.push(structuredClone(input))
    assert.ok(responses.length, 'unexpected calendar request')
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response
  }
  return { calls, send }
}

test('a calendar day starts a blank private listing, independent of the selected studio event', () => {
  const blank = { day, time: '18:00', title: '', description: '', privacy: 'private', madeForKids: null, extras: false }
  assert.deepEqual(initialStream({ ...context, selected: event }, { day }), blank)
  assert.deepEqual(initialStream(context, { day: '2036-12-31' }), { ...blank, day: '2037-01-01', time: '00:00' })
  assert.deepEqual(initialStream(context), {
    ...blank,
    day: '',
    time: '',
    title: studio.title,
    description: studio.description,
  })
})

test('draft and event edits preserve the original instant until a local day or time changes', () => {
  const original = new Date(2037, 0, 3, 17, 15, 44, 500).toISOString()
  const item = { ...draft, start: original }
  const editing = initialStream(
    { ...context, selected: { ...event, title: 'Unrelated show' } },
    { day: '2037-01-04', item },
  )
  assert.equal(editing.day, day)
  assert.equal(editing.time, '17:15')
  assert.equal(editing.title, draft.title)
  assert.equal(startOf(editing, item), original)
  assert.equal(startOf({ ...editing, time: '17:30' }, item), new Date(2037, 0, 3, 17, 30).toISOString())
  assert.deepEqual(initialStream({ ...context, selected: event }), editing)
  for (const invalid of [{ day: '' }, { day: '0999-12-31' }, { day: '2037-02-29' }, { time: '' }, { time: '24:00' }]) {
    assert.equal(startOf({ ...editing, ...invalid }), '')
    assert.throws(() => bookingRequest({ ...editing, ...invalid }, item, false, context), /valid date/)
  }
})

test('offline drafts save only reviewed listing fields and never copy studio or rehearsal data', async () => {
  const offline = { studio }
  const privateData = { script: 'private script', rows: [{ sourceId: 'screen-name' }], elapsed: 123 }
  const edited = {
    ...form,
    ...privateData,
    title: '  ' + fields.title,
    description: fields.description + '  ',
    extras: true,
  }
  assert.deepEqual(bookingRequest(edited, undefined, false, offline), { action: 'save', fields })
  const input = bookingRequest(edited, { ...draft, ...privateData }, false, offline, 'draft-art')
  assert.deepEqual(input, { action: 'save', fields, id: draft.id, version: draft.version })
  const saved = { ...draft, version: 'draft-v2' }
  const fake = transport({ draft: saved })
  const result = await writeBooking(input, fake.send)
  assert.deepEqual(fake.calls, [input])
  assert.deepEqual(result.item, saved)
  assert.match(result.message, /saved on this Mac/)
  const incomplete = { ...form, day: '2035-09-10', madeForKids: null }
  assert.equal(bookingRequest(incomplete, undefined, false, offline).fields.madeForKids, null)
})

test('YouTube review requires a connected account, future start, audience and safe listing', () => {
  for (const key of ['channelId', 'channelName', 'accountRevision'])
    assert.throws(() => bookingRequest(form, undefined, true, { ...context, [key]: '' }), /Connect YouTube/)
  for (const [invalid, error] of [
    [{ day: '2036-12-31', time: '23:45' }, /future/],
    [{ madeForKids: null }, /audience/],
    [{ title: ' ' }, /title/],
    [{ title: 'x'.repeat(101) }, /100 characters/],
    [{ description: 'é'.repeat(2501) }, /5,000/],
    [{ title: 'token=sample-value' }, /credentials/],
    [{ description: 'password=sample-value' }, /credentials/],
  ])
    assert.throws(() => bookingRequest({ ...form, ...invalid }, undefined, true, context), error)
  for (const [tags, problem] of [
    ['#sound', /hashtags/],
    ['token=sample-value', /credentials/],
  ]) {
    const badTags = { ...context, studio: { ...studio, tags } }
    assert.throws(() => bookingRequest({ ...form, extras: true }, undefined, true, badTags), problem)
    assert.deepEqual(bookingRequest(form, undefined, true, badTags), { ...online, action: 'create' })
  }
})

test('the reviewed draft thumbnail takes priority and only opted-in studio extras travel with a create', () => {
  const attached = { ...draft, hasThumbnail: true }
  const include = { ...form, extras: true }
  const input = { ...online, action: 'create', id: draft.id, version: draft.version }
  const extras = { tags: studio.tags, categoryId: studio.categoryId, thumbnail: studio.thumbnail }
  assert.throws(() => bookingRequest(include, attached, true, context), /draft thumbnail/)
  assert.deepEqual(bookingRequest(include, draft, true, context), { ...input, extras })
  assert.deepEqual(bookingRequest(form, attached, true, context, 'draft-art'), {
    ...input,
    extras: { tags: '', categoryId: '', thumbnail: 'draft-art' },
  })
  assert.deepEqual(bookingRequest(include, attached, true, context, 'draft-art'), {
    ...input,
    extras: { ...extras, thumbnail: 'draft-art' },
  })
})

test('the reviewed create checks the account and draft version and returns the event even with an artwork warning', async () => {
  const privateData = { script: 'private script', rows: [{ sourceId: 'private screen' }], elapsed: 123 }
  const input = bookingRequest({ ...form, ...privateData }, { ...draft, ...privateData }, true, context)
  const warning = 'Check the thumbnail in YouTube Studio.'
  const fake = transport({ snapshot }, { event, warning })
  const result = await writeBooking(input, fake.send)
  assert.deepEqual(fake.calls, [list, { ...online, action: 'create', id: draft.id, version: draft.version }])
  assert.deepEqual(result.item, event)
  assert.ok(result.message.includes(warning))
})

test('event edits preserve the audience and cannot publish studio extras, create a duplicate, or edit instant streams', async () => {
  assert.throws(() => bookingRequest(form, event, false, context), /Review/)
  assert.throws(() => bookingRequest(form, { ...event, instant: true }, true, context), /YouTube Studio/)
  assert.throws(() => bookingRequest({ ...form, madeForKids: true }, event, true, context), /audience/)
  const title = 'Updated mic comparison'
  const input = bookingRequest({ ...form, title, extras: true }, event, true, context, 'unused')
  const updated = { ...event, title, version: 'event-v2' }
  const fake = transport({ snapshot }, { event: updated })
  const result = await writeBooking(input, fake.send)
  assert.deepEqual(fake.calls, [
    list,
    { ...online, action: 'update', fields: { ...fields, title }, id: event.id, version: event.version },
  ])
  assert.deepEqual(result.item, updated)
  assert.match(result.message, /Updated on YouTube/)
})

test('missing or stale account and uncertain listing snapshots stop before any write', async () => {
  for (const item of [undefined, draft, event]) {
    const input = bookingRequest(form, item, true, context)
    for (const response of [
      { error: 'Could not refresh' },
      { snapshot: { ...snapshot, channel: '' } },
      { snapshot: { ...snapshot, warning: 'Incomplete event list' } },
      { snapshot: { ...snapshot, accountRevision: 'reconnected' } },
    ]) {
      const fake = transport(response)
      await assert.rejects(writeBooking(input, fake.send), /Refresh Schedules/)
      assert.deepEqual(fake.calls, [list])
    }
  }
})

test('a changed, deleted or wrong-kind item never falls back to a new booking', async () => {
  for (const [item, collection] of [
    [draft, 'drafts'],
    [event, 'events'],
  ]) {
    const input = bookingRequest(form, item, true, context)
    for (const items of [[], [{ ...item, version: 'newer' }], [{ ...item, id: 'other' }]]) {
      const wrong = collection === 'drafts' ? 'events' : 'drafts'
      const fake = transport({ snapshot: { ...snapshot, [collection]: items, [wrong]: [item] } })
      await assert.rejects(writeBooking(input, fake.send), /stream changed/)
      assert.deepEqual(fake.calls, [list])
    }
  }
})

test('an uncertain result never triggers a duplicate create or update', async () => {
  for (const item of [undefined, draft, event]) {
    const input = bookingRequest(form, item, true, context)
    for (const response of [Error('Connection lost'), { error: 'Check Schedules' }, { draft }]) {
      const fake = transport({ snapshot }, response)
      await assert.rejects(writeBooking(input, fake.send), {
        message: response.error || 'Could not confirm the change. Check Schedules before trying again.',
      })
      assert.deepEqual(fake.calls, [list, input])
    }
  }
  const fake = transport()
  await assert.rejects(writeBooking({ action: 'remove' }, fake.send), /Unknown scheduling action/)
  assert.deepEqual(fake.calls, [])
})
