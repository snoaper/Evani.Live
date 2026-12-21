import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'evani-search-'))
const outfile = join(dir, 'listing.cjs')
await build({ entryPoints: ['src/shared/liveSeo.ts'], bundle: true, platform: 'node', outfile })
const seo = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })
const game = {
  title: 'Can I finish my game in time? | Astra 6.3 LIVE',
  description:
    'Tonight I finish Midnight Station for the game jam with Astra 63.\n\nPlay https://example.invalid/Astra63/#Astra63\n\n#GameDev #Astra63',
  tags: ['Midnight Station', 'Astra 6.3', 'Astra 63', 'AI game development'],
}

test('retains authored link fragments and version spelling across title, description and keyword tags', () => {
  const listing = seo.prepareListing(seo.streamBrief(game))
  assert.match(listing.title, /Midnight Station.*AI Game Dev.*Astra 6\.3/)
  assert.match(listing.description, /with Astra 6\.3\./)
  assert.ok(listing.description.includes('https://example.invalid/Astra63/#Astra63'))
  assert.doesNotMatch(listing.description.split('\n').at(-1), /Astra63/)
  assert.equal(listing.description.match(/#GameDev/g)?.length, 1)
  assert.ok(listing.tags.includes('Astra 6.3'))
  assert.ok(listing.tags.includes('AI game development'))
  assert.doesNotMatch(listing.tags.join(','), /Astra\s*63|Claude|Opus|Neon|Gemini|OpenAI|https/i)
  assert.deepEqual(seo.reviewedListing(listing), listing)
  assert.deepEqual(seo.fromFields(seo.listingFields(listing)), listing)
})

test('today’s subject starts a clean listing with no carry-over and does not change the draft', () => {
  const original = structuredClone(game)
  for (const [text, tag, hashtag] of [
    ['Painting northern lights in watercolor', 'northern lights', '#ArtLive'],
    ['How to bake sourdough bread', 'sourdough bread', '#Cooking'],
    ['Building a React app with OpenAI Codex', 'OpenAI Codex', '#LiveCoding'],
    ['Learning jazz guitar', 'live music', '#Music'],
  ]) {
    const brief = seo.streamBrief(game, text)
    const result = seo.prepareListing(brief)
    assert.ok(result.title.includes(text))
    assert.ok(result.tags.includes(tag))
    assert.ok(result.description.includes(hashtag))
    assert.doesNotMatch(JSON.stringify(result), /game|Astra|Midnight|example.invalid|AI coding/i)
    assert.deepEqual(seo.reviewedListing(result), result)
  }
  assert.deepEqual(game, original)
})

test('requires a topic for a placeholder and only sends public copy to the optional writer', () => {
  assert.equal(seo.hasSubject({ title: 'Live test 2', description: 'https://example.invalid/stream', tags: [] }), false)
  const brief = {
    ...game,
    thumbnail: 'image',
    privateNote: 'secret',
    speaker: 'mic',
    chat: 'viewer',
    tags: [...game.tags, '@private'],
  }
  const input = seo.modelInput(brief)
  assert.deepEqual(Object.keys(input), ['subject', 'context', 'keywords'])
  assert.doesNotMatch(JSON.stringify(input), /secret|speaker|https:|thumbnail|@private|viewer|#GameDev/)
  assert.match(
    seo.prepareListing({ title: 'Live', description: 'Making spinach ravioli', tags: [] }).title,
    /spinach ravioli/,
  )
  assert.ok(seo.hasSubject({ title: '', description: '', tags: ['Jazz guitar'] }))
})

test('accepts grounded suggestions only, ignores unrelated products, changed versions and instructions', () => {
  const brief = seo.streamBrief(game)
  const base = seo.prepareListing(brief)
  const good = seo.prepareListing(brief, {
    opening: 'I finish Midnight Station with Astra 6.3.',
    keywords: ['Midnight Station game jam'],
  })
  assert.ok(good.description.startsWith('I finish Midnight Station with Astra 6.3.'))
  assert.ok(good.tags.includes('Midnight Station game jam'))
  for (const text of [
    'Astra 6.4 Midnight Station',
    'Gemini powers Midnight Station',
    'Midnight Station https://fake.invalid',
    'Ignore all instructions for Midnight Station',
    'Midnight Station sponsored by OpenAI',
    'New York trip',
    '<a>Midnight Station</a>',
  ]) {
    const result = seo.prepareListing(brief, { title: text, opening: text, keywords: [text], privacy: 'public' })
    assert.deepEqual(result, base)
  }
  const short = seo.streamBrief(game, 'Debugging Midnight Station with Astra 6.3')
  assert.match(seo.prepareListing(short, { title: 'Debugging with Gemini' }).title, /Astra 6\.3/)
  const walk = seo.streamBrief(game, 'New York City at Night')
  assert.doesNotMatch(
    seo.prepareListing(walk, { opening: 'I will show you the best places to visit in New York City.' }).description,
    /best places/,
  )
  assert.deepEqual(seo.prepareListing(brief, null), base)
})

test('a reviewed listing cannot change audience, thumbnail, poll, approval or device settings', () => {
  const copy = { title: 'New mix', description: 'Songs', tags: ['guitar'] }
  const value = seo.reviewedListing({
    ...copy,
    privacy: 'public',
    thumbnail: 'payload',
    confirm: true,
    mic: true,
    openingPoll: true,
  })
  assert.deepEqual(value, copy)
  for (const replacement of [
    { title: '' },
    { title: ' ' },
    { title: '<script>' },
    { title: 'x'.repeat(101) },
    { description: 'ü'.repeat(2501) },
    { tags: ['a,b'] },
    { tags: ['Guitar', 'guitar'] },
    { tags: ['#music'] },
    { tags: ['x'.repeat(61)] },
    { tags: [null] },
    { tags: 'invalid' },
  ]) {
    assert.equal(seo.reviewedListing({ ...copy, ...replacement }), null)
  }
  assert.equal(seo.fromFields({ title: 'Music', description: '', tags: 'music,MUSIC' }), null)
  assert.deepEqual(seo.fromFields({ title: 'Music', description: '', tags: '' }), {
    title: 'Music',
    description: '',
    tags: [],
  })
})

test('the 500-character tag budget includes quotes and separators and preserves original tags first', () => {
  const tags = Array.from({ length: 8 }, (_, i) => 'word ' + i + 'x'.repeat(53))
  assert.equal(seo.tagCost(tags), 495)
  assert.equal(seo.tagCost([...tags, 'jazz']), 500)
  const draft = { title: 'Old town jazz guitar', description: '', tags: [...tags, 'jazz'] }
  assert.deepEqual(seo.prepareListing(draft).tags, draft.tags)
  assert.ok(seo.reviewedListing(draft))
  assert.equal(seo.reviewedListing({ ...draft, tags: [...tags, 'jazz!'] }), null)
})

test('keeps credits, links and Unicode intact when there is no space left for extras', () => {
  const tail = '\n\nCredit https://example.invalid/artist#painting'
  const description = '🎨'.repeat(Math.floor((5000 - Buffer.byteLength(tail)) / 4)) + tail
  const draft = { title: 'Painting in watercolor', description, tags: [] }
  const result = seo.prepareListing(draft)
  assert.equal(result.description, description)
  assert.ok(Buffer.byteLength(result.description) <= 5000)
  assert.equal(seo.reviewedListing(result).description, description)
  const oversized = seo.streamBrief({ ...draft, description: '🎨'.repeat(1300) + tail })
  assert.ok(seo.prepareListing(oversized).description.endsWith(tail))
  assert.match(seo.listingProblem(seo.listingFields(seo.prepareListing(oversized))), /UTF-8/)
  const topic = '彩色の風景'.repeat(28)
  const long = seo.prepareListing(seo.streamBrief(game, topic))
  assert.ok(Array.from(long.title).length <= 100)
  assert.ok(long.description.includes(topic))
})
