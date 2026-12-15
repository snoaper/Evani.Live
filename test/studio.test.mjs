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
    new StdioClientTransport({
      command: manifest.command,
      args: manifest.args,
      cwd: path.join(plugin, manifest.cwd),
      env,
    }),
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
test(
  'real MCP transport, standalone studio, project persistence and offline guardrails',
  { timeout: 360000 },
  async (t) => {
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
    assert.equal(tools.length, 47)
    assert.ok(tools.some((t) => t.name === 'live_connect_google'))
    assert.ok(tools.some((t) => t.name === 'live_google_status'))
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
    const art = process.env.EVANI_TEST_THUMBNAIL || path.join(plugin, 'assets', 'icon.png')
    fs.copyFileSync(art, path.join(folder, 'planner-preview.png'))
    const planId = (await studio()).plans.find((p) => p.title === 'Dry run').id
    await call('live_planner', { action: { op: 'edit', id: planId, thumbnail: 'planner-preview.png' } })
    assert.equal(JSON.parse(await call('live_inspect', { section: 'plans', id: planId })).thumbnails[planId], 'ready')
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
    const attached = JSON.parse(await call('live_control', { folder }))
    assert.equal(attached.project, folder)
    assert.equal(attached.state.privacy, 'private')
    await verify()
    await checkQuickControl(call)
    for (let i = 0; i < 1450 && !fs.existsSync(path.join(dir, 'layout.json')); i++) await wait(100)
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'layout.json'), 'utf8'))
    assert.equal(report.length, 9)
    const requests = JSON.parse(await call('live_requests'))
    const request = requests.find((r) => r.kind === 'plan')
    assert.equal(request.kind, 'plan')
    assert.match(request.prompt, /Rehearsal draft/)
    await call('live_reply', {
      id: request.id,
      response: JSON.stringify({ title: 'Draft from Codex', tags: ['example'] }),
    })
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
    await call('live_control', {}, true)
    await wait(800)
    delete env.EVANI_LIVE_UI_TEST
    await client.close()
    client = await connect()
    await call('live_control', { folder })
    assert.equal(JSON.parse(await call('live_control')).state.desktopVolume, 0.78)
    await verify()
    await checkControls(call, studio)
    console.log('Tools', tools.length, 'layout checks', report.length)
  },
)

async function checkQuickControl(call) {
  const quick = async (steps = [], fail = false) => JSON.parse(await call('live_control', { steps }, fail))
  const mic = { tool: 'live_set_options', args: { mic: true } }
  const volume = { tool: 'live_mixer', args: { desktop: { volume: 0.78 } } }
  const rejected = await call(
    'live_control',
    { steps: [mic, { tool: 'live_mixer', args: { desktop: { volume: 8 } } }] },
    true,
  )
  assert.match(rejected, /Step 2.*No steps ran/)
  assert.equal((await quick()).state.mic, false)
  for (const name of ['live_answer', 'live_go_live', 'live_stop', 'live_chat_send', 'live_control', 'live_computer']) {
    await call('live_control', { steps: [{ tool: name, args: {} }] }, true)
  }
  await call('live_control', { steps: [{ tool: 'live_music', args: { action: { op: 'pick' } } }] }, true)
  await call('live_control', { steps: Array(17).fill(mic) }, true)
  const partial = await quick([mic, { tool: 'live_scene', args: { op: 'pick', id: 'missing' } }, volume], true)
  assert.equal(partial.failedStep, 2)
  assert.equal(partial.skipped, 1)
  assert.equal(partial.state.mic, true)
  assert.notEqual(partial.state.desktopVolume, 0.78)
  const batch = await quick([{ tool: 'live_set_options', args: { mic: false } }, volume])
  assert.equal(batch.state.mic, false)
  assert.equal(batch.state.desktopVolume, 0.78)
  assert.equal(batch.skipped, 0)
  const reads = await Promise.all(
    Array.from({ length: 16 }, (_, i) => (i % 2 ? call('live_control') : call('live_studio'))),
  )
  reads.forEach((v, i) => assert.equal((i % 2 ? JSON.parse(v).state : JSON.parse(v)).mic, false))
}

async function checkControls(call, studio) {
  const inspect = async (section, args = {}) => JSON.parse(await call('live_inspect', { section, ...args }))
  const act = (name, action, fail = false) => call('live_' + name, { action }, fail)
  const initial = await studio()
  for (const section of [
    'settings',
    'scenes',
    'devices',
    'health',
    'banner',
    'branding',
    'media',
    'plans',
    'polls',
    'scripts',
    'show',
    'chat',
    'review',
    'sources',
  ]) {
    const data = await inspect(section)
    assert.doesNotMatch(JSON.stringify(data), /previewUrl|clipsUrl|data:image|accessToken|apiKey|ws:\/\//)
  }
  await call('live_scene', { op: 'add', name: 'Control check' })
  const current = (await studio()).sceneId
  await call('live_scene', { op: 'rename', id: current, name: 'Overlay' })
  await call('live_scene', { op: 'key', id: current, key: 'Ctrl+Alt+F9' })
  await call('live_layout', {
    background: '#20222a',
    screen: { tilt: { on: true, deg: 5 } },
    camera: { box: { w: 0.32 } },
    banner: { on: true, templateId: 'evani-strip', dock: 'bottom' },
    order: ['screen', 'camera', 'banner'],
  })
  const sc = await inspect('scenes', { id: current })
  assert.equal(sc.scenes.layout.camera.box.w, 0.32)
  assert.equal(sc.scenes.layout.screen.tilt.deg, 5)
  assert.equal(sc.scenes.hotkey, 'Ctrl+Alt+F9')
  await call('live_layout', { camera: { sourceId: 'unknown' } }, true)
  await call('live_layout', { order: ['screen', 'banner', 'screen'] }, true)
  await act('banner', { op: 'options', templateId: 'evani-strip', options: { accent: '#112233' } })
  assert.equal((await inspect('banner')).options.find((x) => x.name === 'accent').value, '#112233')
  await act('banner', { op: 'own', goal: { value: 22, target: 60, label: 'Followers' } })
  await act('banner', { op: 'bump', counter: 'goal' })
  assert.equal((await inspect('banner')).own.goal.value, 23)
  await call('live_branding', { on: true, tagline: { text: 'Test branding' }, colors: { main: '#123abc' } })
  assert.equal((await inspect('branding')).tagline.text, 'Test branding')
  await call('live_branding', { on: false })
  await call('live_scene', { op: 'pick', id: initial.sceneId })
  await call('live_scene', { op: 'remove', id: current })
  await call('live_scene', { op: 'remove', id: current }, true)
  await call('live_mixer', {
    mic: { volume: 0.62, muted: true },
    duck: { on: true, amount: 9 },
    music: { volume: 0.5, route: 'viewers' },
    zoom: { level: 2.5, key: 'double' },
  })
  await call('live_mixer', { desktop: { volume: 3 } }, true)
  await call('live_mixer', { music: { playlist: ['C:/not-project.wav'] } }, true)
  await call('live_output', {
    madeForKids: true,
    record: false,
    kbpsOverride: 3200,
    startScene: 'main',
    strip: { on: false },
    screenSize: { on: false, width: 1920, height: 1080 },
  })
  await call('live_output', { startScene: 'missing' }, true)
  await act('devices', { op: 'camera', quality: 'standard', ev: 3 })
  await act('devices', { op: 'stream', which: 'mic', id: 'computer' })
  await act('devices', { op: 'stream', which: 'camera', id: 'unknown' }, true)
  await call('live_hotkey', { action: 'mic:mute', combo: 'Ctrl+Alt+F10' })
  const st = (await inspect('settings')).settings
  assert.equal(st.cam.ev, 3)
  assert.equal(st.hotkeys['mic:mute'], 'Ctrl+Alt+F10')
  assert.equal(st.record, false)
  assert.equal(st.kbpsOverride, 3200)
  assert.equal(st.mixer.mic.volume, 0.62)
  assert.equal(st.mixer.duck.amount, 9)
  assert.equal(st.mixer.music.route, 'viewers')
  await call('live_show_details', {
    tags: ['rehearsal', 'stream'],
    categoryId: '20',
    scheduledAt: '2035-01-01T10:00:00+01:00',
  })
  assert.equal((await inspect('show')).extras.categoryId, '20')
  await call('live_show_details', { broadcastId: 'unknown' }, true)
  await call('live_show_details', { categoryId: '0' }, true)
  const id = initial.plans[0].id
  fs.copyFileSync(path.join(plugin, 'assets', 'icon.png'), path.join(folder, 'thumb.png'))
  await act('planner', { op: 'edit', id, title: 'Edited', thumbnail: 'thumb.png', scene: 'main' })
  await act('planner', { op: 'edit', id, thumbnail: '../bad.png' }, true)
  await act('planner', { op: 'load', id })
  assert.equal((await studio()).title, 'Edited')
  assert.equal((await inspect('plans', { id })).plans.thumbnail, 'thumb.png')
  await call('live_production', { op: 'clearThumbnail' })
  assert.equal((await inspect('settings')).thumbnail, null)
  assert.ok(fs.existsSync(path.join(folder, 'thumb.png')))
  await call('live_production', { op: 'clearSource' })
  assert.equal((await studio()).sourceId, null)
  await call('live_set_source', { id: 'test:bars' })
  await act('planner', { op: 'load', id: 'missing' }, true)
  await act('planner', { op: 'remove', id })
  const poll = initial.polls[0].id
  await act('polls', { op: 'edit', id: poll, question: 'New question' })
  assert.equal((await inspect('polls')).saved[0].question, 'New question')
  await act('polls', { op: 'edit', id: poll, options: ['A', 'a'] }, true)
  await act('polls', { op: 'start', id: poll }, true)
  await act('polls', { op: 'remove', id: poll })
  const saved = JSON.parse(
    await act('script', { op: 'save', name: 'Practice', steps: [{ kind: 'wait', seconds: 10 }] }),
  )
  await act('script', { op: 'run', id: saved.id })
  assert.equal((await inspect('scripts')).running.scriptId, saved.id)
  await act('script', { op: 'stop' })
  for (let n = 0; n < 40 && (await inspect('scripts')).running; n++) await wait(100)
  await act('script', { op: 'remove', id: saved.id })
  await act('script', { op: 'save', name: 'Bad', steps: [{ kind: 'shell' }] }, true)
  await act('youtube', { op: 'schedule', id, confirmed: true }, true)
  await act('youtube', { op: 'upcoming' }, true)
  await call('live_chat_moderate', { op: 'delete', id: 'missing' }, true)
  await call('live_production', { op: 'break' }, true)
  await call('live_window', { page: 'computer' })
  await call('live_window', { page: 'accept' }, true)
  await call('live_computer', { op: 'cancelGoogle' })
  await call('live_computer', { op: 'changeGoogleClient' }, true)
  await call('live_computer', { op: 'downloadTool' }, true)
  await act('music', { op: 'add', paths: ['../private.mp3'] }, true)
  await act('intro', { op: 'set', path: 'C:/outside.mp4' }, true)
  fs.writeFileSync(path.join(folder, 'intro.mp4'), 'test')
  await act('intro', { op: 'set', path: 'intro.mp4' })
  await act('intro', { op: 'volume', volume: 0.45 })
  await act('intro', { op: 'play' })
  assert.equal((await inspect('media')).intro.armed, true)
  await act('intro', { op: 'stop' })
  await act('intro', { op: 'clear' })
  for (const name of ['one.wav', 'two.wav']) fs.writeFileSync(path.join(folder, name), 'test')
  await act('music', { op: 'add', paths: ['one.wav', 'two.wav'] })
  assert.equal((await inspect('media')).tracks.length, 2)
  await act('music', { op: 'move', index: 0, by: 1 })
  await act('music', { op: 'remove', index: 1 })
  await act('music', { op: 'clear' })
  const { deck } = JSON.parse(await call('live_deck_read', { structured: true }))
  await call('live_deck_press', { id: 'mic', revision: deck.revision + 1 }, true)
  await call('live_deck_press', { id: 'mic', revision: deck.revision })
  assert.equal((await studio()).mic, !initial.mic)
  await call('live_deck_press', { id: 'mic', revision: deck.revision })
  await call('live_defaults', { op: 'save' })
  await call('live_mixer', { mic: { volume: 1 } })
  await call('live_defaults', { op: 'reset' })
  assert.equal((await inspect('settings')).settings.mixer.mic.volume, 0.62)
  const scripted = JSON.parse(
    await act('script', { op: 'save', name: 'Reviewed', steps: [{ kind: 'chat', text: 'User review required' }] }),
  )
  assert.match(await act('script', { op: 'run', id: scripted.id }), /Awaiting/)
  assert.equal((await inspect('scripts')).running, null)
  assert.equal((await inspect('review')).pending.kind, 'studioAction')
  await call('live_computer', { op: 'signOut' }, true)
  await call('live_answer', { yes: true }, true)
  assert.equal((await studio()).phase, 'idle')
  assert.equal((await studio()).signedIn, false)
}
