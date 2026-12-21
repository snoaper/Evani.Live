import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const script = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    export * from './src/shared/bannerTemplates'
    export {DEFAULT_BRANDING} from './src/shared/liveShow'
    export * from './src/renderer/src/components/BannerTemplates'
    export * from './preview/Banners'
    export * from './preview/bannerDraw'
  `,
  },
  platform: 'node',
  bundle: true,
  format: 'cjs',
  jsx: 'automatic',
  write: false,
  external: ['react'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text

// Hook fixture with isolated storage and no studio, camera or network.
function fixture(storage = new Map()) {
  let index = 0
  const values = [],
    effects = []
  function memo(create, deps) {
    const i = index++
    if (!values[i] || deps.some((d, j) => d !== values[i].deps[j])) values[i] = { value: create(), deps }
    return values[i].value
  }
  const react = {
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], (next) => (values[i] = typeof next === 'function' ? next(values[i]) : next)]
    },
    useMemo: memo,
    useCallback: (f, deps) => memo(() => f, deps),
    useLayoutEffect: (fn, deps) => memo(() => effects.push(fn), deps),
    useEffect() {},
    useRef(initial) {
      const i = index++
      return (values[i] ??= { current: initial })
    },
  }
  const local = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) }
  const m = { exports: {} }
  new Function('module', 'require', 'localStorage', script)(m, (k) => (k === 'react' ? react : require(k)), local)
  function render(run) {
    index = 0
    const node = run()
    while (effects.length) effects.shift()()
    const props = []
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!isValidElement(node)) return
      props.push(node.props)
      walk(node.props.children)
    }
    walk(node.panel || node)
    return {
      node,
      props,
      find: (name) => props.find((p) => p['aria-label'] === name || p.children === name || p.className === name),
    }
  }
  return { ...m.exports, render }
}

function context() {
  const labels = [],
    boxes = []
  return {
    labels,
    boxes,
    depth: 0,
    save() {
      this.depth++
    },
    restore() {
      this.depth--
    },
    beginPath() {},
    fill() {},
    roundRect(...args) {
      boxes.push(args)
    },
    measureText(text) {
      return { width: text.length * Number(this.font.split('px')[0].split(' ')[1]) * 0.55 }
    },
    fillText(...args) {
      labels.push(args)
    },
  }
}

test('template name and text are bounded single lines, distinct per project and channel', () => {
  const { bannerName, readTemplates, cleanBanner, templateKey } = fixture()
  assert.equal(bannerName('   A\n\nB\t '), 'A B')
  assert.equal(bannerName('a'.repeat(200)).length, 40)
  assert.notEqual(templateKey('project:one'), templateKey('channel:one'))
  assert.notEqual(templateKey('channel:two'), templateKey('channel:one'))
  const template = { name: 'One', value: { title: '  Hello\u202e world  ', detail: 'a'.repeat(81), accent: 'url()' } }
  const [clean] = readTemplates(JSON.stringify([template]), cleanBanner)
  assert.deepEqual(clean.value, {
    title: 'Hello world',
    detail: 'a'.repeat(80),
    accent: '#68e9c2',
    style: 'card',
    dock: 'bottom',
  })
  for (const raw of [
    '{',
    '[{}]',
    JSON.stringify([template, { ...template, name: 'ONE' }]),
    JSON.stringify(Array(41).fill(template)),
  ])
    assert.throws(() => readTemplates(raw, cleanBanner))
})

test('Windows restores colours and tagline without enabling output, changing project logo, or unlocking pinned elements', () => {
  const { DEFAULT_BRANDING, brandingDraft } = fixture()
  const original = structuredClone(DEFAULT_BRANDING)
  original.logo.file = 'current.png'
  const next = structuredClone(original)
  next.on = true
  next.banner.template = 'card'
  next.banner.lock = 'free'
  next.logo = { on: false, file: 'other.png', lock: 'free', side: 'end' }
  next.colors.main = '#1497ee'
  next.tagline.text = 'Guest interview'
  next.counters = []
  const { branding, refused } = brandingDraft(original, next)
  assert.equal(branding.on, false)
  assert.deepEqual(branding.logo, original.logo)
  assert.deepEqual(branding.banner, original.banner)
  assert.deepEqual(branding.counters, original.counters)
  assert.equal(branding.colors.main, '#1497ee')
  assert.equal(branding.tagline.text, 'Guest interview')
  assert.ok(refused.length)
})

test('wide, portrait and center crop contain both text lines without leaking canvas state', () => {
  const { paintBanner, cleanBanner } = fixture()
  for (const [w, h, crop] of [
    [1920, 1080, false],
    [1080, 1920, false],
    [1920, 1080, true],
  ]) {
    const left = crop ? (w - (h * 9) / 16) / 2 : 0
    for (const style of ['strip', 'card'])
      for (const dock of ['top', 'bottom']) {
        const ctx = context()
        paintBanner(ctx, w, h, cleanBanner({ style, dock, title: 'Hi', detail: 'W'.repeat(80) }), crop)
        const [x, y, a, b] = ctx.boxes[0]
        assert.ok(x >= left && x + a <= w - left && y > 0 && y + b < h)
        assert.equal(y < h / 2, dock === 'top')
        assert.equal(ctx.labels.length, 2)
        for (const [, tx, ty, max] of ctx.labels) assert.ok(tx > x && tx + max <= x + a && ty > y && ty < y + b)
        if (crop) assert.match(ctx.labels[1][0], /…$/)
        assert.equal(ctx.depth, 0)
      }
  }
})

test('Mac edits stay private until shown, can be hidden synchronously, and cannot follow across output changes', () => {
  const f = fixture()
  let live = false,
    channel = 'Demo'
  const render = () => f.render(() => f.useBanners(channel, live))
  const paint = render().node.paint
  function labels() {
    const ctx = context()
    paint(ctx, 960, 540)
    return ctx.labels.map((row) => row[0])
  }
  render().find('ev-banners-open').onClick()
  assert.deepEqual(labels(), [])
  render().find('Show in preview').onClick()
  assert.deepEqual(labels(), ['Demo'])
  live = true
  render()
  assert.deepEqual(labels(), [])
  render().find('Show on output').onClick()
  const load = render().props.find((p) => p.scope === 'channel:Demo').load
  load(f.cleanBanner({ title: 'New banner' }))
  assert.deepEqual(labels(), ['Demo'])
  render().find('Update on output').onClick()
  assert.deepEqual(labels(), ['New banner'])
  render().node.hide()
  assert.deepEqual(labels(), [])
  render().find('Show on output').onClick()
  channel = 'Other'
  render()
  assert.deepEqual(labels(), [])
})

test('template library saves, reloads, confirms replacements and deletes, and refuses stale writes', () => {
  const storage = new Map()
  const f = fixture(storage)
  let draft = f.cleanBanner({ title: 'Opening' })
  const scope = 'channel:Demo'
  const render = () =>
    f.render(() => {
      const component = f.BannerTemplates({ scope, draft, clean: f.cleanBanner, load: (v) => (draft = v) })
      return component.type(component.props)
    })
  const values = () => JSON.parse(storage.get(f.templateKey(scope)))
  const input = (name, value) => render().find(name).onChange({ currentTarget: { value } })
  const click = (name) => render().find(name).onClick()
  input('Banner template name', 'Intro')
  click('Save template')
  assert.equal(values()[0].value.title, 'Opening')
  draft = f.cleanBanner({ title: 'Another' })
  input('Load banner template', 'Intro')
  assert.equal(draft.title, 'Opening')
  draft = f.cleanBanner({ title: 'Replacement' })
  click('Update')
  assert.equal(values()[0].value.title, 'Opening')
  click('Yes')
  assert.equal(values()[0].value.title, 'Replacement')
  click('Remove')
  click('Cancel')
  assert.equal(values().length, 1)
  click('Remove')
  click('Yes')
  assert.deepEqual(values(), [])
  storage.set(f.templateKey(scope), JSON.stringify([{ name: 'Other', value: draft }]))
  input('Banner template name', 'New')
  click('Save template')
  assert.deepEqual(
    values().map((t) => t.name),
    ['Other'],
  )
})
