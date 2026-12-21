import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  stdin: {
    contents:
      "export {LineupEditor} from './LineupEditor';export {default as LivePlanner} from './LivePlanner';export * from './lineupTime';export {cleanLineupBrief} from '../../../shared/lineupProducer'",
    resolveDir: resolve('src/renderer/src/components'),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom', './VoicePlanner', './LineupProducer'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const all = (node) =>
  Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node, ...all(node.props.children)] : []
const text = (node) =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement(node) ? text(node.props.children) : String(node ?? '')
function LineupProducer() {
  return null
}

// Render the actual controls and validation against an isolated bridge. No
// show window, external page, computer source or broadcast is opened here.
function runtime(studio) {
  const values = [],
    effects = []
  let index
  const hooks = {
    useMemo(fn, deps) {
      const i = index++
      if (!values[i] || !deps?.every((d, j) => Object.is(d, values[i].deps[j]))) values[i] = { deps, value: fn() }
      return values[i].value
    },
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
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
    useEffect(effect, deps) {
      const i = index++
      if (values[i] && deps.every((d, j) => Object.is(d, values[i][j]))) return
      values[i] = deps
      effects.push(effect)
    },
  }
  const mod = { exports: {} }
  new Function('module', 'require', 'window', 'document', 'requestAnimationFrame', code)(
    mod,
    (key) =>
      key === 'react'
        ? hooks
        : key === 'react-dom'
          ? { createPortal: (node) => node }
          : key === './VoicePlanner'
            ? { VoicePlanner: () => null }
            : key === './LineupProducer'
              ? { LineupProducer }
              : require(key),
    { studio },
    { body: {} },
    (fn) => fn(),
  )
  return {
    ...mod.exports,
    render(Component, props) {
      index = 0
      const tree = Component(props)
      if (tree.type === 'dialog') tree.props.ref.current = { showModal() {}, close() {} }
      effects.splice(0).forEach((effect) => effect())
      return tree
    },
  }
}

const start = new Date(2030, 0, 2, 18, 30).getTime()
const details = { title: 'Example show', description: 'An introduction', at: start }
const plan = (id, show, broadcastId = null) => ({
  id,
  ...show,
  tags: [],
  thumbnail: null,
  privacy: 'private',
  broadcastId,
  yt: null,
  prevBroadcastId: null,
})

async function fixture(segments, planId, eventState, newShow) {
  const calls = [],
    windows = [],
    refreshed = [],
    saved = []
  const show = planId ? details : { title: '', description: '' }
  const linked = eventState ? 'event' : null
  let tree,
    closed = false
  const studio = {
    planVoice() {
      assert.fail('Only the Producer panel may request voice planning')
    },
    buildLineup() {
      assert.fail('Only the Producer panel may build a proposal')
    },
    async lineup(request) {
      calls.push(request)
      if (request.op === 'load')
        return { ok: true, segments, planId, show, plan: planId && plan(planId, show, linked), revision: 'initial' }
      const id = request.planId || (request.show.at ? 'created' : undefined)
      return {
        ok: true,
        segments: request.segments,
        show: request.show,
        planId: id,
        plan: id && plan(id, request.show, linked),
        revision: 'next',
      }
    },
    async segmentWindow(action, url) {
      windows.push([action, url])
      const open = action === 'preview' || action === 'show'
      return { open, ready: open }
    },
    async liveRefresh(pid) {
      refreshed.push(pid)
    },
  }
  const app = runtime(studio)
  function render() {
    tree = app.render(app.LineupEditor, {
      pid: 'project',
      planId,
      eventState,
      newShow,
      onSaved: (plan, review) => saved.push({ plan, review }),
      close: () => {
        closed = true
      },
    })
  }
  const field = (name) =>
    all(tree).find(
      (n) => n.props['data-test'] === name || n.type === name || (n.type === 'input' && n.props.type === name),
    )
  const button = (name) =>
    all(tree).find((n) => n.type === 'button' && (text(n) === name || n.props['aria-label'] === name))
  const producer = () => field(LineupProducer).props
  const edit = (name, value) => {
    field(name).props.onChange({ target: { value } })
    render()
  }
  async function click(name) {
    const b = button(name)
    assert.ok(b, 'missing button ' + name)
    assert.ok(!b.props.disabled, 'disabled button ' + name)
    b.props.onClick()
    await flush()
    render()
  }
  render()
  await flush()
  render()
  return {
    click,
    button,
    field,
    edit,
    producer,
    cleanCurrent: () => app.cleanLineupBrief({ ...producer().current, notes: '' }),
    apply(proposal) {
      producer().apply(proposal)
      render()
    },
    render,
    studio,
    calls,
    windows,
    refreshed,
    saved,
    closed: () => closed,
    body: () => text(tree),
  }
}

test('Windows lineup rehearses the ordered show, with private scripts and explicit link previews', async () => {
  const opening = { topic: 'Opening', target: '@keep' }
  const demo = { topic: 'Demo', target: '@link', link: 'https://example.com/demo', script: 'Private speaking notes' }
  const f = await fixture([opening, demo], 'plan')
  assert.deepEqual(f.calls, [{ op: 'load', planId: 'plan' }])
  await f.click('Move segment down')
  assert.equal(f.field('lu-topic').props.value, opening.topic)
  await f.click('+ Add segment')
  f.edit('lu-topic', '  Ask    chat  ')
  f.edit('select', '@camera')
  f.edit('url', 'https://example.com/poll')
  f.edit('lu-script', 'Thank regulars')
  await f.click('Rehearse')
  assert.equal(f.field('lu-script').props.value, demo.script)
  assert.doesNotMatch(text(f.field('ol')), /Private speaking notes|example\.com|Thank regulars/)
  assert.deepEqual(f.windows, [['status', undefined]])
  await f.click('Preview link')
  assert.deepEqual(f.windows.at(-1), ['preview', demo.link])
  assert.deepEqual(f.refreshed, ['project'])
  await f.click('Bring window forward ↗')
  await f.click('Next segment →')
  assert.equal(text(f.field('h3')), 'Opening')
  await f.click('← Previous')
  assert.equal(text(f.field('h3')), 'Demo')
  await f.click('Edit segment')
  f.edit('lu-script', 'New notes')
  await f.click('Save to Planner')
  assert.deepEqual(f.calls.at(-1), {
    op: 'save',
    planId: 'plan',
    revision: 'initial',
    show: details,
    segments: [
      { ...demo, script: 'New notes' },
      opening,
      { topic: 'Ask chat', target: '@camera', link: 'https://example.com/poll', script: 'Thank regulars' },
    ],
  })
  assert.match(f.body(), /Load today’s plan/)
  await f.click('Remove')
  await f.click('Cancel')
  assert.equal(f.field('lu-topic').props.value, 'Demo')
  await f.click('Remove')
  await f.click('Remove segment')
  await f.click('Save to Planner')
  assert.equal(f.calls.at(-1).revision, 'next')
  assert.equal(f.calls.at(-1).segments.length, 2)
  await f.click('Close lineup')
  assert.ok(f.closed())
})

test('Windows docks Producer inside the lineup and the same large script can be edited in place and in rehearsal', async () => {
  const f = await fixture([
    { topic: 'Opening', target: '@camera', script: 'Start here.' },
    { topic: 'Challenge', target: '@keep' },
  ])
  const dock = f.producer().dock
  const slot = all(f.field('dialog')).find((node) => node.props.className === 'lp-slot')
  assert.ok(dock)
  assert.equal(slot.props.ref, dock)
  const script = () => f.field('lu-script').props
  assert.equal(script().maxLength, 12000)
  assert.equal(script().value, 'Start here.')
  assert.equal(all(f.field('dialog')).filter((n) => n.props['data-test'] === 'lu-script').length, 1)
  const revision = f.producer().revision
  f.edit('lu-script', 'New opening.\nAsk chat for tips.')
  const updated = f.producer().revision
  assert.notEqual(updated, revision)
  assert.equal(f.cleanCurrent().segments[0].script, script().value)
  const second = all(f.field('ol')).filter((node) => node.type === 'button')[1]
  assert.match(text(second), /Challenge/)
  second.props.onClick()
  f.render()
  assert.equal(f.producer().dock, dock)
  assert.equal(f.producer().revision, updated)
  assert.equal(f.producer().disabled, false)
  assert.equal(f.cleanCurrent().selected, 2)
  assert.equal(script().value, '')
  f.edit('lu-script', 'Second segment.')
  await f.click('Rehearse')
  assert.equal(script().value, 'New opening.\nAsk chat for tips.')
  f.edit('lu-script', 'Revised during read-through.')
  await f.click('Next segment →')
  assert.equal(script().value, 'Second segment.')
  f.edit('lu-script', '')
  assert.equal(script().value, '')
  await f.click('← Previous')
  await f.click('Edit segment')
  assert.equal(script().value, 'Revised during read-through.')
  assert.equal(f.cleanCurrent().segments[0].script, script().value)
  assert.equal(f.cleanCurrent().segments[1].script, '')
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.windows, [['status', undefined]])
  await f.click('Save lineup')
  assert.deepEqual(f.calls.at(-1).segments, [
    { topic: 'Opening', target: '@camera', script: 'Revised during read-through.' },
    { topic: 'Challenge', target: '@keep' },
  ])
  assert.deepEqual(f.calls.at(-1).show, { title: '', description: '' })
})

test('Private changes invalidate pending Producer drafts even if both versions are withheld', async () => {
  const f = await fixture([{ topic: 'Demo', script: 'password: FIRST' }])
  const original = f.producer()
  f.edit('lu-script', 'password: SECOND')
  assert.equal(f.producer().withheld, true)
  assert.deepEqual(f.producer().current, original.current)
  assert.notEqual(f.producer().revision, original.revision)
  f.edit('lu-title', 'password: A')
  const prior = f.producer()
  f.edit('lu-title', 'password: B')
  assert.deepEqual(f.producer().current, prior.current)
  assert.notEqual(f.producer().revision, prior.revision)
  assert.equal(f.calls.length, 1)
})

test('Empty project lineup blocks malformed and sensitive input, preserves unsaved work on a stale save', async () => {
  const f = await fixture([])
  assert.deepEqual(f.calls, [{ op: 'load', planId: undefined }])
  await f.click('Add first segment')
  f.edit('lu-topic', 'Game')
  f.edit('select', '@link')
  await f.click('Rehearse')
  assert.match(f.body(), /include a link/)
  for (const url of ['http://example.com', 'https://example.com/?token=sample-text-only']) {
    f.edit('url', url)
    assert.ok(f.button('Preview link').props.disabled)
    await f.click('Save lineup')
    assert.match(f.body(), /without login details/)
  }
  f.edit('url', 'https://example.com/')
  f.edit('lu-script', 'Example\u202e')
  await f.click('Save lineup')
  assert.match(f.body(), /hidden characters/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.windows.length, 1)
  f.edit('lu-script', 'Keep this edit')
  f.studio.lineup = async () => ({ ok: false, error: 'Lineup changed.' })
  await f.click('Save lineup')
  assert.match(f.body(), /Lineup changed/)
  await f.click('Close lineup')
  await f.click('Cancel')
  assert.equal(f.field('lu-script').props.value, 'Keep this edit')
  assert.equal(f.closed(), false)
  await f.click('Close lineup')
  await f.click('Discard changes')
  assert.ok(f.closed())
})

test('An undated draft becomes one plan, keeps its ID and estimates starts only across timed segments', async () => {
  const f = await fixture([
    { topic: 'Intro', target: '@keep', script: 'Private lines' },
    { topic: 'Demo', target: '@keep' },
    { topic: 'Q&A', target: '@keep' },
  ])
  f.edit('lu-title', 'Showtime')
  f.edit('lu-description', 'Why it matters')
  assert.ok(f.button('Review YouTube schedule').props.disabled)
  await f.click('Save lineup')
  assert.deepEqual(f.calls.at(-1).show, { title: 'Showtime', description: 'Why it matters' })
  assert.equal(f.saved.length, 0)
  f.edit('lu-start', '2030-01-02T18:30')
  const times = () =>
    all(f.field('ol'))
      .filter((node) => node.props['data-test'] === 'lu-time')
      .map(text)
  const clock = (minutes) =>
    new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }).format(start + minutes * 60_000)
  assert.deepEqual(times(), [clock(0)])
  f.edit('number', '15')
  assert.deepEqual(times(), [clock(0) + ' · 15 min', clock(15)])
  await f.click('Move segment down')
  assert.deepEqual(times(), [clock(0), '15 min'])
  await f.click('Move segment up')
  await f.click('Save to Planner')
  const show = { title: 'Showtime', description: 'Why it matters', at: start }
  assert.deepEqual(f.calls.at(-1).show, show)
  assert.equal(f.calls.at(-1).segments[0].minutes, 15)
  assert.deepEqual(f.saved, [{ plan: plan('created', show), review: false }])
  f.edit('lu-description', 'A new summary')
  await f.click('Review YouTube schedule')
  assert.equal(f.calls.at(-1).planId, 'created')
  assert.equal(f.calls.at(-1).revision, 'next')
  assert.deepEqual(f.saved.at(-1), { plan: plan('created', { ...show, description: 'A new summary' }), review: true })
  assert.doesNotMatch(JSON.stringify(f.saved), /Private lines|Intro|Demo/)
  assert.deepEqual(f.windows, [['status', undefined]])
})

test('A new day in Planner can open Lineup without replacing the private undated draft', async () => {
  const app = runtime({})
  const props = {
    view: { phase: 'idle', settings: { privacy: 'private' }, youtube: { signedIn: false } },
    pid: 'project',
    busy: {},
    now: start - 86400000,
  }
  const render = () => all(app.render(app.LivePlanner, props))
  const find = (key) => render().find((node) => node.props['data-test'] === key && !node.props.disabled)
  find('lpl-day-add').props.onClick()
  find('lpl-title').props.onChange({ target: { value: 'Calendar show' } })
  find('lpl-lineup').props.onClick()
  const { newShow } = render().find((n) => n.type === app.LineupEditor).props
  assert.equal(newShow.title, 'Calendar show')
  const f = await fixture(
    [{ topic: 'Private project segment', script: 'Private lines' }],
    undefined,
    undefined,
    newShow,
  )
  assert.equal(f.field('lu-start').props.value, app.localInput(newShow.at))
  assert.equal(f.field('lu-title').props.value, 'Calendar show')
  assert.doesNotMatch(f.body(), /Private project segment/)
  await f.click('Add first segment')
  f.edit('lu-topic', 'Welcome')
  f.edit('number', '12')
  assert.match(f.body(), /Agenda · 1 · 12 min/)
  await f.click('Save to Planner')
  assert.deepEqual(f.calls.at(-1).segments, [{ topic: 'Welcome', target: '@keep', minutes: 12 }])
  assert.deepEqual(f.calls.at(-1).show, newShow)
})

test('Windows lineup timing validates local times and preserves repeated hours', (t) => {
  const before = process.env.TZ
  process.env.TZ = 'Europe/London'
  t.after(() => {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  })
  const { localStart, estimatedStarts } = runtime({})
  assert.equal(localStart('2026-03-29T01:15'), undefined)
  const again = Date.parse('2026-10-25T01:15:12Z')
  assert.equal(localStart('2026-10-25T01:15', again), again)
  const { starts, total } = estimatedStarts([{ minutes: 90 }, { minutes: 35 }], Date.parse('2026-12-31T23:30:00Z'))
  assert.equal(total, 125)
  assert.equal(
    starts[1],
    new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(
      Date.parse('2027-01-01T01:00Z'),
    ),
  )
})

test('Preview checks a real local start, a safe public description and whole-minute durations before saving', async () => {
  const f = await fixture([{ topic: 'Welcome' }], 'plan', 'scheduled')
  assert.equal(f.field('lu-start').props.value, '2030-01-02T18:30')
  f.edit('lu-start', '')
  await f.click('Save lineup')
  assert.match(f.body(), /valid local date and time/)
  f.edit('lu-start', '2030-01-02T18:30')
  f.edit('lu-description', 'Unsafe\u202e')
  await f.click('Review YouTube update')
  assert.match(f.body(), /hidden characters/)
  f.edit('lu-description', 'Updated summary')
  for (const value of ['0', '1.5', '721', '1e40']) {
    f.edit('number', value)
    await f.click('Review YouTube update')
    assert.match(f.body(), /whole minutes/)
  }
  assert.equal(f.calls.length, 1)
  f.edit('number', '25')
  await f.click('Review YouTube update')
  assert.equal(f.saved.at(-1).plan.broadcastId, 'event')
  assert.equal(f.saved.at(-1).review, true)
})

for (const state of [undefined, 'scheduled', 'ended']) {
  test(
    'Planner opens a real review before ' +
      (state === 'scheduled' ? 'updating' : state ? 're-scheduling' : 'scheduling') +
      ' a lineup',
    async () => {
      const calls = []
      const app = runtime({
        async liveShow(_pid, request) {
          calls.push(request)
          return { ok: true }
        },
      })
      const record = plan('plan', details, state ? 'event' : null)
      const view = {
        phase: 'idle',
        settings: { privacy: 'public' },
        youtube: { signedIn: true, channel: 'Studio' },
        show: { plans: state ? [record] : [], yt: state ? { plan: { state } } : {} },
      }
      const props = { pid: 'project', view, busy: {}, now: start - 86400000, act: (_key, fn) => fn() }
      let tree
      function render() {
        tree = app.render(app.LivePlanner, props)
      }
      function get(key) {
        return all(tree).find((n) => n.props['data-test'] === key)
      }
      function click(key) {
        assert.ok(!get(key).props.disabled, key)
        get(key).props.onClick()
        render()
      }
      render()
      if (state) click('lpl-chip')
      click('lpl-lineup')
      const editor = all(tree).find((n) => n.type === app.LineupEditor)
      assert.equal(editor.props.planId, state ? 'plan' : undefined)
      const saved = { ...record, title: 'Public title' }
      editor.props.onSaved(saved, true)
      render()
      // Stale or pending host data must not accidentally authorize sending the old record.
      assert.ok(get('lpl-review-yes').props.disabled)
      view.show.plans = [saved]
      render()
      assert.equal(text(get('lpl-review-title')), 'TitlePublic title')
      assert.match(
        text(get('lpl-review')),
        state === 'scheduled'
          ? /Update the YouTube event\?/
          : state
            ? /Re-schedule on YouTube\?/
            : /Schedule on YouTube\?/,
      )
      const writes = () => calls.filter((c) => c.op !== 'ytCheck')
      assert.deepEqual(writes(), [])
      click('lpl-review-yes')
      await flush()
      assert.deepEqual(writes(), [
        state === 'scheduled'
          ? { op: 'ytUpdate', value: { planId: 'plan' } }
          : {
              op: state ? 'reschedule' : 'schedule',
              value: { planId: 'plan', privacy: 'private', confirmed: true, ...(state && { at: start }) },
            },
      ])
    },
  )
}

const proposal = {
  title: 'New show',
  description: 'Exploring the new game',
  segments: [
    { topic: 'Opening', minutes: 4, script: 'Welcome back', link: '', shot: 'studio' },
    { topic: 'Explain the rules', minutes: 6, script: 'Point out the clock', link: '', shot: 'camera' },
    { topic: 'Play', minutes: 15, script: 'Invite guesses', link: 'https://example.com/game', shot: 'link' },
  ],
}

test('Windows Producer sees the working lineup and applies a reversible, unsaved draft without touching the event', async () => {
  const existing = [
    {
      topic: 'Previous topic',
      link: 'https://example.com/demo',
      script: 'Private lines',
      minutes: 8,
      target: '@screen',
    },
  ]
  const f = await fixture(existing, 'plan', 'scheduled')
  f.edit('lu-start', '2030-01-03T19:00')
  await f.click('+ Add segment')
  f.edit('lu-script', 'Unsaved private script')
  assert.equal(f.producer().request, f.studio.planVoice)
  assert.equal(f.producer().build, f.studio.buildLineup)
  assert.equal(f.producer().replacing, true)
  assert.equal(f.producer().disabled, false)
  const timing = { start: '2030-01-03T19:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  const working = {
    title: details.title,
    description: details.description,
    ...timing,
    selected: 2,
    segments: [
      {
        topic: 'Previous topic',
        link: 'https://example.com/demo',
        minutes: 8,
        script: 'Private lines',
        shot: 'screen',
      },
      { topic: 'Untitled segment 2', script: 'Unsaved private script', shot: 'keep' },
    ],
  }
  assert.deepEqual(f.producer().current, working)
  assert.deepEqual(f.cleanCurrent(), { ...working, notes: '' })
  f.apply(proposal)
  assert.equal(f.field('lu-title').props.value, proposal.title)
  assert.equal(f.field('lu-description').props.value, proposal.description)
  assert.equal(f.field('lu-start').props.value, '2030-01-03T19:00')
  assert.equal(f.field('lu-script').props.value, 'Welcome back')
  assert.equal(f.field('select').props.value, '@original')
  assert.deepEqual(f.producer().current, {
    title: proposal.title,
    description: proposal.description,
    ...timing,
    selected: 1,
    segments: [
      { topic: 'Opening', minutes: 4, script: 'Welcome back', shot: 'studio' },
      { topic: 'Explain the rules', minutes: 6, script: 'Point out the clock', shot: 'camera' },
      { topic: 'Play', minutes: 15, link: 'https://example.com/game', script: 'Invite guesses', shot: 'link' },
    ],
  })
  assert.equal(f.calls.length, 1)
  assert.equal(f.saved.length, 0)
  assert.deepEqual(f.windows, [['status', undefined]])
  await f.click('Undo draft')
  assert.equal(f.field('lu-title').props.value, details.title)
  assert.equal(f.field('lu-start').props.value, '2030-01-03T19:00')
  assert.equal(f.field('lu-script').props.value, 'Unsaved private script')
  assert.deepEqual(f.producer().current, working)
  assert.equal(f.button('Undo draft'), undefined)
  f.apply(proposal)
  await f.click('Save to Planner')
  assert.equal(f.button('Undo draft'), undefined)
  assert.deepEqual(f.calls.at(-1), {
    op: 'save',
    planId: 'plan',
    revision: 'initial',
    show: { title: proposal.title, description: proposal.description, at: Date.parse('2030-01-03T19:00') },
    segments: [
      { topic: 'Opening', minutes: 4, script: 'Welcome back', target: '@original' },
      { topic: 'Explain the rules', minutes: 6, script: 'Point out the clock', target: '@camera' },
      { topic: 'Play', minutes: 15, script: 'Invite guesses', link: 'https://example.com/game', target: '@link' },
    ],
  })
  assert.equal(f.saved[0].review, false)
  assert.equal(f.saved[0].plan.broadcastId, 'event')
})

test('Empty and private partial work is handled safely, and closing Producer cannot discard the outer lineup', async () => {
  const f = await fixture([])
  assert.equal(f.producer().replacing, false)
  f.field('dialog').props.onCancel({ target: {}, currentTarget: {}, preventDefault: () => assert.fail('wrong dialog') })
  assert.equal(f.closed(), false)
  await f.click('Add first segment')
  assert.equal(f.producer().replacing, false)
  assert.deepEqual(f.producer().current, { title: '', description: '', segments: [] })
  f.edit('lu-script', 'Private unsaved text')
  assert.equal(f.producer().replacing, true)
  const partial = { script: 'Private unsaved text', shot: 'keep' }
  assert.deepEqual(f.producer().current, {
    title: '',
    description: '',
    selected: 1,
    segments: [{ ...partial, topic: 'Untitled segment 1' }],
  })
  f.edit('lu-title', 'Unsafe\u202e')
  f.edit('lu-topic', 'Keep me')
  f.edit('url', 'https://example.com/?token=sample-text-only')
  assert.deepEqual(f.producer().current, {
    title: '',
    description: '',
    selected: 1,
    segments: [{ ...partial, topic: 'Keep me' }],
  })
  assert.match(f.body(), /Producer skips sensitive text/)
  f.apply({ ...proposal, segments: [{ ...proposal.segments[0], shot: 'link' }] })
  assert.match(f.body(), /include a link/)
  assert.equal(f.field('lu-script').props.value, 'Private unsaved text')
  assert.equal(f.button('Undo draft'), undefined)
  await f.click('Remove')
  assert.equal(f.producer().disabled, true)
  await f.click('Cancel')
  f.apply(proposal)
  await f.click('Rehearse')
  assert.equal(f.producer().disabled, true)
  await f.click('Edit segment')
  f.edit('lu-script', 'Final version')
  assert.equal(f.button('Undo draft'), undefined)
  await f.click('Close lineup')
  assert.equal(f.producer().disabled, true)
  assert.ok(f.button('Discard changes'))
  assert.equal(f.calls.length, 1)
})

test('Producer follows unsaved selection and reorder across blank rows, keeping link-only and multiline script edits', async () => {
  const f = await fixture([{ topic: 'Opening', target: '@camera', script: 'Old intro' }])
  f.edit('lu-title', 'Unsaved title')
  f.edit('lu-description', 'Fresh description')
  f.edit('lu-script', 'New intro\nAsk chat for tips.')
  f.edit('number', '12')
  await f.click('+ Add segment')
  f.edit('number', '15')
  f.edit('select', '@screen')
  assert.equal(f.producer().current.selected, undefined)
  assert.equal(f.producer().current.segments.length, 1)
  await f.click('+ Add segment')
  f.edit('url', 'https://example.com/poll')
  f.edit('select', '@link')
  const intro = { topic: 'Opening', minutes: 12, script: 'New intro\nAsk chat for tips.', shot: 'camera' }
  const poll = { topic: 'Untitled segment 3', link: 'https://example.com/poll', script: '', shot: 'link' }
  assert.deepEqual(f.cleanCurrent(), {
    title: 'Unsaved title',
    description: 'Fresh description',
    notes: '',
    selected: 2,
    segments: [intro, poll],
  })
  await f.click('Move segment up')
  await f.click('Move segment up')
  assert.deepEqual(f.producer().current.segments, [{ ...poll, topic: 'Untitled segment 1' }, intro])
  assert.equal(f.producer().current.selected, 1)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.saved, [])
})

test('Producer never receives private links, credentials, source identities, event IDs or host permissions', async () => {
  const f = await fixture(
    [
      {
        topic: 'One',
        script: 'Safe words',
        target: 'window:PRIVATE',
        link: 'https://printer.local/private',
        deviceId: 'PRIVATE device',
        approved: true,
        sourceId: 'PRIVATE source',
      },
      {
        topic: 'Two',
        script: 'Look here https://example.com/?access_token=PRIVATE',
        target: '@keep',
      },
      {
        topic: 'Three',
        script: 'stream key is PRIVATE',
        link: 'https://example.com/?%74oken=PRIVATE',
        target: '@camera',
      },
    ],
    'PRIVATE plan',
    'scheduled',
  )
  f.edit('lu-title', 'password: PRIVATE')
  f.edit('lu-description', 'See https://localhost/PRIVATE')
  const brief = f.cleanCurrent()
  assert.deepEqual(brief, {
    title: '',
    description: '',
    notes: '',
    start: '2030-01-02T18:30',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    selected: 1,
    segments: [
      { topic: 'One', script: 'Safe words', shot: 'keep' },
      { topic: 'Two', script: '', shot: 'keep' },
      { topic: 'Three', script: '', shot: 'camera' },
    ],
  })
  assert.doesNotMatch(JSON.stringify(f.producer().current), /PRIVATE|printer|approved|target|sourceId|planId|event/)
  assert.match(f.body(), /Producer skips sensitive text/)
  assert.equal(f.field('url').props.value, 'https://printer.local/private')
  assert.equal(f.calls.length, 1)
})
