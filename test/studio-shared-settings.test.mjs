import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { createElement, Fragment, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const code = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { StudioHome } from './src/renderer/src/components/StudioHome'
      export { OutputSettings } from './preview/OutputSettings'
      export { formatName } from './preview/Discovery'
      export { studioScenes } from './preview/scenes'
    `,
  },
  bundle: true,
  write: false,
  platform: 'node',
  external: ['react', 'react-dom'],
  loader: { '.css': 'empty' },
  tsconfigRaw: { compilerOptions: { jsx: 'react' } },
  jsxFactory: 'capture',
  jsxFragment: 'capture.Fragment',
}).outputFiles[0].text
const nodes = (item) =>
  Array.isArray(item) ? item.flatMap(nodes) : isValidElement(item) ? [item, ...nodes(item.props.children)] : []
const text = (item) =>
  Array.isArray(item) ? item.map(text).join('') : isValidElement(item) ? text(item.props.children) : String(item ?? '')

function render({ overrideName, busy = {}, scheduled, vertical = 'custom', open = true } = {}) {
  const picks = [],
    updates = [],
    labels = []
  let root
  // Replay the Settings button during the first server render. React rerenders
  // with the actual sheet state. Keep handlers from the last render only.
  function capture(...args) {
    const element = createElement(...args)
    if (element.type === 'label') labels.push(element)
    if (element.props['aria-label'] === 'Live Studio') {
      root = element
      if (open) {
        open = false
        const side = nodes(root).find((n) => n.props['aria-label'] === 'Stream information')
        nodes(side)
          .find((n) => n.type === 'button' && text(n).trim() === 'Scenes')
          .props.onClick()
      }
    }
    return element
  }
  capture.Fragment = Fragment
  const mod = { exports: {} }
  new Function('module', 'require', 'capture', code)(mod, createRequire(import.meta.url), capture)
  const { StudioHome, OutputSettings, studioScenes, formatName } = mod.exports
  const custom = { id: 'scene-7792', name: 'Desk & overhead' }
  const scenes = [...studioScenes, custom]
  const output = createElement(OutputSettings, {
    options: { height: 1080, rate: 'standard', latency: 'ultraLow', vertical },
    scheduled,
    disabled: false,
    cadence: {},
    link: '',
    update: (patch) => updates.push(patch),
  })
  const html = renderToStaticMarkup(
    createElement(StudioHome, {
      scene: custom.id,
      scenes,
      pick: (id) => picks.push(id),
      busy,
      ready: true,
      sceneTools: (close) => createElement('button', { onClick: close }, 'Manage scenes'),
      quality: '1080p',
      bitrate: '6000 kbps',
      source: 'Test source',
      local: { formatName: formatName[vertical], overrideName, output, recording: false },
    }),
  )
  const all = nodes(root)
  const quick = all.find((n) => n.props['aria-label'] === 'Current scene').props
  const sheet = all.find((n) => n.props['aria-label'] === 'Scenes')
  const rows = nodes(sheet).filter((n) => n.type === 'button' && n.props['aria-pressed'] !== undefined)
  const select = (label) => nodes(labels.find((n) => text(n).startsWith(label))).find((n) => n.type === 'select').props
  return { html, quick, rows, scenes, picks, custom, all, select, updates, formatName }
}

test('Settings and the Scenes sheet share built-ins, saved scene names, active selection and switch IDs', () => {
  const { quick, rows, scenes, custom, picks, html } = render()
  assert.match(html, /Manage scenes/)
  assert.equal(quick.value, custom.id)
  assert.equal(quick.title, custom.name)
  const options = nodes(quick.children).map((n) => ({ id: n.props.value, name: text(n) }))
  assert.deepEqual(options, scenes)
  assert.deepEqual(
    rows.map((n) => n.props['aria-pressed']),
    scenes.map((s) => s.id === custom.id),
  )
  for (const [i, scene] of scenes.entries()) {
    assert.ok(text(rows[i]).startsWith(scene.name))
    quick.onChange({ currentTarget: { value: scene.id } })
    rows[i].props.onClick()
    assert.deepEqual(picks.splice(0), [scene.id, scene.id])
  }
})

test('An override hides the underlying selection and both scene controls respect the same locks', () => {
  for (const lock of ['scene', 'break', 'intro']) {
    const overrideName = 'Director · Close up'
    const { quick, rows, scenes } = render({ overrideName, busy: { [lock]: true } })
    const options = nodes(quick.children)
    assert.equal(quick.value, '')
    assert.equal(quick.title, overrideName)
    assert.ok(options.some((n) => n.props.disabled && n.props.value === '' && text(n) === overrideName))
    assert.ok(quick.disabled)
    assert.equal(rows.length, scenes.length)
    assert.ok(rows.every((n) => n.props.disabled && n.props['aria-pressed'] === false))
  }
})

test('The quality summary and Formats picker agree, and an unscheduled stream can still change latency', () => {
  for (const vertical of ['custom', 'fit', 'center', 'portrait', 'off']) {
    const { all, select, formatName, updates } = render({ vertical, open: false })
    const picker = select('Formats')
    assert.equal(picker.value, vertical)
    const label = text(nodes(picker.children).find((n) => n.props.value === vertical))
    assert.equal(label, formatName[vertical])
    assert.ok(all.some((n) => n.type === 'button' && text(n).includes('1080p') && text(n).includes(label)))
    const latency = select('Latency')
    assert.equal(latency.value, 'ultraLow')
    assert.ok(!latency.disabled)
    latency.onChange({ currentTarget: { value: 'low' } })
    assert.deepEqual(updates, [{ latency: 'low' }])
  }
})

test('Scheduled latency and DVR come from YouTube, including unconfirmed settings, without locking formats', () => {
  for (const [latency, dvr, state] of [
    ['normal', false, 'off'],
    ['low', true, 'on'],
    [null, null, 'unconfirmed'],
  ]) {
    const { select, html } = render({ scheduled: { latency, dvr }, open: false })
    const control = select('Latency')
    assert.equal(control.value, latency ?? '')
    assert.ok(control.disabled)
    assert.ok(nodes(control.children).some((n) => n.props.value === control.value))
    assert.ok(!select('Formats').disabled)
    assert.ok(html.includes('DVR ' + state))
  }
})
