import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  entryPoints: ['src/renderer/src/components/IntroTemplates.tsx'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['react'],
  loader: { '.css': 'empty' },
})

// Use the same controls for both studios, without opening a renderer or a file picker.
function controls() {
  const values = [],
    calls = []
  let index = 0
  const runtime = {
    ...require('react'),
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = initial
      return [
        values[i],
        (next) => {
          values[i] = next
        },
      ]
    },
  }
  const mod = { exports: {} }
  new Function('module', 'require', outputFiles[0].text)(mod, (id) => (id === 'react' ? runtime : require(id)))
  const props = {
    canSave: true,
    disabled: false,
    edit: async (action) => {
      calls.push(action)
      return true
    },
  }
  function draw() {
    const nodes = []
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!isValidElement(node)) return
      nodes.push(node)
      visit(node.props.children)
    }
    index = 0
    visit(mod.exports.IntroTemplates(props))
    return (key) => nodes.find((x) => x.type === key || x.props.children === key)?.props
  }
  return { props, calls, draw }
}

test('Shared intro controls normalize names and require explicit use or confirmed removal', async () => {
  const { props, calls, draw } = controls()
  draw()('Save as template').onClick()
  draw()('input').onChange({ target: { value: '  My   intro ' } })
  draw()('Save').onClick()
  await Promise.resolve()
  assert.deepEqual(calls, [{ kind: 'saveTemplate', label: 'My intro' }])
  props.templates = [
    { id: 'one', label: 'My intro', current: true },
    { id: 'two', label: 'Weekend' },
  ]
  draw()('input').onChange({ target: { value: 'MY INTRO' } })
  assert.ok(draw()('Save').disabled)
  assert.ok(draw()('Use').disabled)
  draw()('select').onChange({ target: { value: 'two' } })
  assert.equal(calls.length, 1)
  assert.ok(!draw()('Use').disabled)
  draw()('Use').onClick()
  await Promise.resolve()
  assert.deepEqual(calls[1], { kind: 'useTemplate', templateId: 'two' })
  draw()('Remove').onClick()
  assert.equal(calls.length, 2)
  draw()('Cancel').onClick()
  assert.equal(calls.length, 2)
  draw()('Remove').onClick()
  draw()('Remove template').onClick()
  assert.deepEqual(calls[2], { kind: 'removeTemplate', templateId: 'two' })
})

test('Intro templates remain selectable without an active clip and lock during protected playback', () => {
  const { props, draw } = controls()
  props.canSave = false
  assert.equal(draw()('button'), undefined)
  props.templates = [{ id: 'one', label: 'Opener' }]
  draw()('button').onClick()
  assert.equal(draw()('Save'), undefined)
  assert.ok(!draw()('Use').disabled)
  props.disabled = true
  assert.ok(draw()('Use').disabled && draw()('Remove').disabled && draw()('select').disabled)
})
