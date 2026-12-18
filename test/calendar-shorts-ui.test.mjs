import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Render the agenda with isolated fixtures. No live studio or YouTube connection.
async function loadView() {
  const dir = mkdtempSync(join(tmpdir(), 'evani-shorts-calendar-'))
  const outfile = join(dir, 'view.cjs')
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
          import { ShortCard, Schedules } from './preview/Schedules'
          export { calendarEntries, daySummary } from './preview/Schedules'
          export const card = (item, compact=false) => renderToStaticMarkup(
            <ShortCard item={item} compact={compact} pick={() => {}} />
          )
          export const calendar = () => renderToStaticMarkup(<Schedules details={{}} />)
        `,
      },
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { calendarEntries, daySummary, card, calendar } = await loadView()
const item = {
  id: 'release-1',
  title: 'The model <test> & game',
  start: '2031-02-20T14:30:00Z',
  status: 'scheduled',
  watchUrl: 'https://www.youtube.com/watch?v=example1234',
}

test('calendar orders mixed entries by time and hides channel releases during account changes', () => {
  const draft = { id: 'local', start: '2031-02-20T13:00:00Z' }
  const stream = { id: 'video', start: '2031-02-20T15:00:00Z', watchUrl: item.watchUrl }
  const review = { ...item, id: 'review', start: '2031-02-20T14:00:00Z', status: 'review' }
  const snapshot = { events: [stream], drafts: [draft], shorts: [item, review] }
  const list = calendarEntries(snapshot, true)
  assert.deepEqual(list, [draft, review, item, stream])
  assert.equal(daySummary(list), '2 streams, 2 Shorts, 1 needing review')
  assert.equal(daySummary([item]), '1 Short')
  assert.deepEqual(calendarEntries(snapshot, false), [draft])
  assert.deepEqual(calendarEntries({ drafts: [draft], events: [stream] }, true), [draft, stream])
})

test('only confirmed Shorts link to YouTube and no Short can launch or edit a live stream', () => {
  for (const [status, label] of Object.entries({
    planned: 'Planned on this Mac',
    review: 'Needs review in YouTube Studio',
    uploading: 'Uploading to YouTube',
    scheduled: 'Scheduled on YouTube',
    published: 'Published on YouTube',
  })) {
    const html = card({ ...item, status })
    assert(html.includes(label))
    assert.match(html, /The model &lt;test&gt; &amp; game/)
    assert.equal(html.includes(item.watchUrl), status === 'scheduled' || status === 'published')
    assert.doesNotMatch(html, /<button|Edit details|Review stream/)
  }
  assert.doesNotMatch(card({ ...item, watchUrl: 'https://www.youtube.com.example.org/watch?v=example1234' }), /<a /)
  assert.match(card(item, true), /<button.*View The model/)
  assert.match(card({ ...item, watchUrl: 'https://www.youtube.com/shorts/example1234' }), /Open on YouTube/)
})

test('the calendar advertises automatic Shorts spacing without adding stream controls', () => {
  const html = calendar()
  assert.match(html, /Ask Codex to schedule your Shorts with a random gap of 18–24 hours/)
  assert.match(html, /Plan stream/)
})
