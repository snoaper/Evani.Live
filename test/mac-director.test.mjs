import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { Children, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const code = buildSync({
  entryPoints: ['preview/Director.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  external: ['react', '../src/renderer/src/cameraEffect'],
  jsx: 'automatic',
}).outputFiles[0].text

// Drive the actual Director and source hooks without a browser or camera.
function hooks(t) {
  const values = [],
    effects = []
  let index, dirty
  function state(initial) {
    const i = index++
    if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
    return [
      values[i],
      (next) => {
        const updated = typeof next === 'function' ? next(values[i]) : next
        if (updated !== values[i]) dirty = true
        values[i] = updated
      },
    ]
  }
  t.after(() => values.forEach((v) => v?.cleanup?.()))
  return {
    useState: state,
    useReducer(reduce, initial) {
      const [value, set] = state(initial)
      return [value, (action) => set((old) => reduce(old, action))]
    },
    useRef(initial) {
      return state({ current: initial })[0]
    },
    useLayoutEffect(effect, deps) {
      const i = index++
      if (values[i] && deps.every((d, j) => Object.is(d, values[i].deps[j]))) return
      effects.push(() => {
        values[i]?.cleanup?.()
        values[i] = { deps, cleanup: effect() }
      })
    },
    render(run) {
      for (let pass = 0; pass < 10; pass++) {
        dirty = false
        index = 0
        const result = run()
        effects.splice(0).forEach((f) => f())
        if (!dirty) return result
      }
      assert.fail('Unstable Director render')
    },
  }
}
function find(node, tag) {
  if (!isValidElement(node)) return []
  if (node.type === tag) return [node]
  return Children.toArray(node.props.children).flatMap((c) => find(c, tag))
}
class Stream {
  constructor(tracks) {
    this.tracks = tracks
  }
  getVideoTracks() {
    return this.tracks
  }
  getTracks() {
    return this.tracks
  }
}
function source(id) {
  const track = Object.assign(new EventTarget(), {
    readyState: 'live',
    enabled: true,
    label: id,
    getSettings: () => ({ deviceId: id }),
  })
  return { srcObject: new Stream([track]) }
}
function fixture(t, savedCamera) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 })
  const react = hooks(t)
  const program = Object.freeze({ width: 1080, height: 1920 })
  const track = { stop: t.mock.fn() }
  const board = {
    captureStream(fps) {
      if (fps === 20) return new Stream([{ readyState: 'live', enabled: true, stop() {} }])
      assert.equal(fps, 2)
      return new Stream([track])
    },
    getContext: () => ctx,
  }
  const images = [],
    labels = [],
    videos = []
  const ctx = {
    canvas: board,
    save() {},
    restore() {},
    resetTransform() {},
    fillRect() {},
    clearRect() {
      images.length = labels.length = 0
    },
    drawImage(image, ...bounds) {
      if (image.detached) throw Error('Frame closed')
      images.push({ image, bounds })
    },
    fillText(label) {
      labels.push(label)
    },
  }
  const document = {
    createElement(tag) {
      if (tag === 'canvas') return board
      assert.equal(tag, 'video')
      const video = {
        videoWidth: 1280,
        videoHeight: 720,
        readyState: 2,
        currentTime: 0,
        frames: 1,
        play: async () => {},
        pause() {
          this.paused = true
        },
        getVideoPlaybackQuality() {
          return { totalVideoFrames: this.frames, droppedVideoFrames: 0 }
        },
      }
      videos.push(video)
      return video
    },
  }
  const mediaDevices = Object.assign(new EventTarget(), { enumerateDevices: async () => [] })
  const module = { exports: {} }
  const indexedDB = {
    open() {
      const request = {
        result: {
          close() {},
          transaction() {
            const tx = {
              objectStore: () => ({ get: (key) => ({ result: key === 'studio' ? savedCamera : undefined }) }),
            }
            queueMicrotask(() => tx.oncomplete())
            return tx
          },
        },
      }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
  new Function('module', 'require', 'window', 'navigator', 'document', 'MediaStream', 'indexedDB', code)(
    module,
    (id) => {
      if (id.endsWith('/cameraEffect')) return { createCameraEffect: async () => ({ paint() {}, close() {} }) }
      return id === 'react' ? react : require(id)
    },
    new EventTarget(),
    { mediaDevices },
    document,
    Stream,
    indexedDB,
  )
  const { useDirector, producerPicture } = module.exports
  const p = {
    camera: source('studio'),
    screens: [{ id: 'mac:1', name: 'Slides', video: source('slides') }],
    active: true,
    safe: true,
    identity: 'test',
    onAir: true,
    hold: false,
    frames: true,
    showing: false,
    hideAgenda: t.mock.fn(),
  }
  const render = (next = {}) => {
    Object.assign(p, next)
    return react.render(() => useDirector(p))
  }
  const button = (name) => find(render().panel, 'button').find((b) => b.props.children === name).props
  const choose = (name) => button(name).onClick()
  async function check(index, checked = true) {
    const checkbox = find(render().panel, 'input')[index]
    assert.equal(checkbox.props.disabled, false)
    checkbox.props.onChange({ currentTarget: { checked } })
    await Promise.resolve()
    render()
    await flush()
    return render()
  }
  function direct(shot, origin = 'auto', options = { slot: 1 }) {
    render().direct({ shot, origin, ...options })
    return render()
  }
  function start() {
    const picture = producerPicture(program, () => render().pictures())
    t.after(() => {
      if (!track.stop.mock.callCount()) picture.stop()
    })
    return picture
  }
  return {
    p,
    render,
    button,
    choose,
    check,
    direct,
    start,
    videos,
    program,
    board,
    images,
    labels,
    track,
    tick: (ms) => t.mock.timers.tick(ms),
  }
}

test('private silent board fits portrait program, clears unchecked previews and stops independently', async (t) => {
  const { choose, check, start, images, labels, program, board, tick, track, videos } = fixture(t)
  choose('Auto + voice')
  const picture = start()
  assert.equal(picture.track, track)
  assert.deepEqual([board.width, board.height], [960, 540])
  assert.deepEqual(images, [{ image: program, bounds: [328.125, 0, 303.75, 540] }])
  await check(1)
  await check(0)
  tick(500)
  assert.deepEqual(labels, ['PROGRAM', 'CAMERA 1 (host)', 'SCREEN 1'])
  assert.deepEqual(
    images.map((p) => p.image),
    [program, videos[1], videos[0]],
  )
  await check(1, false)
  tick(500)
  assert.deepEqual(labels, ['PROGRAM', 'CAMERA 1 (host)'])
  await check(0, false)
  tick(500)
  assert.deepEqual(
    images.map((p) => p.image),
    [program],
  )
  picture.stop()
  images.length = 0
  tick(500)
  assert.equal(images.length, 0)
  assert.equal(track.stop.mock.callCount(), 1)
})

test('a saved camera background applies to both the private board and directed shot, never to the screen', async (t) => {
  const { choose, check, start, images, direct, videos } = fixture(t, { active: 'blur', presets: [] })
  choose('Voice only')
  await check(0)
  await check(1)
  const [approved, source, masked, screen] = videos
  start()
  assert.equal(images[1].image, masked)
  assert.equal(images[2].image, screen)
  assert.ok(!images.some((draw) => draw.image === source || draw.image === approved))
  assert.equal(direct('host', 'voice', {}).shot.video, masked)
  assert.equal(direct('screen', 'voice').shot.video, screen)
})

test('a missing saved camera asset leaves approved screen cuts usable without leaking raw camera pixels', async (t) => {
  const { choose, check, start, labels, direct } = fixture(t, { active: 'missing', presets: [] })
  choose('Voice only')
  await check(0)
  await check(1)
  start()
  assert.deepEqual(labels, ['PROGRAM', 'SCREEN 1'])
  assert.equal(direct('host', 'voice', {}).shot, undefined)
  assert.equal(direct('screen', 'voice').name, 'Screen 1')
})

test('off by default, per-screen privacy confirmation and voice without video', async (t) => {
  const { render, button, choose, check, direct } = fixture(t)
  assert.equal(render({ frames: false }).mode, 'off')
  assert.equal(button('Auto + voice').disabled, true)
  assert.equal(find(render().panel, 'input').length, 0)
  choose('Voice only')
  const labels = find(render().panel, 'label').map((label) => renderToStaticMarkup(label))
  assert.doesNotMatch(labels[0], /outside this capture/)
  assert.match(labels[1], /Slides.*I confirm Evani and my private notes are outside this capture/)
  assert.equal(direct('screen', 'voice').shot, undefined)
  await check(1)
  assert.deepEqual(render().pictures(), [])
  assert.equal(direct('screen').shot, undefined)
  assert.equal(direct('screen', 'voice').name, 'Screen 1')
  assert.equal(render({ safe: false }).mode, 'off')
  assert.equal(render({ safe: true }).mode, 'off')
  choose('Voice only')
  assert.equal(direct('screen', 'voice').shot, undefined)
})

test('automatic cuts require an actual tile, even for an active static display', async (t) => {
  const { choose, check, start, direct, videos, tick, render, labels } = fixture(t)
  choose('Auto + voice')
  await check(1)
  assert.equal(direct('screen').shot, undefined)
  start()
  videos[0].detached = true
  tick(500)
  assert.deepEqual(labels, ['PROGRAM'])
  assert.equal(direct('screen').shot, undefined)
  videos[0].detached = false
  for (let n = 0; n < 6; n++) tick(500)
  render({ showing: true })
  assert.equal(direct('screen').shot, undefined)
  render({ showing: false })
  assert.equal(direct('screen').name, 'Screen 1')
  assert.equal(direct('hold', 'voice', {}).mode, 'voice')
  assert.equal(render().name, 'Screen 1')
})

test('redrawing a stalled camera does not refresh its eligibility or hold an automatic shot', async (t) => {
  const { choose, check, start, direct, videos, tick, render } = fixture(t)
  choose('Auto + voice')
  await check(0)
  start()
  assert.equal(direct('camera').shot, undefined)
  videos[0].frames++
  tick(500)
  for (let n = 0; n < 4; n++) {
    videos[0].currentTime++
    tick(500)
  }
  assert.equal(direct('camera').shot, undefined)
  videos[0].frames++
  tick(500)
  assert.equal(direct('camera').name, 'Camera 1')
  for (let n = 0; n < 4; n++) tick(500)
  assert.equal(render().shot, undefined)
  assert.equal(render().mode, 'off')
})

test('one frame callback per preview, with pending camera observation cancelled on revoke', async (t) => {
  const { choose, check, start, direct, videos, tick } = fixture(t)
  choose('Auto + voice')
  await check(0)
  const camera = videos[0]
  let next
  camera.requestVideoFrameCallback = t.mock.fn((callback) => {
    next = callback
    return 17
  })
  camera.cancelVideoFrameCallback = t.mock.fn()
  start()
  camera.currentTime++
  camera.frames++
  tick(500)
  assert.equal(camera.requestVideoFrameCallback.mock.callCount(), 1)
  assert.equal(direct('camera').shot, undefined)
  next()
  tick(500)
  assert.equal(direct('camera').name, 'Camera 1')
  await check(0, false)
  assert.deepEqual(camera.cancelVideoFrameCallback.mock.calls[0].arguments, [17])
})

test('neither a substituted track nor a new approval in a reused slot inherits a previous preview', async (t) => {
  const { choose, check, start, direct, render, p, tick } = fixture(t)
  choose('Auto + voice')
  await check(1)
  start()
  p.screens[0].video.srcObject = source('replacement').srcObject
  assert.deepEqual(render().pictures(), [])
  assert.equal(direct('screen').shot, undefined)
  tick(500)
  await check(1)
  assert.equal(direct('screen').shot, undefined)
  tick(500)
  assert.equal(direct('screen').name, 'Screen 1')
  await check(1, false)
  assert.equal(render().mode, 'off')
  assert.equal(render().shot, undefined)
})

test('temporary voice cut returns at five seconds and a new command cancels the previous timer', async (t) => {
  const { choose, check, direct, render, tick } = fixture(t)
  choose('Voice only')
  await check(0)
  await check(1)
  const zoom = () => direct('host', 'voice', { temporary: true })
  assert.equal(zoom().name, 'Camera 1')
  tick(4999)
  assert.equal(render().name, 'Camera 1')
  tick(1)
  assert.equal(render().shot, undefined)
  zoom()
  tick(1000)
  assert.equal(direct('screen', 'voice').name, 'Screen 1')
  tick(4500)
  assert.equal(render().name, 'Screen 1')
  render().manual()
  assert.equal(render().shot, undefined)
})

for (const next of [{ onAir: false }, { hold: true }, { identity: 'new' }, { frames: false }]) {
  test('Director stops and clears approvals on ' + JSON.stringify(next), async (t) => {
    const { render, choose, check, direct, videos } = fixture(t)
    choose('Auto + voice')
    await check(0)
    assert.equal(direct('host', 'voice', {}).name, 'Camera 1')
    assert.equal(render(next).mode, 'off')
    assert.equal(videos[0].srcObject, null)
  })
}
