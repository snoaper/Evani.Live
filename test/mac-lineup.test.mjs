import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { Children, isValidElement } from 'react'

const require = createRequire(import.meta.url)
const code = buildSync({
  stdin: {
    contents: "export * from './showPlan'; export {useGuidedShow} from './GuidedShow'",
    resolveDir: resolve('preview'),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', './showWindow', './Lineup'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text
const lineup = [
  { topic: 'Introduction', target: 'camera', link: '', script: '  Welcome back!  ' },
  { topic: 'Play', target: 'link', link: 'https://example.com/game', script: 'Can you hear this?' },
  { topic: 'Compare', target: 'capture:4', link: '', script: 'Pick a winner.' },
]

function video() {
  const track = { kind: 'video', readyState: 'live', enabled: true, muted: false }
  return { readyState: 3, videoWidth: 1920, videoHeight: 1080, srcObject: { getVideoTracks: () => [track] }, track }
}

function elements(element) {
  if (!isValidElement(element)) return []
  return [element, ...Children.toArray(element.props.children).flatMap(elements)]
}

// Real guide, agenda normalization and frame checks. Substitute only hooks,
// the setup modal, local storage, time and the owned show window.
function fixture(t) {
  const values = [],
    effects = [],
    timers = new Set(),
    stored = new Map(),
    shown = []
  let index,
    dirty,
    guide,
    now = 0
  function state(initial) {
    const i = index++
    if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
    return [
      values[i],
      (next) => {
        const updated = typeof next === 'function' ? next(values[i]) : next
        if (!Object.is(updated, values[i])) dirty = true
        values[i] = updated
      },
    ]
  }
  const hooks = {
    ...require('react'),
    useState: state,
    useRef: (initial) => state({ current: initial })[0],
    useLayoutEffect(run, deps) {
      const i = index++
      if (values[i] && deps.every((d, j) => Object.is(d, values[i].deps[j]))) return
      effects.push(() => {
        values[i]?.cleanup?.()
        values[i] = { deps, cleanup: run() }
      })
    },
  }
  t.after(() => {
    values.forEach((v) => v?.cleanup?.())
    assert.equal(timers.size, 0)
  })
  const camera = video(),
    desktop = video(),
    game = video()
  const stage = {
    ready: () => true,
    matches: (track) => track === game.track,
    show: (url) => shown.push(url),
    close() {},
  }
  function Lineup() {}
  const mod = { exports: {} }
  new Function('module', 'require', 'localStorage', 'performance', 'setInterval', 'clearInterval', code)(
    mod,
    (key) =>
      key === 'react'
        ? hooks
        : key === './Lineup'
          ? { Lineup }
          : key === './showWindow'
            ? { createShowWindow: () => stage }
            : require(key),
    { getItem: (key) => stored.get(key), setItem: (key, text) => stored.set(key, text) },
    { now: () => now },
    (fn) => {
      timers.add(fn)
      return fn
    },
    (fn) => timers.delete(fn),
  )
  const plan = mod.exports
  const p = {
    channel: 'host',
    id: 'episode',
    safe: true,
    setupLocked: false,
    onAir: false,
    directing: false,
    hold: '',
    agenda: plan.compileLineup(lineup).agenda,
    screens: [
      { id: 'capture:4', name: 'Desktop', video: desktop },
      { id: 'game', name: 'Show', video: game },
    ],
    background: camera,
    sound: t.mock.fn(),
    beforeCut: t.mock.fn(),
    save: t.mock.fn((a) => {
      p.agenda = a
    }),
  }
  function render() {
    for (let i = 0; i < 10; i++) {
      dirty = false
      index = 0
      guide = plan.useGuidedShow(p)
      effects.splice(0).forEach((fn) => fn())
      if (!dirty) return guide
    }
    assert.fail('Guide did not settle')
  }
  function click(label, repeat = false) {
    const button = elements(guide.controls).find((el) => el.type === 'button' && el.props.children === label)
    assert.ok(button, label)
    now += 500
    button.props.onClick()
    if (repeat) button.props.onClick()
    return render()
  }
  function setup() {
    render()
    click('Show lineup')
    const modal = elements(guide.controls).find((el) => el.type === Lineup).props
    const { agenda, segments } = plan.compileLineup(lineup)
    modal.bind('game')
    modal.save(agenda, segments)
    render()
  }
  return {
    plan,
    p,
    desktop,
    camera,
    game,
    shown,
    render,
    click,
    setup,
    tick: () => {
      for (const fn of [...timers]) fn()
      return render()
    },
  }
}

test('reordering moves topic, link, shot and private script together; invalid rows cannot be saved', (t) => {
  const { plan } = fixture(t)
  const moved = plan.reorder(lineup, 1, 0)
  assert.deepEqual(moved, [lineup[1], lineup[0], lineup[2]])
  assert.equal(plan.reorder(lineup, -1, 0), lineup)
  const { agenda, segments } = plan.compileLineup(moved)
  assert.deepEqual(agenda.topics, ['Play', 'Introduction', 'Compare'])
  assert.deepEqual(agenda.links, [lineup[1].link, '', ''])
  assert.equal(segments[1].script, 'Welcome back!')
  assert.doesNotMatch(JSON.stringify(agenda), /Welcome|winner|capture:4/)
  for (const link of ['', 'http://example.org', 'javascript:alert(1)', 'https://user:pass@example.org']) {
    assert.throws(() => plan.compileLineup([lineup[0], { ...lineup[1], link }]), /Segment 2.*HTTPS/)
  }
  assert.throws(() => plan.compileLineup([{ ...lineup[0], script: 'a'.repeat(12001) }]), /script/i)
})

test('reloading keeps scripts only for the same topic and link order and forgets screen permissions', (t) => {
  const { plan, p } = fixture(t)
  const { agenda, segments } = plan.compileLineup(lineup)
  const raw = plan.storeSegments(agenda, segments)
  assert.doesNotMatch(raw, /capture:4/)
  const restored = plan.readSegments(raw, agenda)
  assert.deepEqual(restored, [segments[0], segments[1], { ...segments[2], target: 'choose' }])
  assert.throws(() => plan.segmentShot(restored[2].target, p), /shared screen/)
  const changed = plan.compileLineup(plan.reorder(lineup, 0, 1)).agenda
  for (const a of [changed, { ...agenda, links: ['', 'https://example.org/other', ''] }]) {
    assert.ok(plan.readSegments(raw, a).every((s) => !s.script))
  }
  assert.ok(plan.readSegments('not JSON', agenda).every((s) => !s.script))
  const tampered = JSON.parse(raw)
  tampered.segments[0].script = 'password: FakeValue1234'
  tampered.segments[2].target = 'capture:4'
  const safe = plan.readSegments(JSON.stringify(tampered), agenda)
  assert.equal(safe[0].script, '')
  assert.notEqual(safe[2].target, 'capture:4')
})

test('stream review checks the complete lineup without navigating, cutting or disclosing the script', (t) => {
  const f = fixture(t)
  f.setup()
  const guide = f.render()
  assert.match(guide.preflight(), /3 checked/)
  f.game.track.muted = true
  assert.match(guide.preflight(), /02.*window/i)
  assert.doesNotMatch(guide.preflight(), /https|hear|Welcome|winner/)
  assert.equal(guide.active,false)
  assert.equal(f.p.agenda.current,0)
  assert.deepEqual(f.shown,[])
})

test('Next validates the selected share before cutting, advances once and restores studio sound on Finish', (t) => {
  const f = fixture(t)
  f.setup()
  const first = f.click('Try lineup')
  assert.equal(first.shot.video, f.camera)
  assert.equal(first.reader.initial, 'Welcome back!')
  const before = f.p.beforeCut.mock.callCount()
  f.game.track.muted = true
  assert.equal(f.click('Next').shot, first.shot)
  f.game.track.muted = false
  f.p.screens[1].video = f.desktop
  const blocked = f.click('Next')
  assert.equal(blocked.reader.identity, first.reader.identity)
  assert.equal(f.p.agenda.current, 0)
  assert.deepEqual(f.shown, [])
  assert.equal(f.p.beforeCut.mock.callCount(), before)
  f.p.screens[1].video = f.game
  const second = f.click('Next', true)
  assert.equal(second.shot.video, f.game)
  assert.equal(second.reader.initial, lineup[1].script)
  assert.notEqual(second.reader.identity, first.reader.identity)
  assert.deepEqual(f.shown, [lineup[1].link])
  assert.equal(f.p.agenda.current, 1)
  assert.equal(f.click('Next').shot.video, f.desktop)
  assert.equal(f.p.sound.mock.calls.at(-1).arguments[0], 'capture:4')
  const done = f.click('Finish')
  assert.deepEqual(f.p.agenda.done, [true, true, true])
  assert.equal(done.active, false)
  assert.equal(done.shot, undefined)
  assert.equal(done.reader, undefined)
  assert.equal(f.p.sound.mock.calls.at(-1).arguments[0], undefined)
  assert.equal(f.plan.advanceAgenda(f.p.agenda), f.p.agenda)
})

test('Step away holds the shot and script, a manual cut releases it, and Resume restores the same segment', (t) => {
  const f = fixture(t)
  f.setup()
  const start = f.click('Try lineup')
  start.reader.onSave('Revised opening')
  f.render()
  const held = f.click('Step away')
  assert.equal(held.shot, start.shot)
  assert.equal(held.reader.guided.paused, true)
  held.manual()
  assert.equal(f.render().shot, undefined)
  f.camera.track.enabled = false
  assert.equal(f.click('Resume').reader.guided.paused, true)
  f.camera.track.enabled = true
  const restored = f.click('Resume')
  assert.equal(restored.shot.video, f.camera)
  assert.equal(restored.reader.identity, start.reader.identity)
  assert.equal(restored.reader.initial, 'Revised opening')
  assert.equal(restored.visible, true)
  f.p.hold = 'Intro playing'
  assert.equal(f.render().reader.guided.paused, true)
  assert.equal(f.click('Next').shot, restored.shot)
  f.p.hold = ''
  f.camera.track.readyState = 'ended'
  const missing = f.tick()
  assert.equal(missing.shot, restored.shot)
  assert.equal(missing.reader.guided.paused, true)
  assert.equal(f.p.agenda.current, 0)
  assert.equal(f.click('Stop guide').reader, undefined)
})

test('rehearsal restores the starting topic before going live and private scripts stay channel-scoped', (t) => {
  const f = fixture(t)
  f.setup()
  f.p.directing = true
  f.render()
  assert.equal(f.click('Try lineup').active, false)
  f.p.directing = false
  f.render()
  assert.equal(f.click('Try lineup').active, true)
  assert.equal(f.click('Next').shot.video, f.game)
  assert.equal(f.p.agenda.current, 1)
  f.p.onAir = true
  assert.equal(f.render().active, false)
  assert.equal(f.p.agenda.current, 0)
  assert.deepEqual(f.p.agenda.done, [false, false, false])
  assert.equal(f.click('Start lineup').reader.initial, 'Welcome back!')
  f.p.safe = false
  assert.equal(f.render().reader, undefined)
  f.p.safe = true
  f.p.channel = 'different'
  f.render()
  const other = f.click('Start lineup')
  assert.equal(other.reader, undefined)
  assert.equal(other.shot, undefined)
})
