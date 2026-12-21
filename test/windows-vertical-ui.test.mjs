import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { renderToStaticMarkup } from 'react-dom/server'
import * as React from 'react'

const require = createRequire(import.meta.url)
const compiled = await build({
  entryPoints: ['src/renderer/src/components/WindowsVertical.tsx'],
  bundle: true, platform: 'node', external: ['react'], write: false, format: 'cjs',
  loader: { '.css': 'empty' }
})

// Drive the real review handlers and pending effects one render at a time without
// a browser or Electron. The guide itself uses React's normal static renderer.
function fixture(patch) {
  const calls = []
  const pending = []
  const studio = {
    liveVerticalEvents: (...args) => {
      calls.push(['events', ...args])
      return new Promise(resolve => pending.push(resolve))
    },
    liveVerticalPick: (...args) => {
      calls.push(['pick', ...args])
      return new Promise(resolve => pending.push(resolve))
    },
    liveVerticalOptions: (...args) => {
      calls.push(['keys', ...args])
      return new Promise(resolve => pending.push(resolve))
    },
    liveOpen: async (...args) => { calls.push(['open', ...args]); return { ok: true } }
  }
  const storage = new Map()
  const hooks = []
  let index = 0, driving = false
  const runtime = {
    ...React,
    useState(initial) {
      if (!driving) return React.useState(initial)
      const i = index++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useEffect(effect, deps) {
      if (!driving) return React.useEffect(effect, deps)
      const i = index++
      if (hooks[i] && deps.every((d, j) => Object.is(hooks[i].deps[j], d))) return
      hooks[i]?.cleanup?.()
      hooks[i] = { deps, cleanup: effect() }
    }
  }
  const mod = {}
  const load = new Function('module', 'require', 'window', 'localStorage', compiled.outputFiles[0].text)
  load(mod, name => name === 'react' ? runtime : require(name), { studio }, {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  })
  const { VerticalReview, VerticalStatus, drawSceneGuide } = mod.exports
  const confirm = { id: 'review', verticalEvent: { id: 'event', title: 'Plans & progress' }, ...patch }
  let answer
  function render() {
    index = 0
    driving = true
    const node = VerticalReview({ pid: 'p', confirm, busy: false, view: { settings: { privacy: 'public' } }, answer, change: v => { answer = v } })
    driving = false
    const all = []
    function visit(n) {
      if (Array.isArray(n)) return n.forEach(visit)
      if (!React.isValidElement(n)) return
      all.push(n.props)
      visit(n.props.children)
    }
    visit(node)
    return {
      html: renderToStaticMarkup(node),
      format: value => all.find(p => p.id === 'ls-formats').onChange({ currentTarget: { value } }),
      key: value => all.find(p => p.id === 'ls-vertical-key').onChange({ currentTarget: { value } }),
      link: value => all.find(p => p.id === 'ls-studio-link').onChange({ currentTarget: { value } }),
      event: id => all.find(p => p['data-event'] === id),
      confirm: all.find(p => p.type === 'checkbox'),
      guide: all.find(p => p.layout),
      click: name => all.find(p => p.children === name).onClick()
    }
  }
  return {
    render, calls, pending, storage, drawSceneGuide,
    answer: () => answer,
    status: output => renderToStaticMarkup(VerticalStatus({ output }))
  }
}

test('Windows review requires a non-group Studio event and explicit per-format confirmation', async () => {
  assert.doesNotMatch(fixture({ verticalEvent: undefined }).render().html, /ls-formats/)
  assert.equal(fixture({ group: true }).render().html, '')
  const { render, calls, answer } = fixture()
  assert.match(render().html, /Widescreen only/)
  assert.equal(answer(), undefined)
  for (const [mode, label] of [['fit', 'Fit to phone width'], ['center', 'Center crop']]) {
    render().format(mode)
    assert.equal(answer(), null)
    const review = render()
    assert.ok(review.html.includes(label))
    assert.match(review.html, /Plans &amp; progress/)
    assert.equal(review.confirm.checked, false)
    review.confirm.onChange({ currentTarget: { checked: true } })
    assert.deepEqual(answer(), { mode, confirmed: true })
  }
  await render().click('YouTube Studio ↗')
  assert.deepEqual(calls, [['open', 'p', 'studio']])
  render().format('off')
  assert.equal(answer(), undefined)
})

test('Studio picker can refresh Stream now and scheduled entries and keeps Go live blocked until reviewed', async () => {
  const { render, answer, pending, calls } = fixture({ verticalEvent: undefined })
  const finding = render().click('Add 9:16 · Find stream')
  assert.equal(answer(), null)
  assert.deepEqual(calls, [['events', 'p', 'review']])
  pending.shift()({ ok: false, error: 'Check the channel' })
  await finding
  assert.match(render().html, /Check the channel/)
  const reload = render().click('Refresh events')
  const instant = { id: 'one', title: '<Live & now>', at: null, privacy: 'public', madeForKids: false, ready: true }
  pending.shift()({ ok: true, events: [
    instant, { ...instant, id: 'two', at: Date.parse('2030-01-03T08:00:00Z'), title: 'Scheduled', ready: false },
    { ...instant, id: 'three', privacy: 'private' }, { ...instant, id: 'four', madeForKids: true }
  ] })
  await reload
  const list = render()
  assert.match(list.html, /Stream now · &lt;Live &amp; now&gt;/)
  assert.match(list.html, /Scheduled/)
  assert.ok(list.event('two').disabled)
  assert.ok(list.event('three').disabled && list.event('four').disabled)
  await list.event('two').onClick()
  assert.equal(calls.length, 2)
  const select = list.event('one').onClick()
  assert.deepEqual(calls.at(-1), ['pick', 'p', 'review', 'one'])
  assert.ok(render().event('one').disabled)
  pending.shift()({ ok: false, error: 'The event changed' })
  await select
  assert.match(render().html, /The event changed/)
  assert.equal(answer(), null)
  render().click('Cancel')
  assert.equal(answer(), undefined)
})

test('empty list offers off-air preview and exact link lookup without selecting or starting', async () => {
  const { render, answer, pending, calls, storage } = fixture({ verticalEvent: undefined })
  const finding = render().click('Add 9:16 · Find stream')
  pending.shift()({ ok: true, events: [] })
  await finding
  assert.match(render().html, /No waiting events/)
  render().click('Preview 9:16 off air')
  assert.match(render().html, /Off-air preview/)
  assert.equal(render().guide.mode, 'custom')
  assert.equal(answer(), null)
  render().link('https://invalid.test/watch?v=Studio-ID_1')
  await render().click('Look up')
  assert.match(render().html, /11-character video ID/)
  assert.equal(calls.length, 1)
  render().link('https://studio.youtube.com/video/Studio-ID_1/livestreaming?secret=private')
  const lookup = render().click('Look up')
  assert.deepEqual(calls.at(-1), ['events', 'p', 'review', 'Studio-ID_1'])
  const item = { id: 'Studio-ID_1', title: 'Reviewed', at: null, privacy: 'public', madeForKids: false, ready: true }
  pending.shift()({ ok: true, events: [item] })
  await lookup
  assert.equal(calls.length, 2)
  assert.equal(answer(), null)
  assert.doesNotMatch(render().html, /secret=|Off-air preview/)
  assert.equal(storage.size, 0)
  const pick = render().event(item.id).onClick()
  assert.deepEqual(calls.at(-1), ['pick', 'p', 'review', item.id])
  pending.shift()({ ok: true })
  await pick
  assert.equal(answer(), null)
})

test('a fresh Stream now review requires dual approval and cannot silently fall back to widescreen', () => {
  const { render, answer } = fixture({ verticalRequired: true, verticalEvent: { id: 'one', title: 'Stream', at: null } })
  const review = render()
  assert.match(review.html, /Stream now can reach the Shorts feed/)
  assert.doesNotMatch(review.html, /Widescreen only/)
  assert.equal(review.confirm.disabled, true)
  review.format('fit')
  assert.equal(answer(), null)
  render().confirm.onChange({ currentTarget: { checked: true } })
  assert.deepEqual(answer(), { mode: 'fit', confirmed: true })
})

test('custom review ignores stale replies, requires a unique assigned key, and persists only geometry', async () => {
  const { render, calls, pending, answer, storage } = fixture()
  render().format('custom')
  assert.equal(render().confirm.disabled, true)
  assert.deepEqual(calls, [['keys', 'p', 'review']])
  render().format('fit')
  render().format('custom')
  render()
  pending.shift()({ ok: true, options: [{ id: 'old', title: 'Stale' }] })
  await Promise.resolve()
  assert.doesNotMatch(render().html, /Stale/)
  pending.shift()({ ok: true, options: [
    { id: 'a', title: 'Portrait' }, { id: 'b', title: 'Portrait ' }, { id: 'good', title: 'Phone' }
  ] })
  await Promise.resolve()
  assert.match(render().html, /duplicate keys/)
  render().key('a')
  assert.ok(render().confirm.disabled)
  render().key('good')
  assert.equal(answer(), null)
  const review = render()
  assert.equal(review.confirm.disabled, false)
  review.confirm.onChange({ currentTarget: { checked: true } })
  assert.deepEqual(answer(), { mode: 'custom', confirmed: true, streamId: 'good', portrait: review.guide.layout })
  const changed = { ...review.guide.layout, crop: 0.8 }
  render().guide.change(changed, true)
  assert.deepEqual([...storage.values()].map(v => JSON.parse(v)), [changed])
  assert.equal(answer(), null)
  render().confirm.onChange({ currentTarget: { checked: true } })
  assert.deepEqual(answer().portrait, changed)
  render().click('Refresh keys')
  assert.equal(answer(), null)
  assert.ok(render().confirm.disabled)
  pending.shift()({ ok: false, error: 'Check the channel' })
  await Promise.resolve()
  assert.match(render().html, /Check the channel/)
  assert.ok(render().confirm.disabled)
})

test('Windows status distinguishes configured formats from verified delivery and surfaces errors', () => {
  const { status } = fixture()
  assert.match(status({ mode: 'fit', receiving: true }), /One feed/)
  assert.match(status({ mode: 'custom' }), /unverified/)
  assert.match(status({ mode: 'custom', receiving: true }), /YouTube receiving 9:16/)
  const interrupted = status({ mode: 'custom', receiving: true, issue: 'Disconnected' })
  assert.match(interrupted, /role="alert".*Disconnected/)
  assert.doesNotMatch(interrupted, /receiving/)
})

test('guide crops the thumbnail to exclude Dynamic and shows the camera only once', () => {
  const { drawSceneGuide } = fixture()
  const scene = {
    layout: {
      screen: { tilt: { on: false } }, camera: { on: true, box: { x: 0.6, y: 0.55, w: 0.3, h: 0.3 } },
      banner: { on: false }, order: ['screen', 'camera', 'banner'], background: '#101821'
    },
    canvas: { width: 1280, height: 720 },
    screenAspect: 16 / 9, cameraAspect: 16 / 9, screenCrop: { w: 0.8, h: 1 }, screenThumb: 'available'
  }
  const image = Object.freeze({ naturalWidth: 1600, naturalHeight: 720 })
  const camera = Object.freeze({ width: 640, height: 360, classList: { contains: () => false } })
  const panel = { querySelector: s => s.includes('camera-video') ? camera : s.includes('review-preview') ? image : null }
  const context = (width, height) => ({
    canvas: { width, height }, draws: [],
    save() {}, restore() {}, translate() {}, scale() {}, fillRect() {}, beginPath() {}, roundRect() {}, clip() {},
    drawImage(...args) { this.draws.push(args) }
  })
  const program = context(640, 360)
  const portrait = context(270, 480)
  const drawCamera = drawSceneGuide(program, panel, { sourceId: 'screen', scene }, true)
  assert.deepEqual(program.draws, [[image, 0, 0, 1280, 720, 0, 0, 1280, 720]])
  drawCamera(portrait, { x: 0, y: 240, w: 270, h: 240 })
  assert.deepEqual(portrait.draws.map(a => a[0]), [camera])
  const wide = context(640, 360)
  drawSceneGuide(wide, panel, { sourceId: 'screen', scene }, false)
  assert.deepEqual(wide.draws.map(a => a[0]), [image, camera])
  const mainCam = context(640, 360)
  assert.equal(drawSceneGuide(mainCam, panel, { sourceId: null, scene }, true), undefined)
  assert.deepEqual(mainCam.draws.map(a => a[0]), [camera])
  scene.layout.camera.box = { x: 0, y: 0, w: 1, h: 1 }
  const full = context(640, 360)
  assert.equal(drawSceneGuide(full, panel, { sourceId: 'screen', scene }, true), undefined)
  assert.deepEqual(full.draws.map(a => a[0]), [camera])
})
