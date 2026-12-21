import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Render the real panel and retain its button handlers. No browser, device,
// network service or broadcast is involved in a click.
async function loadReview() {
  const dir = mkdtempSync(join(tmpdir(), 'evani-scheduled-review-'))
  const outfile = join(dir, 'review.cjs')
  try {
    await build({
      bundle: true,
      platform: 'node',
      outfile,
      loader: { '.css': 'empty' },
      tsconfigRaw: { compilerOptions: { jsx: 'react' } },
      jsxFactory: 'capture',
      jsxFragment: 'capture.Fragment',
      banner: { js: 'let capture' },
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import React from 'react'
          import { renderToStaticMarkup } from 'react-dom/server'
          import { Review } from './preview/Review'
          export { studioEvents } from './preview/Discovery'
          export function render(props) {
            const controls = []
            capture = (...args) => {
              const element = React.createElement(...args)
              if (element.type === 'button' || element.type === 'input') controls.push(element.props)
              return element
            }
            capture.Fragment = React.Fragment
            const html = renderToStaticMarkup(React.createElement(Review, props))
            return { html, controls }
          }
        `,
      },
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { render, studioEvents } = await loadReview()

const event = Object.freeze({
  id: 'example1234',
  version: 'example revision',
  watchUrl: 'https://www.youtube.com/watch?v=example1234',
  start: '2031-02-20T19:00:00.000Z',
  title: 'The final hour',
  description: 'Live development\nA & B',
  madeForKids: false,
  privacy: 'unlisted',
  latency: 'normal',
  dvr: false,
  canUse: true,
  autoStart: true,
})

function fixture(patch = {}) {
  const calls = []
  const { html, controls } = render({
    scheduled: event,
    channel: 'Test channel',
    original: { title: 'Unrelated draft', description: 'Another project', tags: ['draft'] },
    thumbnail: 'draft.png',
    localWriter: true,
    intro: { enabled: true, id: 'intro', name: 'Intro.mp4', duration: 10 },
    source: 'Test picture',
    quality: '1080p',
    privacy: 'private',
    audience: 'general',
    latency: 'ultraLow',
    startWithPoll: true,
    mic: true,
    micLevel: 0.6,
    desktop: true,
    desktopLevel: 0.4,
    camera: false,
    busy: false,
    starting: false,
    onGoLive: (...args) => calls.push(['go live', ...args]),
    onDetach: () => calls.push(['detach']),
    onRecord: () => calls.push(['record']),
    ...patch,
  })
  return {
    html,
    calls,
    live: controls.find((c) => c.className?.startsWith('ev-go-live')),
    poll: controls.find((c) => c['aria-label'] === 'Start stream with poll'),
    detach: controls.find((c) => c.children === 'Use a new stream instead'),
    record: controls.find((c) => c.children === 'Start local recording'),
    refresh: controls.find((c) => c.children === 'Refresh event'),
    find: controls.find((c) => c.children === 'Find stream'),
  }
}

test('scheduled review shows the original event, independent of the draft, writer and output defaults', () => {
  const { html, calls, poll, live } = fixture()
  assert.match(html, /Scheduled YouTube event/)
  assert.match(html, /ID · example1234/)
  assert.match(html, /<time dateTime="2031-02-20T19:00:00.000Z"[^>]*>[^<]+<\/time>/i)
  assert.match(html, /The final hour/)
  assert.match(html, /Live development\nA &amp; B/)
  assert.match(html, /Normal latency · DVR off/)
  assert.match(html, /data-privacy="unlisted">Unlisted/)
  assert.match(html, /Not made for kids/)
  assert.match(html, /Play intro first · 0:10/)
  assert.match(html, /review-mic/)
  assert.match(html, /review-desktop/)
  assert.doesNotMatch(html, /Auto SEO|Unrelated draft|draft\.png|edit stream details|<select|Ultra-low|DVR on/i)
  assert.equal(poll.checked, true)
  assert.equal(live.disabled, false)
  assert.deepEqual(calls, [])
  live.onClick()
  assert.deepEqual(calls, [['go live', { title: event.title, description: event.description, tags: [] }, true]])
})

test('review warns when YouTube can close an event during an encoder interruption', () => {
  const { html, live } = fixture({ scheduled: { ...event, autoStop: true } })
  assert.match(html, /Turn off Auto-stop/)
  assert.match(html, /https:\/\/studio\.youtube\.com\/video\/example1234\/livestreaming/)
  assert.equal(live.disabled, false)
  assert.doesNotMatch(fixture({ scheduled: { ...event, autoStop: false } }).html, /Turn off Auto-stop/)
})

test('detaching and local recording stay separate from the human Go live action', () => {
  const { detach, calls, record } = fixture()
  detach.onClick()
  assert.deepEqual(calls, [['detach']])
  record.onClick()
  assert.deepEqual(calls, [['detach'], ['record']])
  const offline = fixture({ channel: '' })
  assert.equal(offline.live, undefined)
  assert.match(offline.html, /Connect YouTube/)
  assert.ok(offline.detach)
})

test('event audience controls polls and unavailable settings do not inherit studio values', () => {
  const { html, poll, live, calls } = fixture({
    scheduled: { ...event, madeForKids: true, privacy: 'public', latency: null, dvr: null },
    intro: null,
  })
  assert.match(html, /Latency unknown · DVR unknown/)
  assert.match(html, /data-privacy="public">Public/)
  assert.equal(poll.disabled, true)
  assert.equal(poll.checked, false)
  live.onClick()
  assert.equal(calls[0][2], false)
})

test('busy, missing intro or unavailable event cannot start a broadcast', () => {
  for (const patch of [
    { busy: true },
    { intro: undefined },
    { intro: { enabled: true, unavailable: true } },
    { scheduled: { ...event, canUse: false } },
    { scheduled: { ...event, autoStart: false } },
    { scheduled: { ...event, madeForKids: null } },
    { scheduled: { ...event, start: 'bad date' } },
  ]) {
    const { live, calls, detach } = fixture(patch)
    assert.equal(live.disabled, true)
    if (patch.busy) assert.equal(detach.disabled, true)
    live.onClick()
    assert.deepEqual(calls, [])
  }
})

test('new streams retain the ordinary listing editor, audience, privacy and output settings', () => {
  const { html, detach, live } = fixture({ scheduled: undefined, localWriter: false, audience: '' })
  assert.match(html, /Auto SEO/)
  assert.match(html, /Edit stream details/)
  assert.match(html, /draft\.png/)
  assert.match(html, /Ultra-low latency · DVR on/)
  assert.match(html, /data-privacy="private">Private/)
  assert.match(html, /Choose who the stream is made for/)
  assert.equal(detach, undefined)
  assert.equal(live.disabled, true)
})

test('a Studio stream needs an explicit assignment and Vertical canvas confirmation', () => {
  const discovery = { mode: 'fit', channelId: 'UC_TEST', change() {}, select() {} }
  const instant = { ...event, instant: true, start: '', bound: true, privacy: 'public' }
  const { html, live, calls } = fixture({ discovery, scheduled: instant })
  assert.match(html, /Stream now/)
  assert.match(html, /Fit to phone width/)
  assert.match(html, /One feed./)
  assert.match(html, /Evani sends widescreen/)
  assert.match(html, /Refresh event/)
  assert.doesNotMatch(html, /Vertical stream key/)
  assert.match(html, /studio.youtube.com\/video\/example1234\/livestreaming/)
  assert.match(html, /assigned stream key/)
  assert.doesNotMatch(html, /Start time unavailable|Invalid Date/)
  assert.ok(live.disabled)
  live.onClick()
  assert.deepEqual(calls, [])
  assert.ok(fixture({ scheduled: instant, discovery: { ...discovery, mode: 'off' } }).live.disabled)
  const timed = fixture({ discovery, scheduled: { ...event, privacy: 'public' } })
  assert.match(timed.html, /excludes them from the vertical live feed/)
  assert.ok(timed.live.disabled)
  assert.equal(fixture({ discovery: { ...discovery, mode: 'off' } }).live.disabled, false)
})

test('Find stream retains usable events when Shorts refresh fails, but rejects stale or failed reads', () => {
  const instant = { ...event, id: 'instant', instant: true, start: '', bound: true }
  const snapshot = {
    accountRevision: 'same',
    instant: [instant],
    events: [event],
    warning: 'Could not refresh Shorts.',
  }
  assert.deepEqual(studioEvents({ snapshot }, 'same'), [instant, event])
  assert.throws(() => studioEvents({ snapshot }, 'other'))
  assert.throws(() => studioEvents({ snapshot }))
  assert.throws(() => studioEvents({ error: 'Offline' }, 'same'))
  assert.throws(() => studioEvents({ snapshot: { ...snapshot, instant: [], events: [] } }, 'same'))
  assert.deepEqual(studioEvents({ snapshot: { accountRevision: 'same', events: [] } }, 'same'), [])
})

test('YouTube Crop sends only one wide feed and keeps the separate encoder controls hidden', () => {
  const discovery = { mode: 'center', channelId: 'UC_TEST', change() {}, select() {} }
  const { html, live } = fixture({ discovery })
  assert.match(html, /Center crop/)
  assert.match(html, /One feed./)
  assert.match(html, /YouTube creates 9:16/)
  assert.doesNotMatch(html, /Vertical stream key|Two feeds|Select the separate vertical key/)
  assert.ok(live.disabled)
})

test('refresh after Studio setup only reselects the same eligible event on the same account', async (t) => {
  const requests = []
  const selections = []
  const ready = { ...event, version: 'after setup', bound: true }
  const other = { ...ready, id: 'another' }
  const replies = [
    { event: ready },
    { event: other },
    { event: { ...ready, canUse: false } },
    { event: { ...ready, privacy: 'public' } },
    { event: { ...ready, madeForKids: true } },
    { error: 'Account changed' },
  ]
  t.mock.method(globalThis, 'fetch', async (path, { body }) => {
    requests.push([path, JSON.parse(body)])
    return Response.json(replies.shift())
  })
  const discovery = { mode: 'custom', accountRevision: 'same', change() {}, select: (row) => selections.push(row) }
  const { refresh, calls } = fixture({ discovery })
  for (let i = 0; i < 6; i++) await refresh.onClick()
  assert.deepEqual(
    requests,
    Array(6).fill(['/youtube/calendar', { action: 'findEvent', accountRevision: 'same', id: event.id }]),
  )
  assert.deepEqual(selections, [ready])
  assert.deepEqual(calls, [])
})

test('empty dual discovery offers local testing and explicit alternatives without creating or starting an event', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (path, { body }) => {
    requests.push([path, JSON.parse(body)])
    return Response.json({ snapshot: { accountRevision: 'same', events: [] } })
  })
  const discovery = {
    mode: 'custom',
    accountRevision: 'same',
    change() {},
    select() {
      assert.fail('selected an event')
    },
  }
  const props = { scheduled: undefined, discovery, formatCheck: 'Test both formats' }
  const { html, live, calls, find } = fixture(props)
  assert.match(html, /Test both formats/)
  assert.match(html, /Use YouTube link or ID/)
  assert.match(html, /Prepare private event/)
  assert.doesNotMatch(fixture({ ...props, privacy: 'public' }).html, /Prepare private event/)
  assert.match(fixture({ ...props, channel: undefined }).html, /Test both formats/)
  await find.onClick()
  assert.deepEqual(requests, [['/youtube/calendar', { action: 'findEvents', accountRevision: 'same' }]])
  assert.ok(live.disabled)
  assert.deepEqual(calls, [])
})

test('custom dual delivery blocks go live without an event and a confirmed separate encoder key', () => {
  const discovery = { mode: 'custom', channelId: 'UC_TEST', accountRevision: 'example', change() {}, select() {} }
  const fresh = fixture({ scheduled: undefined, discovery })
  assert.match(fresh.html, /Find stream/)
  assert.doesNotMatch(fresh.html, /Vertical stream key/)
  assert.ok(fresh.live.disabled)
  for (const scheduled of [event, { ...event, instant: true, bound: true, start: '' }]) {
    const { html, live, calls } = fixture({ scheduled, discovery })
    assert.match(html, /Encoder. Assign a second key/)
    assert.match(html, /Two feeds./)
    assert.match(html, /Refresh event/)
    assert.match(html, /Select the separate vertical key above/)
    assert.doesNotMatch(html, /Go live starts this event now/)
    assert.match(html, /Choose by name/)
    assert.match(html, /I assigned this separate key .*<strong>example1234/)
    if (scheduled.bound) assert.match(html, /assigned main key for widescreen/)
    assert.doesNotMatch(html, /type="password"/)
    assert.match(html, /Start local recording · 9:16 only/)
    assert.ok(live.disabled)
    live.onClick()
    assert.deepEqual(calls, [])
  }
  assert.doesNotMatch(fixture({ scheduled: { ...event, canUse: false }, discovery }).html, /Vertical stream key/)
})

test('custom portrait sends a single feed and retains the normal assigned-key consent', () => {
  const discovery = { mode: 'portrait', change() {}, select() {} }
  const { html, live, calls } = fixture({ discovery })
  assert.match(html, /Only your 9:16 layout goes live/)
  assert.match(html, /Turn off Vertical canvas/)
  assert.match(html, /Start local recording · 9:16 only/)
  assert.doesNotMatch(html, /Find stream|Vertical stream key|assigned main key/)
  assert.equal(live.disabled, false)
  live.onClick()
  assert.deepEqual(calls, [['go live', { title: event.title, description: event.description, tags: [] }, true]])
  assert.ok(fixture({ scheduled: { ...event, bound: true }, discovery }).live.disabled)
})
