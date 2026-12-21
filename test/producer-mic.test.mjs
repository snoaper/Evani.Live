import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({ entryPoints: ['preview/audio.ts'], bundle: true, write: false, format: 'esm' })
const { createMix } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

// Model Web Audio connections with test nodes, never opening a device.
function studio(t) {
  const nodes = []
  function node() {
    const n = {
      outputs: new Set(),
      connect(target) {
        this.outputs.add(target)
        return target
      },
      disconnect(target) {
        if (target) this.outputs.delete(target)
        else this.outputs.clear()
      },
      gain: {
        setTargetAtTime(value) {
          this.value = value
        },
        cancelScheduledValues() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
      },
      delayTime: {},
      frequency: {},
      Q: {},
      threshold: {},
      knee: {},
      attack: {},
      release: {},
      ratio: { setTargetAtTime() {} },
    }
    nodes.push(n)
    return n
  }
  const ctx = {
    sampleRate: 48000,
    destination: node(),
    createMediaStreamDestination() {
      const track = { enabled: true, stop: t.mock.fn() }
      return Object.assign(node(), { stream: { getAudioTracks: () => [track] } })
    },
    createMediaStreamSource: node,
    createMediaElementSource: node,
    createGain: node,
    createAnalyser: node,
    createWaveShaper: node,
    createDynamicsCompressor: node,
    createDelay: node,
    createChannelSplitter: node,
    createBiquadFilter: node,
  }
  const original = globalThis.AudioContext
  globalThis.AudioContext = class {
    constructor() {
      return ctx
    }
  }
  t.after(() => {
    if (original) globalThis.AudioContext = original
    else delete globalThis.AudioContext
  })
  const mix = createMix()
  const setVolume = (gain) => mix.settings({ bass: 0, mid: 0, treble: 0, steady: false }, gain, 0.3)
  setVolume(0.7)
  const mic = nodes.find((n) => n.gain.value === 0.7)
  return { mix, mic, setVolume }
}

test('the private branch taps only the post-gain mic and leaves the encoder and desktop unchanged', (t) => {
  const { mix, mic } = studio(t)
  mix.attach({}, 'mic')
  mix.attach({}, 'desktop')
  const original = new Set(mic.outputs)
  const desktop = new Set(mix.desktop.outputs)
  const branch = mix.producerMic()
  const tap = [...mic.outputs].find((n) => !original.has(n))
  assert.equal(tap.channelCount, 1)
  assert.equal(tap.stream.getAudioTracks()[0], branch.track)
  assert.notEqual(branch.track, mix.out.stream.getAudioTracks()[0])
  assert.equal(branch.track.enabled, true)
  assert.deepEqual(mix.desktop.outputs, desktop)
  branch.stop()
  branch.stop()
  assert.equal(branch.track.stop.mock.callCount(), 1)
  assert.equal(mix.out.stream.getAudioTracks()[0].stop.mock.callCount(), 0)
  assert.deepEqual(mic.outputs, original)
  assert.deepEqual(mix.desktop.outputs, desktop)
})

test('producer never hears desktop-only output, muted mic, intro or a released device', (t) => {
  const { mix, setVolume } = studio(t)
  mix.attach({}, 'desktop')
  const branch = mix.producerMic()
  assert.equal(branch.track.enabled, false)
  const release = mix.attach({}, 'mic')
  assert.equal(branch.track.enabled, true)
  setVolume(0)
  assert.equal(branch.track.enabled, false)
  const endIntro = mix.intro({})
  setVolume(1)
  assert.equal(branch.track.enabled, false)
  endIntro()
  assert.equal(branch.track.enabled, true)
  release()
  assert.equal(branch.track.enabled, false)
  branch.stop()
})
