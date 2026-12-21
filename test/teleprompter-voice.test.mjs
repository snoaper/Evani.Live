import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSync } from 'esbuild'

// Use the same serialized factory as the private Windows panel.
const bundle = buildSync({
  entryPoints: ['src/shared/teleprompterVoice.ts'],
  bundle: true,
  platform: 'node',
  target: 'es2023',
  format: 'cjs',
  write: false,
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', bundle)(mod)
const createVoiceFollower = new Function('return (' + mod.exports.createVoiceFollower.toString() + ')')()

test('advances to the next visible word, including when a delta ends without a space', () => {
  const { push } = createVoiceFollower('Hello, Chris!\nCompare the microphones — today.')
  assert.equal(push('Hel'), 0)
  assert.equal(push('lo'), 1)
  assert.equal(push(', Ch'), 1)
  assert.equal(push('ris!'), 2)
  assert.equal(push(''), 2)
  assert.equal(push('Compare the mic', true), 4)
  assert.equal(push('rophon'), 4)
  assert.equal(push('es.'), 6)
  assert.equal(push(' Today'), 7)
  assert.equal(push(' Today again'), 7)
})

test('matches spoken prices, contractions, hyphens and accents while preserving display indices', () => {
  const { push } = createVoiceFollower('We’re testing $39 mics at Café Noir. I cannot wait!')
  assert.equal(push('We'), 0)
  assert.equal(push(' are testing thirty-'), 2)
  assert.equal(push('nine dollar mics'), 4)
  assert.equal(push(' at Cafe Noir. I can'), 8)
  assert.equal(push('’t wait'), 10)
  assert.equal(createVoiceFollower('Two hundred forty-nine').push('$249'), 3)
})

test('filler, repeats and ad libs stay put, then two nearby words can recover an omission', () => {
  const { push } = createVoiceFollower('Welcome back everyone to the blind microphone test. Welcome back tomorrow!')
  assert.equal(push('Welcome back'), 2)
  assert.equal(push(' um, welcome back'), 2)
  assert.equal(push(' just checking the levels here'), 2)
  assert.equal(push(' to the'), 2)
  assert.equal(push(' test'), 2)
  assert.equal(push('blind', true), 2)
  assert.equal(push(' uh, microphone'), 7)
  assert.equal(push(' test!'), 8)
  assert.equal(push(' Welcome back tomorrow.'), 11)
})

test('a pause separates unrelated fragments and recovery cannot jump to a later section', () => {
  const { push } = createVoiceFollower('Check both audio levels before we start the first round. Reveal the winner.')
  assert.equal(push('Reveal the winner.'), 0)
  assert.equal(push(' audio'), 0)
  assert.equal(push('levels', true), 0)
  assert.equal(push('Check', true), 1)
  assert.equal(push('both audio levels', true), 4)
})

test('stray common words and a single expanded price cannot skip the introduction', () => {
  const { push } = createVoiceFollower('It is time to try the $39 microphone.')
  assert.equal(push('I’m checking it now. Is the volume OK?'), 0)
  assert.equal(push(' $39 for what exactly?'), 0)
  assert.equal(push(' It is time to try the thirty-nine dollar microphone.'), 8)
})

test('changing from WPM resumes at the marked word, with no rewind on earlier speech', () => {
  const { push } = createVoiceFollower('First part. Next part. Last part.', 2)
  assert.equal(push('First part.'), 2)
  assert.equal(push(' Next part.'), 4)
  assert.equal(push(' Next part.'), 4)
  assert.equal(push(' Last part.'), 6)
  assert.equal(createVoiceFollower('  ').push('Nothing here'), 0)
  assert.equal(createVoiceFollower('Only one', 20).push('Only'), 2)
})
