import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['preview/SceneEditor.tsx'],
  platform: 'node',
  bundle: true,
  format: 'cjs',
  jsx: 'automatic',
  write: false,
  external: ['react'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text

// Exercise the side panel in isolation without mounting a studio or opening devices.
function editor(overrides = {}, component = 'SceneEditor') {
  const calls = []
  const props = {
    initial: 'edit',
    selected: 'desk',
    entries: [
      { id: 'desk', name: 'Desk', kind: 'cameraOnly' },
      { id: 'both', name: 'Two cameras COPY', kind: 'twoCameras' },
    ],
    current: 'Screen + camera · Test picture',
    currentKind: 'cameraCorner',
    onSave: (...args) => calls.push(args),
    onDelete: (id) => calls.push(id),
    onClose: () => calls.push('close'),
    ...overrides,
  }
  let index
  const state = []
  const react = {
    useState(initial) {
      const i = index++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [state[i], (value) => (state[i] = value)]
    },
  }
  const m = { exports: {} }
  new Function('module', 'require', code)(m, (k) => (k === 'react' ? react : require(k)))
  function nodes() {
    index = 0
    const list = []
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!isValidElement(node)) return
      list.push(node)
      visit(node.props.children)
    }
    visit(m.exports[component](props))
    return list
  }
  const find = (key) =>
    nodes().find(
      ({ type, props: p }) =>
        type === key || p.type === key || p.children === key || p.role === key || p['aria-label'] === key,
    )?.props
  return {
    calls,
    find,
    nodes,
    submit: () => find('form').onSubmit({ preventDefault() {} }),
    change: (key, value) => find(key).onChange({ target: { value, checked: value } }),
  }
}

test('Cleanup confirms the named saved layout, keeps the list open and separates hiding from deletion', () => {
  const toggles = []
  const { calls, find, nodes } = editor({ hidden: ['cameraOnly'], onToggle: (id) => toggles.push(id) }, 'DeleteScenes')
  assert.equal(find('Delete Camera only'), undefined)
  find('Show Camera only').onClick()
  find('Hide Break').onClick()
  assert.deepEqual(toggles, ['cameraOnly', 'break'])
  assert.deepEqual(calls, [])
  find('Delete Desk').onClick()
  assert.ok(find('Keep scene').autoFocus)
  find('Keep scene').onClick()
  assert.deepEqual(calls, [])
  find('Delete Two cameras COPY').onClick()
  const confirmation = nodes().find((node) => node.props.className === 'ev-scene-confirm')
  assert.ok(confirmation)
  assert.ok(confirmation.props.children[0].props.children.includes('Two cameras COPY'))
  const confirm = nodes().find(
    (node) => node.type === 'button' && node.props.children === 'Delete' && !node.props['aria-label'],
  )
  confirm.props.onClick()
  assert.deepEqual(calls, ['both'])
  find('Done').onClick()
  assert.deepEqual(calls, ['both', 'close'])
})

test('Cleanup reports storage errors and preserves the confirmation until cancelled', () => {
  const { find, calls } = editor(
    {
      hidden: [],
      onDelete() {
        throw Error('Storage unavailable')
      },
    },
    'DeleteScenes',
  )
  find('Delete Desk').onClick()
  find('Delete').onClick()
  assert.equal(find('alert').children, 'Storage unavailable')
  find('Keep scene').onClick()
  assert.equal(find('alert'), undefined)
  assert.deepEqual(calls, [])
})

test('Add scene saves the current layout without overwriting the selected scene', () => {
  const { calls, find, submit, change } = editor({ initial: 'add' })
  assert.equal(find('select'), undefined)
  assert.equal(find('Delete scene'), undefined)
  assert.equal(find('text').maxLength, 48)
  assert.ok(find('Screen + camera · Test picture'))
  change('text', '  ')
  assert.equal(find('Save scene').disabled, true)
  submit()
  change('text', '  Desk demo  ')
  submit()
  assert.deepEqual(calls, [['Desk demo', 'current', undefined]])
})

test('Rename preserves the saved layout unless the host chooses to replace it', () => {
  const { calls, find, submit, change } = editor()
  assert.equal(find('text').value, 'Desk')
  assert.equal(find('Save changes').disabled, true)
  change('text', 'Close up')
  submit()
  change('checkbox', true)
  assert.ok(find('Screen + camera · Test picture'))
  submit()
  change('select', 'both')
  assert.equal(find('checkbox').checked, false)
  assert.equal(find('text').value, 'Two cameras COPY')
  assert.deepEqual(calls, [
    ['Close up', 'desk', 'desk'],
    ['Close up', 'current', 'desk'],
  ])
})

test('All five built-ins are copy-only, with unique default names and optional layout replacement', () => {
  const { calls, find, nodes, submit, change } = editor({ selected: 'twoCameras' })
  assert.equal(nodes().filter((node) => node.type === 'option').length, 7)
  assert.equal(find('Delete scene'), undefined)
  assert.equal(find('text').value, 'Two cameras copy 2')
  assert.equal(find('Save copy').disabled, false)
  submit()
  for (const id of ['full', 'cameraCorner', 'cameraOnly', 'break']) {
    change('select', id)
    assert.equal(find('Delete scene'), undefined)
    assert.equal(find('Save copy').disabled, false)
  }
  change('checkbox', true)
  submit()
  assert.deepEqual(calls, [
    ['Two cameras copy 2', 'twoCameras', undefined],
    ['Break copy', 'current', undefined],
  ])
})

test('Only explicit confirmation deletes a saved scene, switching away cancels confirmation', () => {
  const { find, calls, change } = editor()
  find('Delete scene').onClick()
  assert.equal(find('form'), undefined)
  find('Keep scene').onClick()
  find('Delete scene').onClick()
  change('select', 'both')
  assert.equal(find('Delete'), undefined)
  assert.deepEqual(calls, [])
  find('Delete scene').onClick()
  find('Delete').onClick()
  assert.deepEqual(calls, ['both'])
})

test('Storage errors are shown inline, leaving the form open for correction or cancellation', () => {
  const { find, calls, change, submit } = editor({
    onSave() {
      throw Error('Name taken')
    },
    onDelete() {
      throw Error('Could not delete')
    },
  })
  change('text', 'Break')
  submit()
  assert.equal(find('alert').children, 'Name taken')
  assert.equal(find('text').value, 'Break')
  change('text', 'Break 2')
  assert.equal(find('alert'), undefined)
  find('Delete scene').onClick()
  find('Delete').onClick()
  assert.equal(find('alert').children, 'Could not delete')
  find('Close scene editor').onClick()
  assert.deepEqual(calls, ['close'])
})
