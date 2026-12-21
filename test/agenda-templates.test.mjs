import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

// Exercise the actual template store and WindowsProducer without Electron,
// a WebView origin, API credentials, a model or a capture device.
const result = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export { AgendaTemplates } from './src/shared/agendaTemplates'
    export { producerActionOf } from './src/shared/liveProducer'
    export { WindowsProducer } from './src/main/windowsProducer'
  `,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  plugins: [
    {
      name: 'offline',
      setup(b) {
        b.onLoad({ filter: /windowsAgenda\.ts$/ }, () => ({
          contents: `
        export class WindowsAgenda {
          visible = false
          sync(s, agenda, action) {
            if (action?.type === 'agendaPage') this.visible = action.visible
            return {visible:this.visible}
          }
          dispose(){}
        }`,
        }))
        b.onLoad({ filter: /windowsProducerKey\.ts$/ }, () => ({
          contents: `export const windowsProducerKey = () => ''`,
        }))
        b.onLoad({ filter: /windowsProducerMedia\.ts$/ }, () => ({
          contents: `
        export function startProducerMedia() { throw Error('unexpected capture') }
        export const producerFrame = startProducerMedia`,
        }))
      },
    },
  ],
})
const mod = { exports: {} }
new Function('module', 'require', result.outputFiles[0].text)(mod, createRequire(import.meta.url))
const { AgendaTemplates, producerActionOf, WindowsProducer } = mod.exports
const name = 'Friday live'
const topics = ['Review', 'Demo', 'Review']
const links = ['https://example.test/a', '', 'https://example.test/b']
const current = { topics, links, done: [true, false, true], current: 1 }
const fresh = { topics, links, done: [false, false, false], current: 0 }
let token = 0
const command = (op, label = name) => ({ type: 'agendaTemplate', op, name: label, request: ++token })

test('templates keep duplicate topics and their links while omitting prior progress and consent', () => {
  let saved = null
  const storage = { read: () => saved, write: (text) => (saved = text) }
  const library = new AgendaTemplates(storage)
  library.apply(command('save'), { ...current, enabled: true, onAir: true, style: 'codex' })
  assert.deepEqual(JSON.parse(saved), [{ name, topics, links }])
  const restored = new AgendaTemplates(storage)
  const copy = restored.apply(command('use'), current)
  assert.deepEqual(copy, fresh)
  copy.topics[0] = 'Edited'
  copy.links[2] = ''
  assert.deepEqual(restored.apply(command('use'), current), fresh)
  restored.apply(command('save', '  FRIDAY LIVE '), copy)
  assert.equal(restored.view.ok, false)
  assert.deepEqual(JSON.parse(saved), [{ name, topics, links }])
  restored.apply(command('replace'), copy)
  assert.deepEqual(restored.apply(command('use'), current), copy)
  restored.apply(command('delete'), current)
  assert.deepEqual(new AgendaTemplates(storage).view.names, [])
  assert.deepEqual(copy.topics, ['Edited', 'Demo', 'Review'])
})

test('invalid actions, corrupt links and storage failures do not replace saved templates', () => {
  for (const action of [
    command('publish'),
    command('save', ' '),
    command('use', 'e\nx'),
    command('save', 'x'.repeat(61)),
    { ...command('save'), request: 0 },
    { ...command('save'), request: '1' },
  ])
    assert.equal(producerActionOf(action), null)
  let writes = 0
  for (const value of ['invalid', JSON.stringify([{ name, topics, links: ['', '', 'javascript:alert(1)'] }])]) {
    const library = new AgendaTemplates({
      read: () => value,
      write() {
        writes++
      },
    })
    assert.deepEqual(library.view.names, [])
    library.apply(command('save'), current)
    assert.ok(library.view.note)
  }
  assert.equal(writes, 0)
  const library = new AgendaTemplates({
    read: () => JSON.stringify([{ name, topics, links }]),
    write() {
      throw Error('private path')
    },
  })
  library.apply(command('delete'), current)
  assert.equal(library.view.ok, false)
  assert.doesNotMatch(library.view.note, /private path/)
  assert.deepEqual(library.apply(command('use'), {}), fresh)
})

test('Windows persists across shows in one project and rejects template actions without the private panel', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-agendas-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const state = { safe: true, live: true, title: 'Show', chat: [], rpc: null, micPipe: null, picture: null }
  const start = (project, id) =>
    new WindowsProducer(
      dir,
      project,
      { id, playlist: 'Another show' },
      () => state,
      () => {},
      () => assert.fail('unexpected producer command'),
    )
  const first = start('one', 'Monday')
  first.sync({ type: 'agenda', agenda: current })
  first.sync(command('save'))
  first.dispose()
  const next = start('one', 'Tuesday')
  assert.deepEqual(next.sync().agendaTemplates.names, [name])
  assert.deepEqual(next.sync().agenda.topics, ['Another show'])
  state.safe = false
  assert.equal(next.sync(command('delete')), undefined)
  assert.equal(next.sync(command('use')), undefined)
  state.safe = true
  assert.deepEqual(next.sync().agenda.topics, ['Another show'])
  next.sync({ type: 'agendaPage', visible: true })
  const loaded = next.sync(command('use'))
  assert.deepEqual(loaded.agenda, fresh)
  assert.equal(loaded.agendaPage.visible, false)
  assert.equal(loaded.enabled, false)
  assert.equal(loaded.active, false)
  next.dispose()
  const restarted = start('one', 'Tuesday')
  assert.deepEqual(restarted.sync().agenda, fresh)
  restarted.dispose()
  const other = start('two', 'Wednesday')
  assert.deepEqual(other.sync().agendaTemplates.names, [])
  other.dispose()
})
