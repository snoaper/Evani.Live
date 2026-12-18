import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'evani-shorts-'))
const outfile = join(dir, 'ideas.cjs')
await build({ entryPoints: ['preview/shortsIdeas.ts'], bundle: true, platform: 'node', outfile })
const { shortsIdeas } = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

function lines(start, parts, step = 4) {
  return parts.map((text, i) => ({ start: start + step * i, end: start + step * (i + 1), text }))
}

const rescue = [
  'Can we get 60 civilians',
  'to the Chinook before the bridge collapses?',
  'The convoy is stuck behind this abandoned truck.',
  'If I move the scout around the barrier,',
  'the lead vehicle should follow it through.',
  'One more turn and the road is clear.',
  'It worked!',
  'All 60 made it onto the helicopter.',
]

test('a complete spoken hook and payoff survive split captions, without greetings or a call to subscribe', () => {
  const cues = lines(10.25, [
    'Welcome back to my channel.',
    'Can you hear me?',
    ...rescue,
    'Please subscribe to the channel.',
  ])
  const backwards = Object.freeze(cues.map((c) => Object.freeze({ ...c })).reverse())
  const clips = shortsIdeas(backwards)
  assert.deepEqual(clips, [{ start: 18.25, end: 50.25, title: rescue.slice(0, 2).join(' '), text: rescue.join(' ') }])
  assert.deepEqual(shortsIdeas(cues), clips)
})

test('suggestions do not join unrelated clips across pauses, music or stream housekeeping', () => {
  const first = lines(0, rescue.slice(0, 4))
  const second = lines(34, rescue.slice(4))
  const invalid = [
    { start: NaN, end: 29, text: 'What if the impossible worked?' },
    { start: 16, end: Infinity, text: 'Broken timestamp' },
    { start: -8, end: 22, text: 'Failed timestamp' },
    { start: 12, end: 6, text: 'Backwards' },
  ]
  assert.deepEqual(shortsIdeas([...first, ...invalid, { start: 16, end: 34, text: '[Music]' }, ...second]), [])
  assert.deepEqual(shortsIdeas(lines(0, [...rescue.slice(0, 4), 'Be right back.', ...rescue.slice(4)])), [])
  assert.deepEqual(shortsIdeas(lines(0, Array(100).fill('Um okay, yeah, right… [Music]'))), [])
  assert.deepEqual(shortsIdeas(lines(0, Array(100).fill('Thank you so much for joining us.'))), [])
  assert.deepEqual(shortsIdeas([]), [])
})

test('overlapping rolling captions stay readable and decimal versions stay exact', () => {
  const parts = [
    'How did Astra 6.3 fix this bug?',
    'The timer advances while our game is paused.',
    'Every frame adds a few milliseconds.',
    'I am moving the clock into the simulation.',
    'That means it only runs inside an active level.',
    'Now it freezes exactly where we stopped.',
  ]
  const cues = parts.map((text, i) => ({ start: 5 * i, end: 5 * i + 5.1, text: (parts[i - 1] ?? '') + '\n' + text }))
  const [idea] = shortsIdeas(cues)
  assert.equal(idea.title, parts[0])
  assert.equal(idea.text, parts.join(' '))
  assert.equal(idea.start, 0)
  assert.equal(idea.end, 30.1)
  const adjacent = cues.map((cue, i) => ({ ...cue, end: (i + 1) * 5 }))
  assert.equal(shortsIdeas(adjacent)[0].text, parts.join(' '))
})

test('selects distinct non-overlapping moments from a long replay and quotes each one verbatim', () => {
  const stories = [
    rescue,
    [
      'Why is the sourdough crust so pale?',
      'The stone was cold in the middle.',
      'So I put it back in the oven.',
      'A little steam keeps the dough elastic.',
      'Look at the colour near the edges.',
      'Finally a crisp golden loaf!',
    ],
    [
      'How do I paint a northern sky?',
      'Wet paper lets the green drift upward.',
      'I mix violet ink with blue pigment.',
      'Then I lift the last stripe with a towel.',
      'The reflection almost touches the shore.',
      'There we go, a luminous winter landscape.',
    ],
    [
      'Can this old guitar stay in tune?',
      'The strings keep slipping around the pegs.',
      'One winding needs to go underneath.',
      'Listen to the open chord after tightening.',
      'I can bend the high note again.',
      'Now it sounds right against the piano!',
    ],
    [
      'What happens to our battery below freezing?',
      'An overnight frost swept through the valley.',
      'The meter reads half the normal voltage.',
      'I moved the sensor indoors to warm up.',
      'The red light has switched to green.',
      'Turns out the charger was fine.',
    ],
    [
      'Where did our missing cat go?',
      'There were paw prints in the flour.',
      'The kitchen window was open just a crack.',
      'We followed the trail along the fence.',
      'I could hear a soft purr.',
      'Finally we found her asleep in the shed!',
    ],
    [
      'Will this telescope pick up Saturn?',
      'Our lens is foggy after the storm.',
      'Gently turning the focus ring sharpens the image.',
      'A distant star comes into view.',
      'This bright shape is getting clearer.',
      'Look at that, you can see the rings!',
    ],
  ]
  const cues = [...stories, stories[1], stories[4]].flatMap((story, i) => lines(1200 * i, story))
  const ideas = shortsIdeas(cues)
  assert.ok(ideas.length >= 3 && ideas.length <= 6)
  assert.equal(new Set(ideas.map((i) => i.title)).size, ideas.length)
  for (const [index, idea] of ideas.entries()) {
    assert.ok(idea.end - idea.start >= 20 && idea.end - idea.start <= 59)
    assert.ok(index === 0 || ideas[index - 1].end <= idea.start)
    assert.ok(idea.text.startsWith(idea.title))
    assert.equal(
      idea.text,
      cues
        .filter((c) => c.start >= idea.start && c.end <= idea.end)
        .map((c) => c.text)
        .join(' '),
    )
  }
})

test('word-timed captions without punctuation yield a useful short excerpt rather than invented copy', () => {
  const spoken =
    'how can we make a faster train without adding any extra electricity the trick is to release the brakes before the downhill section and let the wheels spin freely until the very last curve now we can coast all the way to the station and arrive with time to spare'
  const [idea] = shortsIdeas(lines(0, spoken.split(' '), 0.6))
  assert.ok(idea.title.length <= 78)
  assert.ok(spoken.startsWith(idea.title + ' '))
  assert.ok(spoken.includes(idea.text))
  assert.match(idea.text, /arrive with time to spare/)
})

test('a new question after the answer starts a separate story even without a pause', () => {
  const sky = [
    'How do I paint a northern sky?',
    'Wet paper lets the green drift upward.',
    'I mix violet ink with blue pigment.',
    'Then I lift the last stripe with a towel.',
    'The reflection almost touches the shore.',
    'There we go, a luminous winter landscape.',
  ]
  const guitar = [
    'Can this old guitar stay in tune?',
    'The strings keep slipping around the pegs.',
    'One winding needs to go underneath.',
    'Listen to the open chord after tightening.',
    'I can bend the high note again.',
    'Now it sounds right against the piano!',
  ]
  const ideas = shortsIdeas(lines(0, [...sky, ...guitar]))
  assert.deepEqual(
    ideas.map((i) => [i.start, i.end, i.text]),
    [
      [0, 24, sky.join(' ')],
      [24, 48, guitar.join(' ')],
    ],
  )
})

test('the quote keeps the original language and time, including a late starting point', () => {
  const spoken = [
    'Okay, hvordan redder vi den sidste bil?',
    'Chaufføren drejer for tidligt ved broen.',
    'Vi prøver med en ny rute fra torvet.',
    'Først skal bussen igennem tunnelen.',
    'Der er kun få meter tilbage til havnen.',
    'Sådan, hele gruppen er i sikkerhed!',
  ]
  const [idea] = shortsIdeas(lines(14_400.5, spoken))
  assert.equal(idea.start, 14_400.5)
  assert.equal(idea.title, 'hvordan redder vi den sidste bil?')
  assert.equal(idea.text, spoken.join(' '))
})

test('never exceeds the time limit or invents a cut inside a single long caption', () => {
  const cue = { start: 3, end: 62, text: rescue.join(' ') }
  assert.equal(shortsIdeas([cue])[0].end, 62)
  assert.deepEqual(shortsIdeas([{ ...cue, end: 62.1 }]), [])
  assert.deepEqual(shortsIdeas([{ ...cue, end: 22.99 }]), [])
})
