import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const plugin = path.resolve(process.env.EVANI_TEST_PLUGIN || 'plugins/evani-live')
const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.evani_live
const tmp = path.resolve('.tmp')
fs.mkdirSync(tmp, { recursive: true })
const dir = fs.mkdtempSync(path.join(tmp, 'studio-'))
const folder = path.join(dir, 'A test project')
fs.mkdirSync(folder)
const endpoint = path.join(dir, 'studio.json')
const ffmpeg = path.join(
  process.env.APPDATA,
  'Evani Live Codex',
  'tools',
  'ffmpeg-lgpl',
  'ffmpeg-n9.0-latest-win64-lgpl-9.0',
  'bin',
  'ffmpeg.exe',
)
const env = {
  ...process.env,
  VIBEDECK_HEADLESS: '1',
  EVANI_LIVE_TEST_DIR: dir,
  EVANI_LIVE_UI_TEST: '1',
  EVANI_TEST_REQUESTS: '1',
  EVANI_TEST_FEED: fs.existsSync(ffmpeg) ? '1' : '0',
  EVANI_LIVE_FFMPEG: ffmpeg,
}
console.log('Test studio', dir)
async function connect() {
  const client = new Client({ name: 'studio-test', version: '1.0' })
  await client.connect(
    new StdioClientTransport({ command: manifest.command, args: manifest.args, cwd: path.join(plugin, manifest.cwd), env }),
  )
  return client
}
async function closeWindow() {
  if (!fs.existsSync(endpoint)) return
  const { id, token } = JSON.parse(fs.readFileSync(endpoint, 'utf8'))
  await new Promise((resolve) => {
    const sock = net.createConnection('\\\\.\\pipe\\evani-live-' + id)
    sock.on('error', resolve)
    sock.on('connect', () => sock.write(JSON.stringify({ token, name: 'test_close' }) + '\n'))
    sock.on('data', () => {
      sock.destroy()
      resolve()
    })
  })
  for (let i = 0; i < 60 && fs.existsSync(endpoint); i++) await wait(100)
  assert.ok(!fs.existsSync(endpoint))
}
test('real MCP transport, standalone studio, project persistence and offline guardrails', { timeout: 360000 }, async (t) => {
  let client = await connect()
  t.after(async () => {
    await closeWindow()
    await client.close()
  })
  const call = async (name, args = {}, fail = false) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 90000 })
    const output = r.content[0].text
    assert.equal(!!r.isError, fail, name + ' ' + output.slice(0, 600))
    return output
  }
  const studio = async () => JSON.parse(await call('live_studio'))
  const { tools } = await client.listTools()
  assert.equal(tools.length, 26)
  assert.ok(tools.some(t => t.name === 'live_connect_google'))
  assert.ok(tools.some(t => t.name === 'live_google_status'))
  const guide = await client.readResource({ uri: 'evani-live://studio/guide' })
  assert.match(guide.contents[0].text, /Rehearse/)
  assert.ok(!tools.find((t) => t.name === 'live_answer'))
  assert.ok(!fs.existsSync(endpoint), 'listing tools should not launch a studio')
  await call('live_status', {}, true)
  await call('live_open', { folder: 'relative' }, true)
  await call('live_open', { folder })
  assert.equal(JSON.parse(await call('live_google_status')).state, 'needs_client')
  assert.equal(JSON.parse(await call('live_connect_google', {}, true)).state, 'blocked')
  await call('live_connect_google', { clientSecret: 'not-an-argument' }, true)
  await call('live_google_status', { waitSeconds: 30 }, true)
  assert.equal((await studio()).google.pending, false)
  assert.equal((await studio()).privacy, 'unlisted')
  assert.match(await call('live_sources'), /test:bars/)
  await call('live_set_source', { id: 'test:bars' })
  await call('live_set_details', {
    title: 'Local rehearsal',
    description: 'Codex integration test',
    tagline: 'Studio check',
  })
  await call('live_set_options', { privacy: 'private', mic: false, desktopAudio: false, height: 720, fps: 30 })
  await call('live_set_options', { privacy: 'invalid' }, true)
  await call('live_set_thumbnail', { path: '../private.png' }, true)
  await call('live_scene', { op: 'add', name: 'Rehearsal' })
  await call('live_layout', { preset: 'full' })
  await call('live_plan', { title: 'Dry run', start: new Date(Date.now() + 3600000).toISOString() })
  await call('live_poll', { question: 'Which day?', options: ['Saturday', 'Sunday'] })
  await call('live_poll', { question: 'Which day?', options: ['Saturday', 'saturday'] }, true)
  await call('live_deck_read')
  assert.match(await call('live_go_live', {}, true), /test copy/)
  await call('live_chat_send', { text: 'Hello' }, true)
  await call('live_stop', {}, true)
  const verify = async () => {
    const s = await studio()
    assert.equal(s.project, folder)
    assert.equal(s.sourceId, 'test:bars')
    assert.equal(s.phase, 'idle')
    assert.equal(s.title, 'Local rehearsal')
    assert.equal(s.privacy, 'private')
    assert.ok(s.scenes.some((x) => x.name === 'Rehearsal'))
    assert.ok(s.plans.some((x) => x.title === 'Dry run'))
    assert.ok(s.polls.some((x) => x.question === 'Which day?'))
    assert.equal(s.signedIn, false)
  }
  await verify()
  await client.close()
  client = await connect()
  await call('live_open', { folder: dir }, true)
  await call('live_status', {}, true)
  await call('live_open', { folder })
  await verify()
  for (let i = 0; i < 1450 && !fs.existsSync(path.join(dir, 'layout.json')); i++) await wait(100)
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'layout.json'), 'utf8'))
  assert.equal(report.length, 9)
  const requests = JSON.parse(await call('live_requests'))
  const request = requests.find((r) => r.kind === 'plan')
  assert.equal(request.kind, 'plan')
  assert.match(request.prompt, /Rehearsal draft/)
  await call('live_reply', { id: request.id, response: JSON.stringify({ title: 'Draft from Codex', tags: ['example'] }) })
  assert.ok((await studio()).plans.some((x) => x.title === 'Draft from Codex'))
  const banner = requests.find((r) => r.kind === 'banner')
  assert.ok(banner)
  const template = JSON.parse(fs.readFileSync('src/main/live-banner/examples/lower-third-card.json', 'utf8'))
  await call('live_reply', { id: banner.id, response: JSON.stringify({ template, summary: 'A sample.' }) })
  const result = path.join(dir, 'banner-result.txt')
  for (let i = 0; i < 700 && !fs.existsSync(result); i++) await wait(100)
  assert.ok(fs.existsSync(result), 'banner did not render')
  assert.equal(fs.readFileSync(result, 'utf8'), 'preview')
  assert.deepEqual(JSON.parse(await call('live_requests')), [])
  for (const [i, r] of report.entries()) {
    assert.equal(r.tab, ['studio', 'project', 'computer'][i % 3], JSON.stringify(r))
    assert.equal(r.overflow, 0, JSON.stringify(r))
  }
  if (fs.existsSync(path.join(dir, 'ui-errors.txt')))
    assert.fail(fs.readFileSync(path.join(dir, 'ui-errors.txt'), 'utf8').slice(0, 800))
  if (fs.existsSync(ffmpeg)) {
    for (let i = 0; i < 280 && (await studio()).tool.state === 'checking'; i++) await wait(100)
    const feed = JSON.parse(fs.readFileSync(path.join(dir, 'feed.json')))
    assert.ok(feed && feed.width > 300 && feed.colors > 5, JSON.stringify(feed))
    console.log('Preview', feed)
    console.log('Stream tool', (await studio()).tool)
    assert.equal((await studio()).tool.state, 'ready')
    await call('live_test_encoder')
    const s = await studio()
    console.log('Encoder result', s.encoderTest)
    assert.ok(['smooth', 'slow'].includes(s.encoderTest?.state))
    if (process.env.EVANI_TEST_DELAY === '1') console.log('Local loopback', await call('live_check_delay'))
  }
  await closeWindow()
  await wait(800)
  delete env.EVANI_LIVE_UI_TEST
  await client.close()
  client = await connect()
  await call('live_open', { folder })
  await verify()
  console.log('Tools', tools.length, 'layout checks', report.length)
})
