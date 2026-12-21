import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

// Drive the production WebView message boundary without devices, Electron,
// a real channel, or an active Producer connection.
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-reader-'))
  process.env.VIBEDECK_HEADLESS = '1'
  process.env.EVANI_LIVE_TEST_DIR = dir
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const b = await build({
    stdin: {
      resolveDir: path.resolve('src/main'),
      loader: 'ts',
      contents:
        fs.readFileSync('src/main/liveStream.ts', 'utf8') +
        `
        export {selectProject} from './store'
        export {configureWindowsSpeakingProfile} from './windowsSpeakingProfile'
        export const fixture = {
          set(l,panel){ live=l; stripRun=panel },
          receive(data){ stripEvent({event:'page',data},'panels') },
          current(){ return producerState(live).hostSpeech },
          readerSettingsFile, dispose(){ live=null; stripRun=null; clearTimeout(emitTimer) }
        }
      `,
    },
    write: false,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    plugins: [
      {
        name: 'private-reader',
        setup(b) {
          b.onLoad({ filter: /[\\/]main[\\/]codexScript\.ts$/ }, () => ({
            contents: 'export const rewriteScript = testRewrite',
            loader: 'js',
          }))
          b.onResolve({ filter: /\?raw$/ }, (a) => ({
            path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
            namespace: 'raw',
          }))
          b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path), loader: 'text' }))
        },
      },
    ],
  })
  const m = {},
    rewrites = []
  const require = createRequire(import.meta.url)
  new Function('module', 'require', '__dirname', '__filename', 'testRewrite', b.outputFiles[0].text)(
    m,
    (name) =>
      name === 'electron'
        ? { app: { getPath: () => dir, getAppPath: () => dir, getVersion: () => 'test' } }
        : require(name),
    dir,
    path.join(dir, 'host.cjs'),
    (script, profile) => new Promise((resolve, reject) => rewrites.push({ script, profile, resolve, reject })),
  )
  const { fixture, selectProject } = m.exports
  const { id: projectId } = selectProject(dir)
  const panel = { safe: true }
  const outgoing = []
  const subscriptions = []
  const session = {
    projectId,
    phase: 'live',
    stripWant: true,
    strip: {},
    listing: { title: 'Test' },
    mixerHas: { mic: true },
    producer: {
      sync() {
        subscriptions.push(!!fixture.current())
      },
    },
  }
  fixture.set(session, {
    send: (m) => outgoing.push(m),
    panelsExcluded: () => panel.safe,
    barUp: () => true,
    panelsUp: () => false,
  })
  t.after(fixture.dispose)
  const profile = m.exports.configureWindowsSpeakingProfile(dir, async () => undefined)
  return { fixture, profile, panel, rewrites, outgoing, subscriptions }
}

test('Windows sends speech only to the subscribed private panel and saves only reading preferences', async (t) => {
  const { fixture, panel, outgoing, subscriptions } = await setup(t)
  const follow = (token) => fixture.receive({ type: 'followVoice', token })
  assert.equal(fixture.current(), undefined)
  follow(7)
  const first = fixture.current()
  first('microphone test', true)
  follow(0)
  first('stale', false)
  follow(8)
  first('replaced', false)
  const current = fixture.current()
  current('new', false)
  panel.safe = false
  current('unsafe', false)
  follow(9)
  assert.equal(fixture.current(), undefined)
  assert.deepEqual(subscriptions, [true, false, true, false])
  assert.deepEqual(
    outgoing.map(({ op, data: { type, token, text, boundary } }) => ({ op, type, token, text, boundary })),
    [
      { op: 'post', type: 'hostSpeech', token: 7, text: 'microphone test', boundary: true },
      { op: 'post', type: 'hostSpeech', token: 8, text: 'new', boundary: false },
    ],
  )
  panel.safe = true
  const settings = { anchor: 0.25, wpm: 140, mode: 'voice' }
  fixture.receive({ type: 'readerSettings', settings: { ...settings, script: 'do not save' } })
  const file = fixture.readerSettingsFile()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), settings)
  fixture.receive({ type: 'readerSettings', settings: { ...settings, mode: 'unsupported' } })
  fixture.receive({ type: 'ready' })
  assert.deepEqual(outgoing.pop(), { op: 'post', data: { type: 'readerSettings', settings } })
  fs.writeFileSync(file, '{')
  fixture.receive({ type: 'ready' })
  assert.equal(outgoing.length, 2)
})

test('Speak like me needs the saved profile and a safe panel and discards stale Windows drafts', async (t) => {
  const { fixture, profile, panel, rewrites, outgoing } = await setup(t)
  const rewrite = (token, script) => fixture.receive({ type: 'readerRewrite', token, script })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const script = 'Here is my first script.'
  rewrite(1, script)
  assert.equal(rewrites.length, 0)
  assert.match(outgoing.pop().data.note, /Set up Speak like me/)
  const guide = { notes: 'Keep it warm and direct.' }
  assert.deepEqual((await profile({ action: 'save', ...guide })).profile, guide)
  panel.safe = false
  rewrite(2, script)
  assert.equal(rewrites.length, 0)
  panel.safe = true
  rewrite(3, script)
  assert.equal(rewrites.length, 1)
  assert.equal(rewrites[0].script, script)
  assert.deepEqual(rewrites[0].profile, guide)
  rewrite(0)
  rewrite(4, script)
  rewrites[0].resolve('Stale draft')
  rewrites[1].resolve('New draft')
  await flush()
  assert.deepEqual(outgoing.pop(), {
    op: 'post',
    data: { type: 'readerRewrite', token: 4, note: '', draft: 'New draft' },
  })
  assert.equal(outgoing.length, 0)
  rewrite(5, script)
  panel.safe = false
  rewrites[2].resolve('stale private draft')
  await flush()
  assert.equal(outgoing.length, 0)
  panel.safe = true
  rewrite(6, script)
  await profile({ action: 'save', notes: 'The style changed.' })
  rewrites[3].resolve('obsolete style')
  await flush()
  const changed = outgoing.pop().data
  assert.match(changed.note, /profile changed/)
  assert.equal(changed.draft, undefined)
  rewrite(7, script)
  rewrites[4].reject(Error('private error: ' + script))
  await flush()
  assert.ok(!JSON.stringify(outgoing).includes(script))
  assert.match(outgoing.pop().data.note, /Codex sign-in/)
  rewrite(8, script)
  fixture.receive({ type: 'ready' })
  rewrites[5].resolve('dead page')
  await flush()
  assert.equal(outgoing.length, 0)
})
