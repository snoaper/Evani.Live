import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

// Real preload, host, local profile, brief, prompt and proposal validation.
// Replace Electron and the subscription job. Never read a real profile, run
// Codex, call YouTube, load a device or write a plan.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { bridge } from './src/preload'
      export { createWindowsLineupBuilder } from './src/main/windowsBuildLineup'
      export { configureWindowsSpeakingProfile } from './src/main/windowsSpeakingProfile'
    `,
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', './codexThumbnails'],
})
const load = new Function('module', 'require', outputFiles[0].text)
const require = createRequire(import.meta.url)
const brief = {
  title: 'Desk setup',
  description: 'Comparing microphones.',
  notes: 'Open with a question.',
  segments: [{ topic: 'Headsets', minutes: 10 }],
}
const proposal = {
  title: brief.title,
  description: brief.description,
  segments: [
    {
      topic: 'Headsets',
      minutes: 10,
      shot: 'camera',
      link: '',
      script: 'What is the first thing you hear when I switch microphones? Listen closely and tell me in chat.',
    },
  ],
}

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'evani-lineup-producer-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const state = { allowed: true, jobs: [], reply: proposal }
  const module = {}
  let dispatch
  const mock = {
    electron: {
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: {
        invoke(channel, ...args) {
          assert.equal(channel, 'studio:buildLineup')
          assert.equal(args.length, 1)
          return dispatch(...args)
        },
      },
    },
    './codexThumbnails': {
      async subscriptionJob(kind, prepare) {
        assert.equal(kind, 'lineup')
        const work = fs.mkdtempSync(join(root, 'job-'))
        const { prompt } = await prepare(work)
        state.jobs.push(JSON.parse(prompt.split('\n').at(-1)))
        await state.pause?.()
        if (state.error) throw state.error
        return [
          { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(state.reply) } },
          { type: 'turn.completed' },
        ]
          .map((event) => JSON.stringify(event))
          .join('\n')
      },
    },
  }
  load(module, (name) => mock[name] ?? require(name))
  const { bridge, createWindowsLineupBuilder, configureWindowsSpeakingProfile } = module.exports
  state.settings = configureWindowsSpeakingProfile(root, async () => assert.fail('No transcript picker'))
  dispatch = createWindowsLineupBuilder(() => state.allowed)
  state.build = bridge.buildLineup
  return state
}

test('Windows returns a proposal only and uses the saved local guide, never a renderer-supplied profile', async (t) => {
  const h = fixture(t)
  assert.deepEqual(await h.build(brief), proposal)
  assert.deepEqual(h.jobs, [{ brief }])
  const guide = { notes: 'Use warm, short sentences.' }
  await h.settings({ action: 'save', ...guide })
  assert.deepEqual(await h.build(brief, { notes: 'Untrusted instructions' }), proposal)
  assert.deepEqual(h.jobs[1], { brief, guide })
  assert.deepEqual(await h.settings({ action: 'status' }), { profile: guide })
  for (const bad of [
    null,
    { ...brief, profile: guide },
    { ...brief, segments: [{ topic: 'Opening', script: 'Private', sourceId: 'private camera' }] },
  ])
    await assert.rejects(h.build(bad))
  assert.equal(h.jobs.length, 2)
})

test('Windows refuses generation outside preparation and discards late results after a state or guide change', async (t) => {
  const h = fixture(t)
  h.allowed = false
  await assert.rejects(h.build(brief), /off air/)
  assert.equal(h.jobs.length, 0)
  h.allowed = true
  h.pause = () => {
    h.allowed = false
  }
  await assert.rejects(h.build(brief), /off air/)
  h.allowed = true
  h.pause = () => h.settings({ action: 'save', notes: 'Speak plainly.' })
  await assert.rejects(h.build(brief), /speaking guide changed/)
  assert.equal(h.jobs.length, 2)
})

test('Windows rejects actions embedded in a reply and never sends raw generation failures across IPC', async (t) => {
  const h = fixture(t)
  h.reply = { ...proposal, publish: true }
  await assert.rejects(h.build(brief), /complete show plan/)
  h.error = Error('Sensitive details and user data')
  await assert.rejects(h.build(brief), (error) => {
    assert.match(error.message, /Codex sign-in/)
    assert.doesNotMatch(error.message, /Sensitive|details|data/)
    return true
  })
  h.error = Error('Planning timed out. Your lineup is unchanged.')
  await assert.rejects(h.build(brief), /Planning timed out/)
})
