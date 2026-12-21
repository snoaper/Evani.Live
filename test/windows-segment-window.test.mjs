import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'

const b = await build({
  entryPoints: ['src/main/segmentWindow.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
})
const { SegmentWindow } = await import(
  'data:text/javascript;base64,' + Buffer.from(b.outputFiles[0].text).toString('base64')
)

// A fake HWND and network layer. No browser process, devices or requests.
function fixture() {
  const show = new SegmentWindow()
  const state = {
    loads: [],
    created: 0,
    focus: 0,
    addresses: ['8.8.8.8'],
    area: { x: 0, y: 0, width: 3440, height: 1440 },
  }
  const session = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(fn) {
      this.check = fn
    },
    setDevicePermissionHandler(fn) {
      this.device = fn
    },
    setDisplayMediaRequestHandler(fn) {
      this.display = fn
    },
    setPermissionRequestHandler(fn) {
      this.permission = fn
    },
    clearStorageData: async () => {
      state.cleared = true
    },
    resolveHost: async () => ({ endpoints: state.addresses.map((address) => ({ address })) }),
    webRequest: {
      onHeadersReceived(fn) {
        state.headers = fn
      },
      onBeforeRequest(fn) {
        state.allow = fn
      },
    },
  })
  const request = (url, resourceType = 'mainFrame') =>
    new Promise((resolve) => state.allow({ url, resourceType }, ({ cancel }) => resolve(!cancel)))
  const wc = Object.assign(new EventEmitter(), {
    session,
    isDestroyed: () => !!state.destroyed,
    setAudioMuted(value) {
      state.muted = value
    },
    setWebRTCIPHandlingPolicy(value) {
      state.policy = value
    },
    setWindowOpenHandler(fn) {
      state.open = fn
    },
    navigationHistory: {
      clear() {
        state.clearedHistory = true
      },
    },
    getURL: () => state.url,
    stop() {
      state.stopped = true
    },
  })
  const win = Object.assign(new EventEmitter(), {
    webContents: wc,
    removeMenu() {},
    getMediaSourceId: () => 'window:322001:0',
    getNativeWindowHandle() {
      const bytes = Buffer.alloc(8)
      bytes.writeBigUInt64LE(322001n)
      return bytes
    },
    setBounds(bounds) {
      state.bounds = bounds
    },
    showInactive() {
      state.shown = true
    },
    show() {
      state.shown = true
    },
    focus() {
      state.focus++
    },
    restore() {
      state.minimized = false
    },
    isMinimized: () => !!state.minimized,
    isVisible: () => !!state.shown,
    isDestroyed: () => !!state.destroyed,
    destroy() {
      state.destroyed = true
      this.emit('closed')
    },
    async loadURL(url) {
      state.loads.push(url)
      if (!(await request(url))) throw Error('private page data')
      if (state.hang && url.startsWith('https:')) return new Promise(() => {})
      state.url = url
    },
  })
  show.configure({
    studio: {
      isDestroyed: () => false,
      isFocused: () => true,
      moveAbove(id) {
        state.above = id
      },
    },
    display: () => ({ workArea: state.area }),
    create(options) {
      state.options = options
      state.created++
      return win
    },
  })
  const blocked = (target, event, payload = {}) => {
    let stopped = false
    target.emit(event, {
      ...payload,
      preventDefault() {
        stopped = true
      },
    })
    return stopped
  }
  return { show, win, wc, state, session, request, blocked }
}

test('the prepared Windows show window fills a 16:9 frame and preserves its selectable, independent HWND', async () => {
  const { show, win, wc, state, session, blocked } = fixture()
  assert.equal(show.ready(), false)
  await show.prepare()
  await show.prepare()
  assert.equal(state.created, 1)
  assert.equal(state.loads.length, 1)
  assert.match(state.loads[0], /^data:text\/html/)
  assert.equal(show.sourceId(), 'window:322001')
  assert.equal(state.focus, 0)
  assert.equal(state.above, 'window:322001:0')
  assert.equal(state.muted, true)
  const { webPreferences: p, ...options } = state.options
  assert.ok(!options.parent && !options.show && !options.frame && !options.alwaysOnTop)
  assert.equal(options.width, 2560)
  assert.equal(options.height, 1440)
  assert.ok(!p.preload && !p.nodeIntegration && !p.nodeIntegrationInWorker && !p.webviewTag && !p.devTools)
  assert.ok(p.contextIsolation && p.sandbox && p.webSecurity && p.disableDialogs && !p.partition.startsWith('persist:'))
  assert.equal(state.open().action, 'deny')
  assert.ok(
    blocked(win, 'page-title-updated') && blocked(wc, 'will-attach-webview') && blocked(session, 'will-download'),
  )
  assert.equal(session.check(), false)
  assert.equal(session.device(), false)
  session.permission(wc, 'media', (allow) => assert.equal(allow, false))
  session.display({}, (v) => assert.deepEqual(v, {}))
  state.area = { x: 0, y: 0, width: 2560, height: 1440 }
  assert.equal(show.bringForward(), true)
  assert.deepEqual(state.bounds, { x: 0, y: 0, width: 2560, height: 1440 })
  assert.equal(state.focus, 1)
  show.setOnAir(true)
  assert.equal(state.muted, true)
  show.close()
  assert.ok(state.destroyed && state.cleared)
  assert.equal(show.sourceId(), undefined)
})

test('only approved public HTTPS game pages load and a resume preserves the same game state and handle', async () => {
  const { show, state, request, blocked, wc } = fixture()
  await show.prepare()
  const link = 'https://play.example.org/game'
  await assert.rejects(show.navigate(link, () => false))
  for (const url of [
    'file:///C:/test',
    'http://example.org',
    'https://user@example.org',
    'https://127.1/',
    'https://[::1]/',
    'https://localhost/',
    'https://camera.local/',
    'https://demo.example.org:8080/',
    'evani://studio/',
  ]) {
    await assert.rejects(show.navigate(url))
  }
  assert.equal(state.loads.length, 1)
  await show.navigate(link)
  assert.equal(state.muted, true)
  for (const statusCode of [204, 205, 404, 503]) {
    state.headers({ resourceType: 'mainFrame', statusCode }, ({ cancel }) => assert.equal(cancel, true))
  }
  state.headers({ resourceType: 'mainFrame', statusCode: 200 }, ({ cancel }) => assert.equal(cancel, false))
  state.headers({ resourceType: 'script', statusCode: 404 }, ({ cancel }) => assert.equal(cancel, false))
  show.setOnAir(true)
  assert.equal(state.muted, false)
  await show.navigate(link)
  assert.equal(state.loads.length, 2)
  assert.equal(state.focus, 0)
  assert.ok(state.clearedHistory)
  assert.ok(blocked(wc, 'will-navigate', { url: 'file:///C:/test' }))
  assert.ok(blocked(wc, 'will-frame-navigate', { isMainFrame: true, url: link }))
  assert.ok(blocked(wc, 'will-redirect', { isMainFrame: true, url: 'https://other.example.org/login' }))
  assert.ok(!blocked(wc, 'will-redirect', { isMainFrame: true, url: link + '/' }))
  assert.equal(await request('https://cdn.example.org/game.js', 'script'), true)
  assert.equal(await request('wss://games.example.org/messages', 'webSocket'), true)
  assert.equal(await request('http://127.0.0.1:41783', 'xhr'), false)
  assert.equal(await request('file:///C:/test', 'image'), false)
  assert.equal(await request('evani://studio', 'xhr'), false)
  for (const address of [
    '10.0.0.1',
    '127.0.0.1',
    '192.168.3.8',
    '169.254.10.3',
    '::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ]) {
    state.addresses = ['8.8.8.8', address]
    assert.equal(await request('https://cdn.example.org/game.js', 'script'), false)
  }
  await assert.rejects(show.navigate(link + '?private'), (e) => !e.message.includes('private'))
  assert.match(state.loads.at(-1), /^data:text\/html/)
  assert.equal(state.muted, true)
  state.minimized = true
  assert.equal(show.sourceId(), undefined)
  await assert.rejects(show.navigate(link))
  assert.equal(show.bringForward(), true)
  assert.equal(show.sourceId(), 'window:322001')
  show.close()
})

test('a revoked shot interrupts an unfinished load and never unmutes it', async () => {
  const { show, state } = fixture()
  await show.prepare()
  state.hang = true
  let approved = true
  const pending = show.navigate('https://game.example.org/', () => approved)
  await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(show.navigate('https://other.example.org/'), /still loading/)
  approved = false
  await assert.rejects(pending, /could not open/)
  assert.ok(state.stopped && state.muted)
  assert.match(state.loads.at(-1), /^data:text\/html/)
  show.setOnAir(true)
  assert.equal(state.muted, true)
  show.close()
})
