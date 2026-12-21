import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const script = buildSync({
  entryPoints: ['preview/AgendaPage.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  external: ['react', 'react-dom', './channel', '../src/shared/agendaHtml'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const markup = buildSync({
  entryPoints: ['src/shared/agendaHtml.ts'],
  platform: 'node',
  format: 'cjs',
  write: false,
  bundle: true,
}).outputFiles[0].text
const htmlModule = { exports: {} }
new Function('module', 'require', markup)(htmlModule, require)
const logo = 'data:image/png;base64,iVBORw0KGgo='
const topicLink = 'https://example.com/private-file'
const brand = { channel: 'Channel', logo }
const style = { background: '#111111', accent: '#ffffff', layout: 'cards', headline: 'This week' }

// Drive a render and its effects without any device, browser or network.
function fixture() {
  const values = [],
    effects = [],
    calls = [],
    posters = []
  let index = 0
  const runtime = {
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = initial
      return [
        values[i],
        (next) => {
          values[i] = typeof next === 'function' ? next(values[i]) : next
        },
      ]
    },
    useRef(initial) {
      const i = index++
      return (values[i] ??= { current: initial })
    },
    useMemo(fn, deps) {
      const i = index++
      if (!values[i] || deps.some((d, j) => !Object.is(d, values[i].deps[j]))) values[i] = { deps, value: fn() }
      return values[i].value
    },
    useCallback(fn) {
      return fn
    },
    useEffect(effect, deps) {
      const i = index++
      if (values[i] && deps.every((d, j) => Object.is(d, values[i].deps[j]))) return
      effects.push(() => {
        values[i]?.cleanup?.()
        values[i] = { deps, cleanup: effect() }
      })
    },
  }
  const input = {
    identity: 'test',
    title: 'This week',
    accountRevision: '1',
    live: false,
    safe: true,
    agenda: { topics: ['Apples', 'Oranges'], links: [topicLink, ''], current: 0, done: [false, false] },
    links: [topicLink, ''],
  }
  const options = { input, calls, posters, brand: async () => brand, codex: async () => ({ style }) }
  const mod = { exports: {} }
  const mocks = {
    react: runtime,
    'react-dom': { createPortal: (node) => node },
    './channel': {
      request: async (...args) => {
        calls.push(args)
        return options.brand()
      },
    },
    '../src/shared/agendaHtml': {
      ...htmlModule.exports,
      agendaPoster: async (page, width, height) => {
        posters.push(page)
        return { width, height, page }
      },
    },
  }
  const transport = async (url, init) => {
    calls.push([url, init])
    return Response.json(await options.codex())
  }
  const doc = {
    createElement: () => ({
      click() {
        options.downloaded = this
      },
    }),
  }
  new Function('module', 'require', 'fetch', 'document', 'URL', 'setTimeout', script)(
    mod,
    (k) => mocks[k] ?? require(k),
    transport,
    doc,
    {
      createObjectURL(blob) {
        options.blob = blob
        return 'blob:local'
      },
    },
    () => {},
  )
  options.render = (patch = {}) => {
    index = 0
    const result = mod.exports.useAgendaPage(Object.assign(input, patch))
    const all = []
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!isValidElement(node)) return
      all.push(node.props)
      walk(node.props.children)
    }
    walk(result.panel)
    while (effects.length) effects.shift()()
    return {
      ...result,
      text: renderToStaticMarkup(result.panel),
      click: (name) => all.find((p) => p.children === name).onClick(),
      consent: all.find((p) => p.type === 'checkbox'),
      preview: () => {
        const dialog = result.overlay.type(result.overlay.props)
        dialog.props.ref.current = { showModal() {}, close() {} }
        return dialog
      },
    }
  }
  return options
}

test('Mac builds one private local page, using live progress and links only in the sandboxed HTML', async () => {
  const f = fixture()
  assert.equal(f.render().poster, undefined)
  await f.render().click('Build page')
  const review = f.render()
  assert.deepEqual(
    f.calls.map(([path, body]) => [path, body]),
    [['agendaBrand', { accountRevision: '1' }]],
  )
  assert.equal(review.poster, undefined)
  assert.equal(review.consent.checked, false)
  const iframe = review.preview().props.children.find((c) => c.type === 'iframe')
  assert.equal(iframe.props.sandbox, 'allow-popups allow-popups-to-escape-sandbox')
  assert.match(iframe.props.srcDoc, /href="https:\/\/example.com\/private-file"/)
  assert.ok(iframe.props.srcDoc.includes(logo))
  assert.equal(f.posters.length, 2)
  assert.ok(!JSON.stringify(f.posters).includes('private-file'))
  assert.equal(f.downloaded, undefined)
  review.click('Download HTML')
  assert.equal(f.downloaded.download, 'Evani-agenda.html')
  assert.equal(await f.blob.text(), iframe.props.srcDoc)
  review.hide()
  assert.equal(f.render().overlay, false)
  f.render({ live: true }).voice(true)
  assert.equal(f.render().poster, undefined)
  assert.equal(f.render().overlay.props.onAir, false)
})

test('only an armed voice request sends both cuts on air, with no inherited approval across events', async () => {
  const f = fixture()
  await f.render().click('Build page')
  f.render().hide()
  await flush()
  const ready = f.render()
  assert.equal(ready.consent.disabled, false)
  ready.consent.onChange({ currentTarget: { checked: true } })
  f.render().voice(true)
  assert.equal(f.render({ live: true }).poster, undefined)
  f.render().hide()
  f.render().click('Preview')
  assert.equal(f.render().poster, undefined)
  f.render().voice(true)
  const { poster } = f.render()
  assert.deepEqual(
    [poster.wide.width, poster.wide.height, poster.vertical.width, poster.vertical.height],
    [1920, 1080, 1080, 1920],
  )
  assert.deepEqual(poster.wide.page.links, [])
  f.render().voice(false)
  assert.equal(f.render().poster, undefined)
  f.render().voice(true)
  assert.equal(f.render({ identity: 'different' }).poster, undefined)
  f.render({ identity: 'test' })
  assert.equal(f.render().consent.checked, false)
  assert.match(f.render().text, /Rebuild page/)
  assert.doesNotMatch(f.render({ accountRevision: '2' }).text, /Preview/)
})

test('Codex only receives a link-free design brief. Failures leave the local builder available', async () => {
  const f = fixture()
  f.input.agenda.topics[0] = 'Apples https://example.com/example'
  f.render().click('Codex')
  await f.render().click('Build page')
  const [url, init] = f.calls[1]
  assert.equal(url, '/producer/agenda-style')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers['X-Evani-Studio'], '1')
  assert.deepEqual(JSON.parse(init.body), { ...brand, topics: ['Apples', 'Oranges'], title: 'This week' })
  const result = f.render()
  assert.equal(result.poster, undefined)
  assert.ok(!JSON.stringify(f.posters).includes('example.com'))
  result.hide()
  f.codex = async () => ({ error: 'Please sign in.' })
  await f.render().click('Rebuild page')
  assert.match(f.render().text, /Please sign in/)
  f.render().click('Producer')
  await f.render().click('Rebuild page')
  assert.ok(f.render().overlay)
  assert.equal(f.calls.filter(([url]) => url === '/producer/agenda-style').length, 2)
})

test('unsafe displays, empty agendas and late channel responses never open a page or send a brief', async () => {
  const f = fixture()
  assert.equal(f.render({ safe: false }).panel, false)
  f.render({ safe: true }).click('Codex')
  const deferred = Promise.withResolvers()
  f.brand = () => deferred.promise
  const building = f.render().click('Build page')
  f.render({ safe: false })
  deferred.resolve(brand)
  await building
  assert.equal(f.calls.length, 1)
  assert.ok(f.calls[0][2].aborted)
  f.render({ safe: true }).voice(true)
  assert.equal(f.render().overlay, false)
  assert.equal(f.render({ agenda: { topics: [], done: [], current: 0 } }).panel, false)
})

test('topic progress reuses branding while edited topics or manual cuts remove the old poster', async () => {
  const f = fixture()
  await f.render({ live: true }).click('Build page')
  f.render().hide()
  await flush()
  f.render().consent.onChange({ currentTarget: { checked: true } })
  f.render().voice(true)
  assert.equal(f.render().poster.wide.page.current, 0)
  const transitioning = f.render({ agenda: { ...f.input.agenda, current: 1, done: [true, false] } })
  assert.equal(transitioning.poster.wide.page.current, 0)
  await flush()
  assert.equal(f.render().poster.wide.page.current, 1)
  assert.equal(f.calls.length, 1)
  f.render().hide()
  assert.equal(f.render().poster, undefined)
  f.render().voice(true)
  assert.equal(f.render({ agenda: { ...f.input.agenda, topics: ['New topic'] } }).poster, undefined)
  assert.equal(f.render().overlay, false)
})

test('a manual cut during generation keeps the result private and does not reopen the modal', async () => {
  const f = fixture()
  const pending = Promise.withResolvers()
  f.brand = () => pending.promise
  const screen = f.render()
  const generating = screen.click('Build page')
  screen.hide()
  pending.resolve(brand)
  await generating
  const review = f.render()
  assert.equal(review.overlay, false)
  assert.equal(review.poster, undefined)
  assert.match(review.text, /Preview/)
  assert.equal(review.consent.checked, false)
})
