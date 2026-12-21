import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { setImmediate as flush } from 'node:timers/promises'

const script = buildSync({
  entryPoints: ['preview/showWindow.ts'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  write: false,
}).outputFiles[0].text
const host = 'http://127.0.0.1:41783'
const first = 'https://games.example/a?mode=play#first'
const second = 'https://other.example/b'

function fixture(t, { loading = false, support = true, denied = false } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const active = { isActive: true }
  const windows = []
  function open() {
    const nodes = new Map()
    const node = () =>
      Object.assign(new EventTarget(), {
        setAttribute(key, value) {
          this[key] = value
        },
        replaceChildren(child) {
          this.child = child
        },
        focus: t.mock.fn(),
      })
    for (const id of ['stage', 'tools', 'full', 'hint', 'external']) nodes.set(id, node())
    const doc = Object.assign(new EventTarget(), {
      readyState: 'complete',
      getElementById: (id) => nodes.get(id),
      createElement(tag) {
        assert.equal(tag, 'iframe')
        return node()
      },
      documentElement: {
        requestFullscreen: t.mock.fn(async () => {
          if (denied) throw Error('disabled')
          doc.fullscreenElement = doc.documentElement
          doc.dispatchEvent(new Event('fullscreenchange'))
        }),
      },
      exitFullscreen: t.mock.fn(async () => {
        doc.fullscreenElement = null
        doc.dispatchEvent(new Event('fullscreenchange'))
      }),
    })
    const mediaDevices = support ? { setCaptureHandleConfig: t.mock.fn() } : {}
    const tab = Object.assign(new EventTarget(), {
      location: { href: loading ? 'about:blank' : host + '/show-window' },
      opener: studio,
      document: doc,
      navigator: { mediaDevices },
      focus: t.mock.fn(),
      close: t.mock.fn(() => {
        tab.closed = true
      }),
    })
    windows.push(tab)
    return tab
  }
  const studio = Object.assign(new EventTarget(), {
    navigator: { userActivation: active },
    location: new URL(host),
    open: t.mock.fn(open),
  })
  const module = { exports: {} }
  new Function('module', 'window', script)(module, studio)
  const { createShowWindow, serveShowWindow } = module.exports
  const stage = createShowWindow()
  const current = () => windows.at(-1)
  const node = (id) => current().document.getElementById(id)
  const frame = () => node('stage').child
  const config = () => current().navigator.mediaDevices.setCaptureHandleConfig.mock.calls[0].arguments[0]
  return {
    stage,
    serveShowWindow,
    active,
    studio,
    windows,
    current,
    node,
    frame,
    config,
    tick: (ms) => t.mock.timers.tick(ms),
  }
}

test('show page has its own strict document policy, a clean viewport and a manual fallback for embedded games', (t) => {
  const { serveShowWindow } = fixture(t)
  const response = { writeHead: t.mock.fn(() => response), end: t.mock.fn() }
  for (const [url, method] of [
    ['/', 'GET'],
    ['/show-window?link=' + first, 'GET'],
    ['/show-window', 'POST'],
  ]) {
    assert.equal(serveShowWindow({ url, method }, response), false)
  }
  assert.equal(serveShowWindow({ url: '/show-window', method: 'GET' }, response), true)
  const [status, headers] = response.writeHead.mock.calls[0].arguments
  assert.equal(status, 200)
  assert.match(
    headers['Content-Security-Policy'],
    /default-src 'none'.*script-src 'none'.*frame-src https:;.*frame-ancestors 'none'/,
  )
  assert.match(headers['Permissions-Policy'], /camera=\(\), microphone=\(\), display-capture=\(\)/)
  assert.equal(headers['Referrer-Policy'], 'no-referrer')
  const [html] = response.end.mock.calls[0].arguments
  assert.match(html, /Evani show window/)
  assert.match(html, /main,iframe\{width:100%;height:100%/)
  assert.match(html, /Some sites block embedding/)
  assert.match(html, /target="_blank" rel="noopener noreferrer"/)
  assert.doesNotMatch(html, /<script|<iframe|games\.example/)
  assert.equal(serveShowWindow({ url: '/show-window', method: 'HEAD' }, response), true)
  assert.equal(response.end.mock.calls[1].arguments[0], undefined)
})

test('Prepare opens once, severs opener and loads only the latest approved URL after initial navigation', (t) => {
  const { stage, studio, current, frame, tick, active } = fixture(t, { loading: true })
  stage.prepare(first)
  assert.equal(stage.ready(), false)
  assert.equal(current().opener, null)
  assert.deepEqual(studio.open.mock.calls[0].arguments, ['/show-window', '_blank'])
  assert.equal(frame(), undefined)
  stage.prepare(second)
  assert.equal(studio.open.mock.callCount(), 1)
  active.isActive = false
  current().location.href = host + '/show-window'
  tick(50)
  assert.equal(stage.ready(), true)
  assert.equal(frame().src, second)
  assert.equal(frame().sandbox, 'allow-scripts allow-same-origin allow-pointer-lock')
  assert.doesNotMatch(frame().sandbox, /allow-top-navigation|allow-popups|allow-forms|allow-downloads/)
  assert.match(frame().allow, /camera 'none'; microphone 'none'; display-capture 'none'/)
  assert.equal(frame().referrerPolicy, 'no-referrer')
  assert.equal(frame().focus.mock.callCount(), 1)
})

test('Next and Resume reuse the same tab, only a new link replaces the game frame', (t) => {
  const { stage, current, windows, frame, node } = fixture(t)
  assert.throws(() => stage.show(first), /Show lineup/)
  assert.equal(windows.length, 0)
  stage.prepare(first)
  const initial = frame()
  stage.show(first)
  stage.show('HTTPS://GAMES.EXAMPLE:443/a?mode=play#first')
  assert.equal(initial, frame())
  assert.equal(initial.focus.mock.callCount(), 3)
  assert.equal(node('external').href, first)
  stage.show(second)
  assert.notEqual(initial, frame())
  assert.equal(node('external').href, second)
  assert.equal(frame().src, second)
  assert.equal(windows.length, 1)
  assert.equal(current().focus.mock.callCount(), 4)
  current().closed = true
  assert.equal(stage.ready(), false)
  assert.throws(() => stage.show(first), /Show lineup/)
  assert.equal(windows.length, 1)
})

test('invalid links, inactive gestures and blocked tabs never navigate or silently open another page', (t) => {
  const { stage, active, studio, windows, frame } = fixture(t)
  for (const url of [
    '',
    'javascript:alert(1)',
    'http://a.test/',
    'https://user:password@a.test',
    'https://evil.test\\@a.test',
    'https://127.0.0.1:41783/',
  ])
    assert.throws(() => stage.prepare(url), /HTTPS/)
  active.isActive = false
  assert.throws(() => stage.prepare(first), /Click/)
  assert.equal(studio.open.mock.callCount(), 0)
  active.isActive = true
  studio.open.mock.mockImplementationOnce(() => null)
  assert.throws(() => stage.prepare(first), /blocked/)
  assert.equal(stage.ready(), false)
  stage.prepare(first)
  active.isActive = false
  assert.throws(() => stage.show(second), /Click/)
  assert.equal(frame().src, first)
  assert.equal(windows.length, 1)
})

test('full screen uses a button in the stage, never auto-enters and handles denial', async (t) => {
  for (const denied of [true, false]) {
    const { stage, current, node } = fixture(t, { denied })
    stage.prepare(first)
    const doc = current().document
    const button = node('full')
    assert.equal(doc.documentElement.requestFullscreen.mock.callCount(), 0)
    button.dispatchEvent(new Event('click'))
    await flush()
    if (denied) assert.match(node('hint').textContent, /unavailable/)
    else {
      assert.equal(button.textContent, 'Exit full screen')
      button.dispatchEvent(new Event('click'))
      await flush()
      assert.equal(doc.exitFullscreen.mock.callCount(), 1)
    }
    t.mock.timers.reset()
  }
})

test('capture matching requires a live browser video track, exact per-tab handle and studio origin', (t) => {
  const { stage, config } = fixture(t)
  stage.prepare(first)
  const { handle, permittedOrigins, exposeOrigin } = config()
  assert.match(handle, /^[\da-f-]{36}$/)
  assert.deepEqual(permittedOrigins, [host])
  assert.equal(exposeOrigin, true)
  const track = {
    kind: 'video',
    readyState: 'live',
    getSettings: () => ({ displaySurface: 'browser' }),
    getCaptureHandle: () => ({ origin: host, handle }),
  }
  assert.equal(stage.matches(track), true)
  for (const value of [null, { handle, origin: 'https://games.example' }, { handle: 'wrong', origin: host }])
    assert.equal(stage.matches({ ...track, getCaptureHandle: () => value }), false)
  assert.equal(stage.matches({ ...track, readyState: 'ended' }), false)
  assert.equal(stage.matches({ ...track, kind: 'audio' }), false)
  assert.equal(stage.matches({ ...track, getCaptureHandle: undefined }), undefined)
  assert.equal(stage.matches({ ...track, getSettings: () => ({ displaySurface: 'window' }) }), undefined)
  stage.show(second)
  assert.equal(stage.matches(track), true)
  stage.close()
  stage.prepare(first)
  assert.notEqual(config().handle, handle)
  assert.equal(stage.matches(track), false)
})

test('unsupported capture handles require the manual picker, unrelated tabs cannot be controlled or closed', (t) => {
  const { stage, current, studio } = fixture(t, { support: false })
  stage.prepare(first)
  assert.equal(stage.matches({ kind: 'video', readyState: 'live' }), undefined)
  const prior = current()
  prior.location.href = 'https://navigated.example'
  assert.equal(stage.ready(), false)
  assert.throws(() => stage.show(second), /Show lineup/)
  stage.close()
  assert.equal(prior.close.mock.callCount(), 0)
  stage.prepare(second)
  studio.dispatchEvent(new Event('pagehide'))
  assert.equal(current().closed, true)
  assert.equal(stage.ready(), false)
})
