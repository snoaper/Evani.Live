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
const scenes = [{ id: 'main', name: 'Intro <1>' }, { id: 'two-cameras', name: 'Two cameras' }, { id: 'solo', name: 'Face <only>' }]
function sceneState(paired, revision = 1) {
  const targets = scenes.map(row => ({ ...row, canRemove: !paired || row.id !== 'two-cameras' }))
  return { ...scenes[Number(paired)], paired, canAdd: !paired, canRename: true, canRemove: !paired, revision, targets }
}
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
    const scene = sceneState(paired)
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
  const choose = (id, revision = 1) => {
    ids.scTarget.value = revision + ':' + id
    ids.scTarget.events.change()
  }
  return { ids, document, draw, actions, choose }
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
  const { ids, document, draw, actions, choose } = panel()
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
  assert.equal(ids.scDelete.disabled, true)
  choose('main')
  ids.scKeep.click()
  ids.scDelete.click()
  choose('main')
  draw(true)
  ids.scDelete.click()
  assert.equal(actions().length, 2)
  assert.equal(ids.scAdd.disabled, true)
  assert.equal(ids.scRemove.disabled, false)
  assert.equal(ids.camSw.disabled, true)
  draw()
  ids.scRemove.click()
  choose('main')
  assert.match(ids.scQuestion.textContent, /Intro <1>/)
  assert.match(ids.scQuestion.textContent, /on air.+switch the live stream/)
  assert.equal(ids.scConfirm.classList.contains('active'), true)
  ids.scDelete.click()
  assert.deepEqual(actions(), [
    { type: 'scene', op: 'rename', id: 'main', name: 'Opening shot' },
    { type: 'scene', op: 'add', id: 'main', name: 'Copy' },
    { type: 'scene', op: 'remove', id: 'main', confirmed: true, revision: 1 },
  ])
})

test('Cleanup selects inactive scenes without switching and clears each choice after confirmation', () => {
  const { ids, draw, actions, choose } = panel()
  assert.match(html, /id="scRemove"[^>]*>Delete scenes</)
  ids.scRemove.click()
  assert.equal(ids.scTarget.value, '')
  assert.deepEqual(ids.scTarget.children.slice(1).map(x => x.textContent),
    ['1 · Intro <1> · On air', '2 · Two cameras', '3 · Face <only>'])
  choose('two-cameras')
  draw()
  assert.match(ids.scQuestion.textContent, /Two cameras.+live picture will stay the same/)
  assert.equal(ids.scConfirm.classList.contains('active'), false)
  assert.deepEqual(actions(), [])
  ids.scDelete.click()
  ids.scDelete.click()
  assert.equal(ids.scTarget.value, '')
  const scene = sceneState(false, 2)
  scene.targets.splice(1, 1)
  draw(false, { scene })
  assert.equal(ids.scCleanup.classList.contains('hide'), false)
  choose('solo', 2)
  assert.match(ids.scQuestion.textContent, /Face <only>/)
  ids.scDelete.click()
  ids.scDone.click()
  assert.equal(ids.scCleanup.classList.contains('hide'), true)
  assert.deepEqual(actions(), [
    { type: 'scene', op: 'remove', id: 'two-cameras', confirmed: true, revision: 1 },
    { type: 'scene', op: 'remove', id: 'solo', confirmed: true, revision: 2 },
  ])
})

test('Cleanup never applies a stale choice to a new revision, a live pair or a break', () => {
  const { ids, draw, actions, choose } = panel()
  ids.scRemove.click()
  choose('solo')
  draw(false, { scene: sceneState(false, 2) })
  assert.equal(ids.scTarget.value, '')
  ids.scDelete.click()
  choose('solo', 1)
  ids.scDelete.click()
  choose('missing', 2)
  ids.scDelete.click()
  draw(true, { scene: sceneState(true, 3) })
  assert.equal(ids.scTarget.children[2].disabled, true)
  choose('two-cameras', 3)
  ids.scDelete.click()
  choose('solo', 3)
  assert.equal(ids.scDelete.disabled, false)
  draw(true, { scene: { ...sceneState(true, 4), targets: [] } })
  assert.equal(ids.scRemove.disabled, true)
  ids.scDelete.click()
  assert.deepEqual(actions(), [])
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
  const remove = { type: 'scene', op: 'remove', id: 'two-cameras', confirmed: true, revision: 7 }
  assert.deepEqual(stripActionOf(remove), remove)
  for (const revision of [undefined, '7', 0, -1, 2.5, NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(stripActionOf({ ...remove, revision }), null)
  assert.equal(stripActionOf({ ...remove, confirmed: false }), null)
  assert.equal(stripActionOf({ ...remove, id: 'screen:1' }), null)
})
