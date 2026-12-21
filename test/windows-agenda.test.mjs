import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'

const output = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/main/windowsAgenda'
    export * from './src/shared/liveProducer'
  `,
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  external: ['electron', './codexAgenda'],
})
const load = new Function('module', 'require', output.outputFiles[0].text)
const require = createRequire(import.meta.url)
const url = 'https://example.org/private?a=1&b=2'
const show = { type: 'agendaPage', visible: true }
const hide = { type: 'agendaPage', visible: false }

function fixture(t) {
  const panel = {
    windows: [],
    external: [],
    handlers: new Map(),
    pages: [],
    protected: true,
    design: t.mock.fn(async () => ({
      background: '#211c23',
      accent: '#ffcfaa',
      headline: 'Pick a microphone',
      layout: 'cards',
    })),
    state: { safe: true, title: 'The microphone test', getBrand: t.mock.fn(async () => ({ channel: 'Show channel' })) },
    changed: t.mock.fn(),
    save: t.mock.fn(async () => ({ canceled: true })),
  }
  class BrowserWindow {
    constructor(options) {
      this.options = options
      panel.windows.push(this)
      const handlers = panel.handlers
      this.webContents = {
        session: {
          protocol: {
            handle(scheme, handler) {
              assert.ok(!handlers.has(scheme))
              handlers.set(scheme, handler)
            },
            unhandle(scheme) {
              handlers.delete(scheme)
            },
          },
        },
        on: () => {},
        setWindowOpenHandler: (handler) => {
          this.click = handler
        },
      }
    }
    removeMenu() {}
    setContentProtection(enabled) {
      this.protected = enabled && panel.protected
    }
    isContentProtected() {
      return this.protected
    }
    async loadURL(url) {
      const match = new URL(url)
      const fn = panel.handlers.get(match.protocol.slice(0, -1))
      const response = await fn({ url })
      panel.pages.push(await response.text())
    }
    showInactive() {
      this.shown = true
    }
    once(name, callback) {
      if (name === 'closed') this.onClose = callback
    }
    isDestroyed() {
      return !!this.dead
    }
    destroy() {
      this.dead = true
      this.onClose?.()
    }
  }
  const modules = {
    electron: {
      BrowserWindow,
      nativeImage: {},
      shell: { openExternal: async (url) => panel.external.push(url) },
      dialog: { showSaveDialog: (...args) => panel.save(...args) },
    },
    './codexAgenda': { designCodexAgenda: (...args) => panel.design(...args) },
  }
  const mod = { exports: {} }
  load(mod, (id) => modules[id] ?? require(id))
  const { WindowsAgenda, agendaFromText, producerActionOf, cleanAgenda } = mod.exports
  const page = new WindowsAgenda(
    () => panel.changed(),
    () => panel.state,
  )
  t.after(() => page.dispose())
  panel.agenda = agendaFromText('Intro | ' + url + '\nQ&A')
  panel.sync = (action) => page.sync(panel.state, panel.agenda, action)
  panel.dispose = () => page.dispose()
  return Object.assign(panel, { agendaFromText, producerActionOf, cleanAgenda })
}

test('Windows agenda IPC validates URLs, styles and link indexes', (t) => {
  const { agenda, agendaFromText, producerActionOf, cleanAgenda } = fixture(t)
  assert.deepEqual(agenda.links, [url, ''])
  assert.deepEqual(agenda.topics, ['Intro', 'Q&A'])
  assert.deepEqual(agendaFromText('Q&A\nIntro | ' + url, agenda).links, ['', url])
  const action = { type: 'agenda', agenda }
  assert.deepEqual(producerActionOf(action), action)
  assert.deepEqual(producerActionOf(show), show)
  for (const links of [
    ['javascript:alert(1)', ''],
    ['https://user:p@localhost', ''],
    ['file:///temp', ''],
    [url],
    url,
    [url, '', url],
    [{}, ''],
  ]) {
    assert.equal(producerActionOf({ ...action, agenda: { ...agenda, links } }), null)
  }
  for (const bad of [
    { ...show, visible: 'yes' },
    { ...hide, style: 'evil' },
    { type: 'saveAgenda' },
    { type: 'saveAgenda', style: 'html' },
  ])
    assert.equal(producerActionOf(bad), null)
  assert.deepEqual(cleanAgenda({ topics: ['', 3, 'Intro', 'Q&A'], links: [url, url, 'file:///temp', url] }).links, [
    '',
    url,
  ])
})

test('Protected agenda opens promptly with no URL in Codex input and accepts only the host’s saved links', async (t) => {
  const p = fixture(t)
  const pending = Promise.withResolvers()
  p.state.getBrand = t.mock.fn(() => pending.promise)
  p.sync({ ...show, style: 'codex' })
  await tick()
  const w = p.windows[0]
  assert.equal(w.shown, true)
  assert.equal(w.protected, true)
  assert.equal(w.options.webPreferences.javascript, false)
  assert.equal(w.options.webPreferences.nodeIntegration, false)
  assert.equal(w.options.webPreferences.sandbox, true)
  assert.ok(p.sync().busy)
  assert.deepEqual(p.external, [])
  pending.resolve({ channel: 'Evani channel' })
  await tick()
  assert.match(p.pages.at(-1), /Pick a microphone/)
  assert.match(p.pages.at(-1), /Evani channel/)
  assert.match(p.pages.at(-1), /private\?a=1&amp;b=2/)
  assert.equal(p.design.mock.callCount(), 1)
  assert.deepEqual(p.design.mock.calls[0].arguments[0], {
    channel: 'Evani channel',
    title: p.state.title,
    topics: p.agenda.topics,
  })
  for (const link of ['javascript:alert(1)', 'https://example.org/other', url])
    assert.deepEqual(w.click({ url: link }), { action: 'deny' })
  assert.deepEqual(p.external, [url])
  p.agenda = { ...p.agenda, current: 1, done: [true, false], links: ['', ''] }
  p.sync()
  await tick()
  w.click({ url })
  assert.deepEqual(p.external, [url])
  assert.doesNotMatch(p.pages.at(-1), /example.org/)
  assert.match(p.pages.at(-1), /class="done"/)
  assert.equal(p.design.mock.callCount(), 1)
  assert.equal(p.sync(hide).visible, false)
  assert.ok(w.dead)
  assert.equal(p.handlers.size, 0)
  p.sync(show)
  await tick()
  assert.equal(p.sync().style, 'codex')
  assert.equal(p.sync().visible, true)
  assert.equal(p.design.mock.callCount(), 1)
  assert.equal(p.state.getBrand.mock.callCount(), 1)
  p.state.safe = false
  p.windows.at(-1).click({ url })
  assert.equal(p.sync().visible, false)
  assert.equal(p.handlers.size, 0)
})

test('Windows redacts pasted links from the design brief and falls back without repeated Codex calls', async (t) => {
  const p = fixture(t)
  p.state.title = 'Demo ' + url
  p.state.getBrand = async () => ({ channel: 'Show channel www.example.org/test' })
  p.agenda = p.agendaFromText('Intro example.org/private\n' + url)
  p.design = t.mock.fn(async () => {
    throw Error('private data')
  })
  p.sync({ ...show, style: 'codex' })
  await tick()
  assert.deepEqual(p.design.mock.calls[0].arguments[0], {
    channel: 'Show channel',
    title: 'Demo',
    topics: ['Intro', 'Topic 2'],
  })
  const result = p.sync()
  assert.match(result.note, /Codex unavailable/)
  assert.equal(result.style, 'producer')
  assert.equal(result.visible, true)
  p.agenda.current = 1
  p.sync()
  await tick()
  assert.equal(p.design.mock.callCount(), 1)
})

test('Agenda never reappears after a hide, privacy change or shutdown during preparation', async (t) => {
  for (const end of [
    (p) => p.sync(hide),
    (p) => {
      p.state.safe = false
    },
    (p) => p.dispose(),
  ]) {
    const p = fixture(t)
    const pending = Promise.withResolvers()
    p.state.getBrand = () => pending.promise
    p.sync({ ...show, style: 'codex' })
    await tick()
    end(p)
    pending.resolve({ channel: 'Late' })
    await tick()
    assert.equal(p.design.mock.callCount(), 0)
    assert.equal(p.sync().visible, false)
    assert.equal(p.handlers.size, 0)
    assert.equal(p.pages.length, 1)
  }
})

test('Windows requires capture protection and closes the panel on a privacy loss', async (t) => {
  const p = fixture(t)
  p.protected = false
  p.sync(show)
  await tick()
  assert.equal(p.sync().visible, false)
  assert.match(p.sync().note, /protected/)
  assert.equal(p.pages.length, 0)
  p.protected = true
  p.sync(show)
  await tick()
  const w = p.windows.at(-1)
  p.state.safe = false
  w.click({ url })
  assert.deepEqual(p.external, [])
  assert.equal(p.sync().visible, false)
  assert.ok(w.dead)
  assert.equal(p.handlers.size, 0)
})

test('HTML export is explicit and writes only the selected new file with local clickable links', async (t) => {
  const p = fixture(t)
  const dir = mkdtempSync(join(tmpdir(), 'evani-agenda-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'private.html')
  p.save = t.mock.fn(async () => ({ canceled: false, filePath: file }))
  const action = { type: 'saveAgenda', style: 'producer' }
  const save = async () => {
    const done = Promise.withResolvers()
    p.changed = done.resolve
    const saved = p.sync(action)
    assert.equal(saved.busy, true)
    await done.promise
    assert.equal(p.sync().busy, false)
  }
  await save()
  assert.equal(p.windows.length, 0)
  assert.equal(p.design.mock.callCount(), 0)
  const html = readFileSync(file, 'utf8')
  assert.match(html, /Show channel/)
  assert.match(html, /href="https:\/\/example.org\/private\?a=1&amp;b=2"/)
  p.agenda = p.agendaFromText('Changed')
  await save()
  assert.match(p.sync().note, /new .html/)
  assert.equal(readFileSync(file, 'utf8'), html)
})
