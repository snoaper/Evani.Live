import type { VoiceSettings } from '../src/shared/liveMixer'

// Link already supplies a 48 kHz mono signal. Avoid a second gain controller
// and speech filtering before the studio's EQ and compressor. A physical mic
// keeps browser echo cancellation and its existing device settings.
export const isLinkMicrophone = (name: string) => /\bEvani\.Link Microphone\b/i.test(name)
export function microphoneInput(id: string, label: string): MediaTrackConstraints | true {
  const selected = id ? { deviceId: { exact: id } } : undefined
  if (!isLinkMicrophone(label)) return selected || true
  return {
    ...selected,
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48000 },
    echoCancellation: false,
    autoGainControl: false,
    noiseSuppression: false,
  }
}

// Audio track statistics are optional. A browser without counters must never
// look like a verified zero. Reading these counts does not attach a listener.
type CountedTrack = MediaStreamTrack & { stats?: { totalFrames?: number; deliveredFrames?: number } }
export function missingSamples(track: CountedTrack | undefined) {
  try {
    const stats = track?.stats
    const total = stats?.totalFrames
    const delivered = stats?.deliveredFrames
    if (
      typeof total === 'number' &&
      typeof delivered === 'number' &&
      Number.isSafeInteger(total) &&
      Number.isSafeInteger(delivered) &&
      total > 0 &&
      delivered >= 0 &&
      total >= delivered
    )
      return total - delivered
  } catch {
    // Closed tracks and older browsers might not expose statistics.
  }
  return null
}

export function createMix() {
  // Give the browser room to service capture while it draws and encodes video.
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'balanced' }),
    out = ctx.createMediaStreamDestination()
  out.channelCount = 2
  // The two inputs can sum above full scale even if neither meter clips.
  // Leave normal samples unchanged, then ease peaks below the encoder limit.
  // Scale first because a WaveShaper clamps its input to [-1, 1].
  const sum = ctx.createGain()
  const guard = ctx.createWaveShaper()
  sum.gain.value = 1 / 8
  guard.curve = Float32Array.from({ length: 32769 }, (_, i) => {
    const x = (i - 16384) / 2048
    const excess = Math.abs(x) - 0.82
    return excess <= 0 ? x : Math.sign(x) * (0.82 + 0.14 * Math.tanh(excess / 0.14))
  })
  sum.connect(guard).connect(out)
  // Keep the input meters and their settings running during an intro. Only
  // the program bus is silenced, including desktop sound from Evani Link.
  const program = ctx.createGain()
  program.connect(sum)
  const input = ctx.createGain(),
    mic = ctx.createGain(),
    desktop = ctx.createGain(),
    dip = ctx.createGain(),
    makeup = ctx.createGain()
  const speech = ctx.createAnalyser(),
    channels = ctx.createChannelSplitter(2),
    left = ctx.createAnalyser(),
    right = ctx.createAnalyser(),
    compressor = ctx.createDynamicsCompressor()
  const bands = [120, 1200, 6500].map((f) => {
    const node = ctx.createBiquadFilter()
    node.type = 'peaking'
    node.frequency.value = f
    node.Q.value = 0.8
    return node
  })
  compressor.threshold.value = -24
  compressor.knee.value = 6
  compressor.attack.value = 0.008
  compressor.release.value = 0.25
  // Compensate for the Web Audio compressor's 6 ms look-ahead on the dry
  // branch. Crossfade at the same sample time without reopening the device.
  const delay = ctx.createDelay(0.01)
  delay.delayTime.value = 0.006
  const dry = ctx.createGain()
  dry.gain.value = 0
  const wet = ctx.createGain()
  input.connect(delay).connect(dry).connect(mic)
  input
    .connect(bands[0])
    .connect(bands[1])
    .connect(bands[2])
    .connect(compressor)
    .connect(makeup)
    .connect(wet)
    .connect(mic)
    .connect(speech)
    .connect(program)
  // Send desktop sound to the program once. Meter each side after gain and
  // ducking so a stereo signal cannot cancel in a mono analyser downmix.
  desktop.connect(dip).connect(program)
  dip.connect(channels)
  channels.connect(left, 0)
  channels.connect(right, 1)
  const samples = new Float32Array(speech.fftSize)
  function level(meter: AnalyserNode) {
    meter.getFloatTimeDomainData(samples)
    let sum = 0
    for (const n of samples) sum += n * n
    return Math.min(1, Math.max(0, 1 + Math.log10(Math.sqrt(sum / samples.length) + 1e-9) / 3))
  }
  // The producer gets only the existing post-gain microphone. The encoder,
  // desktop sound and intro stay on their original routes.
  const producerTracks = new Set<MediaStreamTrack>()
  let microphone: MediaStreamAudioSourceNode | undefined
  let micAudible = true
  let inIntro = false
  function routeProducer() {
    for (const track of producerTracks) track.enabled = !!microphone && micAudible && !inIntro
  }
  function producerMic() {
    const destination = ctx.createMediaStreamDestination()
    const [track] = destination.stream.getAudioTracks()
    try {
      destination.channelCount = 1
      mic.connect(destination)
    } catch (error) {
      track.stop()
      throw error
    }
    producerTracks.add(track)
    routeProducer()
    return {
      track,
      stop() {
        if (!producerTracks.delete(track)) return
        track.stop()
        try {
          mic.disconnect(destination)
        } catch {
          // Studio teardown may already have disconnected this destination.
        }
      },
    }
  }
  let bypassed: boolean | undefined
  function settings(voice: VoiceSettings, volume: number, desk: number, bypass = false) {
    micAudible = volume > 0
    routeProducer()
    const now = ctx.currentTime
    const direct = bypass || (!voice.steady && !voice.bass && !voice.mid && !voice.treble)
    if (bypassed === undefined) {
      dry.gain.value = direct ? 1 : 0
      wet.gain.value = direct ? 0 : 1
    } else if (bypassed !== direct) {
      dry.gain.setTargetAtTime(direct ? 1 : 0, now, 0.005)
      wet.gain.setTargetAtTime(direct ? 0 : 1, now, 0.005)
    }
    bypassed = direct
    ;[voice.bass, voice.mid, voice.treble].forEach((value, i) => bands[i].gain.setTargetAtTime(value, now, 0.01))
    compressor.ratio.setTargetAtTime(voice.steady ? 4 : 1, now, 0.01)
    makeup.gain.setTargetAtTime(voice.steady ? 2 : 1, now, 0.01)
    mic.gain.setTargetAtTime(volume, now, 0.01)
    desktop.gain.setTargetAtTime(desk, now, 0.01)
  }
  let attenuated = false
  function tick(duck: boolean) {
    const voice = level(speech),
      active = duck && voice > 0.5
    if (active !== attenuated) {
      dip.gain.setTargetAtTime(active ? 0.251 : 1, ctx.currentTime, active ? 0.02 : 0.2)
      attenuated = active
    }
    return { voice, desktop: Math.max(level(left), level(right)) }
  }
  function attach(stream: MediaStream, channel: 'mic' | 'desktop') {
    const source = ctx.createMediaStreamSource(stream)
    source.connect(channel === 'mic' ? input : desktop)
    if (channel === 'mic') {
      microphone = source
      routeProducer()
    }
    return () => {
      if (microphone === source) {
        microphone = undefined
        routeProducer()
      }
      source.disconnect()
    }
  }
  function intro(video: HTMLVideoElement) {
    // Audio takes the same protected, stereo route as the normal program.
    // Nothing connects to ctx.destination, avoiding a second speaker feed.
    const source = ctx.createMediaElementSource(video)
    source.connect(sum)
    program.gain.cancelScheduledValues(ctx.currentTime)
    program.gain.setValueAtTime(0, ctx.currentTime)
    inIntro = true
    routeProducer()
    let active = true
    return () => {
      if (!active) return
      active = false
      source.disconnect()
      const now = ctx.currentTime
      program.gain.cancelScheduledValues(now)
      program.gain.setValueAtTime(0, now)
      program.gain.linearRampToValueAtTime(1, now + 0.008)
      inIntro = false
      routeProducer()
    }
  }
  return { ctx, out, settings, tick, attach, desktop, intro, producerMic }
}
