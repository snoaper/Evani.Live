import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { build } from 'esbuild'

const compiled = await build({
  entryPoints: ['src/main/liveStripCore.ts'], platform: 'node', bundle: true, write: false, format: 'esm'
})
const { STRIP_PAGE_HTML: html, deckOf, deckPressOf, stripFeedOf, stripActionOf } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'))

const camera = { id: 'webcam:61', name: 'Face', mode: 'blur' }
const second = { id: 'webcam:62', name: 'Desk', mode: 'replace', template: '<Office>' }
const scenes = [{ id: 'main', name: 'Intro <1>' }, { id: 'two-cameras', name: 'Two cameras' }]
function deck(sceneId) {
  return deckOf({
    scenes, sceneId, presets: ['cameraCorner'], preset: 'cameraCorner', micOn: true, micKey: null,
    cameras: [camera, second].map(c => ({ id: c.id, title: c.name, key: null, active: c === camera }))
  })
}

// Run WebView's actual handlers with no native helper, browser or device.
function panel() {
  class Element {
    children = []
    events = {}
    attrs = {}
    className = ''
    style = {}
    classList = {
      contains: key => this.className.split(' ').includes(key),
      toggle: (key, on) => {
        const values = new Set(this.className.split(' ').filter(Boolean))
        if (on) values.add(key)
        else values.delete(key)
        this.className = [...values].join(' ')
      }
    }
    set textContent(value) { this.children = []; this.text = String(value) }
    get textContent() { return this.text || '' }
    set innerHTML(_) { assert.fail('User labels must be plain text') }
    setAttribute(key, value) { this.attrs[key] = value }
    addEventListener(type, fn) { this.events[type] = fn }
    appendChild(n) { this.children.push(n) }
    focus() { document.activeElement = this }
    select() {}
    click() { if (!this.disabled) this.events.click() }
  }
  const ids = {}, tabs = []
  for (const [markup] of html.matchAll(/<[a-z0-9]+ [^>]+>/g)) {
    const id = markup.match(/\bid="([^"]+)"/)?.[1]
    const tab = markup.match(/data-tab="([^"]+)"/)?.[1]
    const node = new Element()
    if (id) ids[id] = node
    if (tab) { node.dataset = { tab }; tabs.push(node) }
  }
  ids.aSummary.parentElement = new Element()
  const document = {
    getElementById: id => ids[id], createElement: () => new Element(),
    querySelectorAll: selector => selector === '#tabs button' ? tabs : [], addEventListener() {}
  }
  const window = { addEventListener() {}, __sent: [] }
  vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    document, window, TextEncoder, URL, setInterval() {}, setTimeout() {}, clearTimeout() {},
    requestAnimationFrame() {}, cancelAnimationFrame() {}
  })
  const draw = (paired = false, change = {}, live = true) => {
    const scene = { ...scenes[Number(paired)], paired, canAdd: !paired, canRename: true, canRemove: !paired }
    window.__draw(stripFeedOf({
      live, deck: deck(scene.id), chat: [], names: [], chatOpen: true,
      tools: {
        quality: { choices: [], kbps: 0 }, banner: { lines: [] }, camera: { on: true, canSwitch: true },
        sounds: [], reply: { open: true }, scene, backgrounds: paired ? [camera, second] : [camera],
        templates: ['<Office>', 'Off'], ...change,
      }
    }))
  }
  draw()
  ids.scTab.click()
  const actions = () => window.__sent.map(stripActionOf)
  return { ids, document, draw, actions }
}

test('The Dynamic deck highlights the active layout and rejects camera or layout changes during a pair', () => {
  const press = (scene, id) => deckPressOf({ type: 'deck', id }, deck(scene))
  assert.equal(press('main', 'layout:cameraCorner').active, true)
  assert.equal(press('main', 'layout:cameraCorner').label, 'Camera corner')
  assert.equal(press('two-cameras', 'layout:cameraCorner'), null)
  assert.equal(press('two-cameras', 'cam:webcam:62'), null)
  assert.ok(press('two-cameras', 'scene:main'))
  assert.ok(press('two-cameras', 'mic:toggle'))
})

test('Scene edits preserve focus on updates, stay tied to one scene and require confirmation for deletion', () => {
  const { ids, document, draw, actions } = panel()
  ids.scRename.click()
  assert.equal(ids.scName.value, 'Intro <1>')
  ids.scName.value = 'Opening shot'
  draw()
  assert.equal(document.activeElement, ids.scName)
  assert.equal(ids.scName.value, 'Opening shot')
  const submit = () => ids.scForm.events.submit({ preventDefault() {} })
  submit()
  ids.scAdd.click()
  ids.scName.value = 'Copy'
  submit()
  ids.scRemove.click()
  ids.scKeep.click()
  ids.scDelete.click()
  ids.scRemove.click()
  draw(true)
  ids.scDelete.click()
  assert.equal(actions().length, 2)
  assert.equal(ids.scAdd.disabled, true)
  assert.equal(ids.scRemove.disabled, true)
  assert.equal(ids.camSw.disabled, true)
  draw()
  ids.scRemove.click()
  assert.match(ids.scQuestion.textContent, /Intro <1>/)
  ids.scDelete.click()
  assert.deepEqual(actions(), [
    { type: 'scene', op: 'rename', id: 'main', name: 'Opening shot' },
    { type: 'scene', op: 'add', id: 'main', name: 'Copy' },
    { type: 'scene', op: 'remove', id: 'main', confirmed: true },
  ])
})

test('Background changes use exact camera and template names, preserve focused choices and ignore stale controls', () => {
  const { ids, document, draw, actions } = panel()
  const picker = i => ids.scCameras.children[i].children[0]
  const before = picker(0)
  assert.equal(before.value, 'blur')
  draw(true)
  const a = picker(0), b = picker(1)
  assert.equal(b.value, 'template:<Office>')
  assert.equal(b.children[3].textContent, 'Template · <Office>')
  before.events.change()
  a.value = 'off'
  a.events.change()
  b.focus()
  b.value = 'template:Off'
  draw(true)
  assert.equal(picker(1), document.activeElement)
  assert.equal(b.value, 'template:Off')
  b.events.change()
  b.value = 'blur'
  b.events.change()
  b.value = 'template:Not saved'
  b.events.change()
  draw(true, { templates: [] })
  b.value = 'off'
  b.events.change()
  assert.equal(picker(1).value, 'replace')
  draw(false, {}, false)
  assert.equal(ids.scTab.disabled, true)
  assert.deepEqual(actions(), [
    { type: 'background', sceneId: 'two-cameras', id: camera.id, mode: 'off' },
    { type: 'background', sceneId: 'two-cameras', id: second.id, mode: 'template', name: 'Off' },
    { type: 'background', sceneId: 'two-cameras', id: second.id, mode: 'blur' },
  ])
})

test('Dynamic action parser drops extra data and rejects invalid identities, templates and unchecked removals', () => {
  const saved = { type: 'background', sceneId: 'main', id: camera.id, mode: 'template', name: 'Office' }
  assert.deepEqual(stripActionOf({ ...saved, url: 'secret', key: 'secret', style: {} }), saved)
  for (const patch of [{ id: 'screen:1' }, { sceneId: '../main' }, { id: '' }, { mode: 'replace' }, { name: '' },
    { name: 'Office ' }, { name: 'X'.repeat(41) }, { name: 'sk-' + 'x'.repeat(29) }])
    assert.equal(stripActionOf({ ...saved, ...patch }), null)
  for (const patch of [{ op: 'rename' }, { op: 'add', name: '  ' }, { op: 'pick', name: 'Next' },
    { op: 'remove' }, { op: 'remove', confirmed: 'yes' }, { op: 'remove', id: 'two-cameras', confirmed: true }])
    assert.equal(stripActionOf({ type: 'scene', id: 'main', ...patch }), null)
})
