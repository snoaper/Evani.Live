import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bundle = fs.mkdtempSync(join(tmpdir(), 'evani-calendar-module-'))
const outfile = join(bundle, 'store.cjs')
await build({ entryPoints: ['preview/calendarStore.ts'], bundle: true, platform: 'node', outfile })
const { createCalendarStore, CalendarStoreError } = createRequire(import.meta.url)(outfile)
fs.rmSync(bundle, { recursive: true, force: true })

const fields = {
  title: 'An afternoon in København 🎮',
  description: 'Line one\nLine two',
  start: '2028-07-14T14:00:00.000Z',
  privacy: 'private',
  madeForKids: null,
}
function fixture(t) {
  const temp = fs.mkdtempSync(join(tmpdir(), 'evani-calendar-test-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'Calendar')
  const path = join(root, 'drafts.json')
  const open = () => createCalendarStore(root)
  return { root, path, open, store: open() }
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
function reject(action) {
  assert.throws(action, (error) => {
    assert(error instanceof CalendarStoreError)
    assert.doesNotMatch(error.message, /evani-calendar-test-|DO_NOT_DISPLAY|EACCES|invalid JSON|ENOENT|SyntaxError/)
    return true
  })
}

test('stream drafts persist under private permissions and contain only calendar fields', (t) => {
  const { root, path, open, store } = fixture(t)
  assert.deepEqual(store.list(), [])
  const socket = join(root, 'calendar.sock')
  fs.writeFileSync(socket, 'unrelated')
  const saved = store.save({ ...fields, watchUrl: 'DO_NOT_DISPLAY', extra: { token: 'DO_NOT_DISPLAY' } })
  assert.match(saved.id, uuid)
  assert.match(saved.version, uuid)
  assert.notEqual(saved.id, saved.version)
  assert.deepEqual(saved, { ...fields, id: saved.id, version: saved.version })
  assert.doesNotMatch(fs.readFileSync(path, 'utf8'), /DO_NOT_DISPLAY/)
  if (process.getuid) {
    assert.equal(fs.statSync(root).mode & 0o777, 0o700)
    assert.equal(fs.statSync(path).mode & 0o777, 0o600)
  }
  const b = store.save({ ...fields, privacy: 'public', madeForKids: true })
  const c = store.save({ ...fields, privacy: 'unlisted', madeForKids: false })
  const drafts = open().list()
  assert.deepEqual(drafts, [saved, b, c])
  drafts[0].title = 'unsaved edit'
  assert.deepEqual(open().get(saved.id, saved.version), saved)
  open().remove(saved.id, saved.version)
  assert.deepEqual(store.list(), [b, c])
  assert.deepEqual(fs.readdirSync(root).sort(), ['calendar.sock', 'drafts.json'])
  assert.equal(fs.readFileSync(socket, 'utf8'), 'unrelated')
})

test('draft pictures are private, versioned separately, rolled back on failure, and removed with the draft', (t) => {
  const { root, path, open, store } = fixture(t)
  const picture = Buffer.from('mock picture')
  reject(() => store.save(fields, undefined, undefined, Buffer.alloc(2 * 1024 * 1024 + 1)))
  const first = store.save(fields, undefined, undefined, picture)
  const sidecar = (d) => join(root, d.id + '-' + d.version + '.jpg')
  assert.equal(first.hasThumbnail, true)
  assert.deepEqual(open().get(first.id, first.version), first)
  assert.deepEqual(open().thumbnail(first.id, first.version), picture)
  assert.doesNotMatch(fs.readFileSync(path, 'utf8'), /mock picture|hasThumbnail|\.jpg/)
  if (process.getuid) assert.equal(fs.statSync(sidecar(first)).mode & 0o777, 0o600)
  const fail = t.mock.method(fs, 'renameSync', () => {
    throw Error('EACCES')
  })
  reject(() => store.save(fields, first.id, first.version, Buffer.from('lost write')))
  fail.mock.restore()
  assert.deepEqual(open().thumbnail(first.id, first.version), picture)
  assert.equal(fs.readdirSync(root).length, 2)
  const update = store.save(fields, first.id, first.version, Buffer.from('updated picture'))
  assert.equal(fs.existsSync(sidecar(first)), false)
  assert.equal(store.thumbnail(update.id, update.version).toString(), 'updated picture')
  store.remove(update.id, update.version)
  assert.deepEqual(fs.readdirSync(root), ['drafts.json'])
})

test('a linked draft picture cannot read from outside the calendar', { skip: process.platform === 'win32' }, (t) => {
  const { root, store } = fixture(t)
  const { id, version } = store.save(fields)
  const source = join(root, '..', 'other.jpg')
  fs.writeFileSync(source, 'other')
  const dest = join(root, id + '-' + version + '.jpg')
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(source, dest)
    reject(() => store.thumbnail(id, version))
    reject(() => store.save(fields, id, version))
    fs.unlinkSync(dest)
  }
})

test('two windows cannot apply outdated changes or reuse a deleted draft', (t) => {
  const { open, store: a } = fixture(t)
  const b = open()
  const original = a.save(fields)
  const other = b.save({ ...fields, title: 'Next week' })
  const edited = b.save({ ...fields, privacy: 'unlisted' }, original.id, original.version)
  assert.equal(edited.id, original.id)
  assert.notEqual(edited.version, original.version)
  reject(() => a.get(original.id, original.version))
  reject(() => a.remove(original.id, original.version))
  reject(() => a.save(fields, original.id, original.version))
  reject(() => a.save(fields, other.id, edited.version))
  assert.deepEqual(a.list(), [edited, other])
  a.remove(edited.id, edited.version)
  reject(() => b.get(edited.id, edited.version))
  reject(() => b.save(fields, edited.id, edited.version))
  assert.deepEqual(b.list(), [other])
})

test('partial, malformed and unknown identities cannot become new drafts or mutate existing ones', (t) => {
  const { store, path } = fixture(t)
  const { id, version } = store.save(fields)
  const before = fs.readFileSync(path)
  reject(() => store.get())
  reject(() => store.remove())
  for (const [a, b] of [
    [id, undefined],
    [undefined, version],
    [null, null],
    ['', ''],
    ['../../outside', version],
    [id, 42],
    [{ id }, version],
    [randomUUID(), randomUUID()],
  ]) {
    reject(() => store.get(a, b))
    reject(() => store.save(fields, a, b))
    reject(() => store.remove(a, b))
  }
  for (const patch of [
    { title: null },
    { description: false },
    { start: [] },
    { privacy: 'unknown' },
    { madeForKids: 'yes' },
    { madeForKids: undefined },
  ])
    reject(() => store.save({ ...fields, ...patch }))
  assert.deepEqual(fs.readFileSync(path), before)
})

test('damaged files are never silently emptied, repaired or overwritten', (t) => {
  const { store, path, open } = fixture(t)
  const draft = store.save(fields)
  const before = fs.readFileSync(path)
  const file = JSON.parse(before.toString())
  const invalidUtf8 = Buffer.from(before)
  invalidUtf8[invalidUtf8.indexOf('afternoon')] = 0xff
  const damaged = [
    '',
    '{DO_NOT_DISPLAY',
    'null',
    '[]',
    invalidUtf8,
    JSON.stringify({ ...file, v: 99 }),
    JSON.stringify({ ...file, drafts: [draft, draft] }),
    ...[
      { id: 'invalid' },
      { version: '' },
      { title: 42 },
      { start: undefined },
      { privacy: 'unknown' },
      { madeForKids: 1 },
      { unexpected: true },
    ].map((patch) => JSON.stringify({ ...file, drafts: [{ ...draft, ...patch }] })),
  ]
  for (const raw of damaged) {
    fs.writeFileSync(path, raw)
    const b = open()
    reject(() => b.list())
    reject(() => b.get(draft.id, draft.version))
    reject(() => b.save(fields))
    reject(() => b.remove(draft.id, draft.version))
    assert.deepEqual(fs.readFileSync(path), Buffer.from(raw))
  }
  fs.writeFileSync(path, before)
  assert.deepEqual(open().list(), [draft])
})

test('the 200 draft limit leaves space for editing or removing existing drafts', (t) => {
  const { store } = fixture(t)
  const first = store.save(fields)
  for (let i = 1; i < 200; i++) store.save({ ...fields, title: 'Show ' + i })
  reject(() => store.save(fields))
  const updated = store.save({ ...fields, title: 'Revised' }, first.id, first.version)
  store.remove(updated.id, updated.version)
  store.save(fields)
  assert.equal(store.list().length, 200)
})

test('a failed atomic rename preserves the original and clears only this operation’s temporary file', (t) => {
  const { root, path, store } = fixture(t)
  const first = store.save(fields)
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path) throw Error('EACCES DO_NOT_DISPLAY ' + from)
    return rename(from, to)
  })
  reject(() => store.remove(first.id, first.version))
  assert.deepEqual(store.list(), [first])
  assert.deepEqual(fs.readdirSync(root), ['drafts.json'])
})

test('a competing edit during the disk flush survives unchanged', (t) => {
  const { root, path, store } = fixture(t)
  const original = store.save(fields)
  const competing = { ...original, title: 'Another window', version: randomUUID() }
  const sync = fs.fsyncSync
  t.mock.method(fs, 'fsyncSync', (fd) => {
    sync(fd)
    fs.writeFileSync(path, JSON.stringify({ v: 1, drafts: [competing] }))
  })
  reject(() => store.save(fields, original.id, original.version))
  assert.deepEqual(store.list(), [competing])
  assert.deepEqual(fs.readdirSync(root), ['drafts.json'])
})

test(
  'a linked document cannot redirect reads or writes outside the calendar',
  { skip: process.platform === 'win32' },
  (t) => {
    const { root, path, store } = fixture(t)
    store.save(fields)
    const outside = join(root, '..', 'other.json')
    fs.renameSync(path, outside)
    const original = fs.readFileSync(outside)
    for (const link of [fs.symlinkSync, fs.linkSync]) {
      link(outside, path)
      reject(() => store.list())
      reject(() => store.save(fields))
      assert.deepEqual(fs.readFileSync(outside), original)
      fs.unlinkSync(path)
    }
  },
)
