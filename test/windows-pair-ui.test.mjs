import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { build } from 'esbuild'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Use the real Windows components with a local IPC recorder. No Electron,
// webcam, network or stream is needed to exercise the scene controls.
const bundle = (await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { default as Studio, ReviewModal } from './src/renderer/src/components/LiveStudio'
      export { default as Layout } from './src/renderer/src/components/LiveLayoutPanel'
      export { drawSceneGuide } from './src/renderer/src/components/WindowsVertical'
      export { DEFAULT_LIVE_SETTINGS } from './src/shared/liveStream'
      export { DEFAULT_LAYOUT, STANDARD_SCENES, pairLayout, cleanScenes, mainPictureOf, relayPlan } from './src/shared/liveLayout'
      export { scenesWithCamera } from './src/shared/liveCameraFollow'
      export { readyChecks } from './src/shared/liveGoLive'
    `,
  },
  bundle: true, platform: 'node', external: ['react', 'react-dom'], format: 'cjs',
  plugins: [{ name: 'no-audio', setup(b) {
    b.onResolve({ filter: /liveMusicEngine$/ }, args => ({ external: true, path: args.path }))
  } }],
  write: false, loader: { '.css': 'empty' }
})).outputFiles[0].text
const require = createRequire(import.meta.url)
const load = new Function('module', 'require', 'window', bundle)
const mod = {}
const deps = name => name.endsWith('liveMusicEngine') ? {} : require(name)
load(mod, deps, { studio: {} })
const { Layout, ReviewModal, drawSceneGuide, DEFAULT_LIVE_SETTINGS, DEFAULT_LAYOUT, STANDARD_SCENES, pairLayout } = mod.exports
const first = 'webcam:61', second = 'webcam:62'
const cameras = [
  { id: first, title: 'Face camera' }, { id: second, title: 'Desk camera' },
  { id: 'phone:0', title: 'Phone' }, { id: 'webcam:63', title: 'Spare camera' },
]
function view(paired = true) {
  const pair = { id: 'two-cameras', name: 'Two cameras' }
  return {
    phase: 'idle',
    settings: { ...DEFAULT_LIVE_SETTINGS, cameraId: first },
    sources: [{ id: 'screen:1', title: 'Private desktop' }],
    sourceId: 'screen:1',
    scene: {
      cameras: [...cameras],
      sceneRevision: 7,
      sceneId: paired ? pair.id : 'screen-only',
      scenes: paired ? [...STANDARD_SCENES, pair] : STANDARD_SCENES,
      layout: paired ? pairLayout(first, second) : DEFAULT_LAYOUT,
      canvas: { width: 1920, height: 1080 }, cameraAspect: 16 / 9, screenAspect: 16 / 9,
      screenThumb: 'private-desktop.png', templates: [], keyProblems: [], data: [],
    },
    camera: { choices: cameras, test: { state: 'idle' }, session: { sourceId: first, previewUrl: 'fake' } },
    youtube: { signedIn: true }, meta: { title: 'Test show', description: '' },
    stats: {}, tool: { state: 'ready' }, mics: [],
  }
}

// Invoke only the studio shell and the chooser, leaving effects (including
// preview startup) unmounted. Keep their hook state across simulated clicks.
function controls(snapshot) {
  const calls = []
  const hooks = []
  let index = 0
  const runtime = {
    ...React,
    useState(initial) {
      const i = index++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useRef(current) { return { current } }, useEffect() {}, useLayoutEffect() {},
  }
  const mod = {}
  const studio = { liveScene: async (...args) => { calls.push(args); return { ok: true } } }
  load(mod, name => name === 'react' ? runtime : deps(name), { studio })
  return { calls, render() {
    index = 0
    const { props } = mod.exports.Studio({
      view: snapshot, pid: 'p', busy: {}, home: {}, act: (_, fn) => fn(), setPreviewBreak() {},
      onEditScenes: () => calls.push('editor')
    })
    const tools = React.Children.toArray(props.sceneTools(() => calls.push('close')).props.children)
    const tool = tools.find(t => t.props.choose)
    const manager = tools.find(t => t.props.run)
    const picker = tool.type(tool.props)
    const form = manager.type(manager.props)
    const all = []
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!React.isValidElement(node)) return
      all.push(node)
      visit(node.props.children)
    }
    visit(picker)
    const selection = all.splice(0)
    visit(form)
    return {
      ...props, html: renderToStaticMarkup(picker), actions: renderToStaticMarkup(form),
      target: all.find(el => el.type === 'select')?.props,
      select: selection.find(el => el.type === 'select')?.props,
      submit: selection.find(el => el.type === 'button')?.props,
      action: label => all.find(el => el.type === 'button' && el.props.children === label)?.props,
      input: all.find(el => el.type === 'input')?.props,
      commit: () => all.find(el => el.type === 'form').props.onSubmit({ preventDefault() {} }),
    }
  } }
}

test('Pairing requires a distinct local webcam and an explicit choice, then uses ordinary scene switching', () => {
  const snapshot = view(false)
  const { calls, render } = controls(snapshot)
  const setup = render()
  assert.equal(setup.scenes.some(s => s.id === 'two-cameras'), false)
  assert.equal(setup.submit.disabled, true)
  assert.match(setup.html, /Desk camera/)
  assert.doesNotMatch(setup.html, /Phone|option value="webcam:61"/)
  setup.select.onChange({ currentTarget: { value: second } })
  assert.deepEqual(calls, [])
  assert.equal(render().submit.disabled, false)
  snapshot.scene.cameras = cameras.slice(0, 1)
  assert.match(render().html, /Connect a second webcam/)
  snapshot.scene.cameras = cameras
  render().submit.onClick()
  assert.deepEqual(calls, ['close', ['p', { op: 'pair', id: second }]])

  const paired = controls(view())
  const active = paired.render()
  assert.equal(active.cameraPair, true)
  assert.match(active.source, /Face camera · Desk camera/)
  assert.doesNotMatch(active.source, /Private desktop/)
  assert.equal(active.scenes.find(s => s.id === 'two-cameras').name, 'Two cameras')
  assert.equal(active.submit.disabled, true)
  active.select.onChange({ currentTarget: { value: 'webcam:63' } })
  paired.render().submit.onClick()
  active.pick('camera-only')
  assert.deepEqual(paired.calls, ['close', ['p', { op: 'pair', id: 'webcam:63' }], ['p', { op: 'pick', id: 'camera-only' }]])
})

test('Windows Scenes menu uses saved names, edits the current setup, and confirms destructive actions', () => {
  const snapshot = view(false)
  snapshot.scene.scenes = STANDARD_SCENES.map(s => s.id === 'screen-only' ? { ...s, name: 'Games' } : s)
  const { calls, render } = controls(snapshot)
  assert.equal(render().scenes.find(s => s.id === 'screen-only').name, 'Games')
  render().action('Edit scene').onClick()
  assert.deepEqual(calls.splice(0), ['close', 'editor'])
  render().action('Add scene').onClick()
  assert.equal(render().action('Add scene').disabled, true)
  render().input.onChange({ currentTarget: { value: '  Demo   table ' } })
  render().commit()
  assert.deepEqual(calls.splice(0), [['p', { op: 'add', id: 'screen-only', name: 'Demo table' }]])
  render().action('Rename').onClick()
  assert.equal(render().input.value, 'Games')
  render().input.onChange({ currentTarget: { value: 'Model Wars' } })
  render().commit()
  assert.deepEqual(calls.splice(0), [['p', { op: 'rename', id: 'screen-only', name: 'Model Wars' }]])
  render().action('Delete scenes').onClick()
  assert.equal(render().action('Delete').disabled, true)
  render().target.onChange({ currentTarget: { value: 'screen-only' } })
  assert.match(render().actions, /Delete “Games”\? This will switch the preview/)
  assert.deepEqual(calls, [])
  render().commit()
  assert.deepEqual(calls, [['p', { op: 'remove', id: 'screen-only', confirmed: true, revision: 7 }]])
  const pair = controls({ ...view(), phase: 'live' })
  assert.equal(pair.render().action('Add scene').disabled, true)
  pair.render().action('Delete scenes').onClick()
  assert.match(pair.render().actions, /<option value="two-cameras" disabled=""/)
  pair.render().target.onChange({ currentTarget: { value: 'two-cameras' } })
  pair.render().commit()
  assert.deepEqual(pair.calls, [])
})

test('Windows cleanup deletes inactive and unavailable scenes without picking them and discards stale choices', () => {
  const snapshot = { ...view(), phase: 'live' }
  snapshot.scene.sceneId = 'screen-only'
  snapshot.scene.layout = DEFAULT_LAYOUT
  snapshot.scene.cameras = []
  const { calls, render } = controls(snapshot)
  render().action('Delete scenes').onClick()
  const choose = value => render().target.onChange({ currentTarget: { value } })
  choose('screen-only')
  assert.match(render().actions, /switch the scene on air/)
  choose('two-cameras')
  assert.match(render().actions, /Delete “Two cameras”\? The current scene will stay/)
  assert.deepEqual(calls, [])
  snapshot.scene.sceneRevision++
  assert.equal(render().target.value, '')
  render().commit()
  assert.deepEqual(calls, [])
  choose('two-cameras')
  render().commit()
  assert.deepEqual(calls.splice(0), [['p', { op: 'remove', id: 'two-cameras', confirmed: true, revision: 8 }]])
  snapshot.scene.scenes = STANDARD_SCENES
  snapshot.scene.sceneRevision++
  assert.equal(render().target.value, '')
  choose('camera-only')
  render().commit()
  assert.deepEqual(calls, [['p', { op: 'remove', id: 'camera-only', confirmed: true, revision: 9 }]])
})

test('Paired stage never mounts a desktop, even for an incomplete saved pair', () => {
  const render = view => renderToStaticMarkup(React.createElement(Layout, { view, mode: 'studio', busy: {} }))
  const snapshot = view()
  for (const phase of ['idle', 'starting', 'live']) {
    snapshot.phase = phase
    const html = render(snapshot)
    assert.match(html, /live-stage-camera-video/)
    assert.match(html, /live-stage-second-video/)
    assert.match(html, /Face camera/)
    assert.match(html, /Desk camera/)
    assert.equal(html.match(/width:50%;height:100%/g).length, 2)
    assert.equal(html.match(/object-fit:cover/g).length, 2)
    assert.doesNotMatch(html, /private-desktop|live-stage-feed|live-stage-screen|live-stage-picture/)
  }
  snapshot.scene.layout = pairLayout(null, null)
  assert.doesNotMatch(render(snapshot), /private-desktop|live-stage-feed/)
  const normal = render(view(false))
  assert.match(normal, /private-desktop/)
  assert.doesNotMatch(normal, /live-stage-second/)
})

test('Review shows named cameras in place of the previous desktop thumbnail', () => {
  const html = renderToStaticMarkup(React.createElement(ReviewModal, { view: view(), startScene: '', busy: {} }))
  assert.match(html, /ls-review-pair/)
  assert.match(html, /Face camera/)
  assert.match(html, /Desk camera/)
  assert.doesNotMatch(html, /private-desktop|Private desktop/)
  const missing = view()
  missing.scene.cameras = cameras.slice(0, 1)
  const invalid = renderToStaticMarkup(React.createElement(ReviewModal, { view: missing, startScene: '', busy: {} }))
  assert.match(invalid, /Camera 2 unavailable/)
  assert.match(invalid, /Back to Studio/)
  assert.doesNotMatch(invalid, /Use whole screen|Choose another source/)
})

test('only an explicit pair scene restores both cameras, never a desktop or a duplicate camera', () => {
  const { cleanScenes, mainPictureOf, relayPlan, scenesWithCamera, readyChecks } = mod.exports
  const snapshot = view()
  snapshot.sourceId = 'window:999'
  const original = { id: 'two-cameras', layout: snapshot.scene.layout, share: 'screen:1' }
  const scenes = cleanScenes([original, { ...original, id: 'main' }])
  const [pair, copy] = scenes
  assert.equal(pair.share, null)
  assert.equal(pair.hotkey, null)
  assert.equal(copy.layout.camera.secondId, undefined)
  assert.equal(mainPictureOf('screen:1', pair.layout), first)
  assert.equal(mainPictureOf('screen:1', copy.layout), 'screen:1')
  assert.equal(scenesWithCamera(scenes, second).scenes[0], pair)
  const plan = relayPlan({ current: pair.layout, scenes: [copy.layout], main: first, isCamera: id => id.startsWith('webcam:') })
  assert.equal(plan.camera.on, false)
  const checks = readyChecks(snapshot)
  assert.equal(checks.find(c => c.id === 'share').state, 'ok')
  assert.equal(checks.find(c => c.id === 'camera').words, 'Face camera + Desk camera')
  snapshot.scene.cameras = cameras.slice(0, 1)
  assert.equal(readyChecks(snapshot).find(c => c.id === 'camera').state, 'bad')
  for (const layout of [pairLayout(first, first), pairLayout(first, null), pairLayout('window:1', second), null]) {
    const [invalid] = cleanScenes([{ ...original, layout }])
    assert.equal(mainPictureOf('screen:1', invalid.layout), null)
  }
})

test('Paired layout keeps camera backgrounds and scene management, with no screen edit handles', () => {
  const html = renderToStaticMarkup(React.createElement(Layout, { view: view(), mode: 'full', busy: {} }))
  assert.match(html, /Change second camera/)
  assert.match(html, /live-scene-delete/)
  assert.match(html, /Delete scenes/)
  assert.match(html, /Camera background/)
  assert.doesNotMatch(html, /live-arrange|live-stage-screen|live-tilt|private-desktop/)
})

test('The guide fills equal halves and stacks the same cameras in the custom vertical preview', () => {
  const cameras = [1920, 1080].map(width => ({ width, height: 1080, classList: { contains: () => false } }))
  const panel = { querySelector(selector) {
    assert.match(selector, /live-stage-(camera|second)-video/)
    return cameras[selector.includes('second') ? 1 : 0]
  } }
  function draw(width, height) {
    const frames = []
    const ctx = {
      canvas: { width, height }, save() {}, restore() {}, fillRect() {},
      drawImage(image, ...args) {
        const [x, y, sw, sh] = args
        assert.ok(Math.abs((x + sw / 2) - image.width / 2) < 0.001)
        assert.ok(Math.abs((y + sh / 2) - image.height / 2) < 0.001)
        assert.ok(Math.abs(sw - 960) < 0.001)
        assert.ok(Math.abs(sh - (height > width ? 960 * 8 / 9 : 1080)) < 0.001)
        frames.push([cameras.indexOf(image), ...args.slice(-4)])
      },
      fillText(name) { frames.push(name) },
    }
    drawSceneGuide(ctx, panel, view(), height > width)
    return frames
  }
  assert.deepEqual(draw(640, 360), [[0, 0, 0, 320, 360], [1, 320, 0, 320, 360]])
  assert.deepEqual(draw(270, 480), [[0, 0, 0, 270, 240], [1, 0, 240, 270, 240]])
  cameras[1] = null
  assert.deepEqual(draw(270, 480), [[0, 0, 0, 270, 240], 'Desk camera'])
})
