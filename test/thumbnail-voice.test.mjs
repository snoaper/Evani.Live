import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
const { outputFiles } = await build({
  entryPoints: ['src/shared/producerThumbnails.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { thumbnailCommand: command, sameThumbnailTarget } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

test('make requests handle natural questions, a selected show, and next scheduled event', () => {
  for (const s of [
    'Make three thumbnails.',
    'Can you ask Codex to make me three thumbnails?',
    'Get Codex to generate new thumbnails.',
    'Can you make three thumbnails?',
    'Hey Producer, could you please generate 3 new thumbnails?',
    'Show me thumbnail options!',
  ]) {
    assert.deepEqual(command(s), { type: 'make', show: undefined, next: false })
  }
  assert.equal(command('Make thumbnails for show two').show, 1)
  assert.equal(command('Thumbnails for show 4').show, 3)
  assert.equal(command('Make three thumbnails for my next stream').next, true)
  assert.equal(command('Cancel thumbnails').type, 'cancel')
})
test('a voice pick requires a separate explicit verb to publish', () => {
  for (const s of ['Two.', 'I like number 2', 'Use option two', 'Pick thumbnail number two'])
    assert.deepEqual(command(s), { type: 'pick', index: 1, publish: false })
  for (const s of ['Publish number two.', 'Publish 2!', 'Producer, publish thumbnail number 2 to YouTube please.'])
    assert.deepEqual(command(s), { type: 'pick', index: 1, publish: true })
  for (const s of [
    'publish number two?',
    'could you publish two?',
    'publish one or two',
    'do not publish three',
    'publish 4',
    'Publish',
    'Did he say publish two',
    'Publish two. No, wait.',
    'make three thumbnails and publish two',
    'Go live',
    'I said publish number 1',
  ])
    assert.equal(command(s), undefined, s)
})
test('target checks include the event, timestamp, channel, and revision', () => {
  const t = { kind: 'youtube', title: 'Test', start: 100, id: 'show', channel: 'one', version: 'a' }
  assert.equal(sameThumbnailTarget(t, { ...t }), true)
  for (const field of Object.keys(t)) assert.equal(sameThumbnailTarget(t, { ...t, [field]: 'changed' }), false)
})
