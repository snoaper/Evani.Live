import { studioHeaders } from './windowId'
import { useLayoutEffect, useState } from 'react'
import { Pictures } from './linkFrames'
import type { createMix } from './audio'

type Mixer = ReturnType<typeof createMix>
type View = { id: string; view: string }
type Status =
  | 'connecting'
  | 'ready'
  | 'quiet'
  | 'off'
  | 'lost'
  | 'unsupported'
  | 'localUpdate'
  | 'unavailable'
  | 'stopped'
  | 'muted'
export const soundLabels: Record<Status, { short: string; detail: string }> = {
  connecting: { short: 'Checking PC sound', detail: 'Waiting for PC sound from Evani Link' },
  ready: { short: 'PC sound', detail: 'Evani Link · PC sound · Stereo' },
  quiet: { short: 'PC quiet', detail: 'PC sound connected. Play audio on the PC to check the meter.' },
  off: { short: 'Off on PC', detail: 'Enable Computer sound on the sharing PC' },
  lost: { short: 'Reconnecting audio', detail: 'Reconnecting PC sound' },
  unsupported: { short: 'PC update needed', detail: 'Update Evani Link on the sharing PC, then retry sound here.' },
  localUpdate: { short: 'Mac update needed', detail: 'Update Evani Link on this Mac, then retry sound here.' },
  unavailable: { short: 'Check PC audio', detail: 'Check the sharing PC’s output device and sound permissions' },
  stopped: { short: 'Sharing stopped', detail: 'Computer sound sharing stopped' },
  muted: { short: 'PC sound muted', detail: 'PC sound is muted in Live' },
}

const samples = 960,
  rate = 48000,
  header = 26
// The Link API sends 20 ms of interleaved stereo PCM in kind-3 records.
// Never interpret the separate mono microphone format as desktop audio.
export class ScreenSound {
  private started = false
  private quiet = false
  private last = 0n
  constructor(
    private id: string,
    private status: (value: Status) => void,
    private play: (pcm: DataView, gap: boolean) => void,
    private clear: () => void,
  ) {}
  read = (record: Uint8Array<ArrayBuffer>) => {
    if (record[0] === 1) {
      const event = JSON.parse(new TextDecoder().decode(record.subarray(1)))
      // Link sends heartbeats when the Windows output sleeps during silence.
      // It also sends them when permission is off, so require a valid format.
      if (event.type === 'idle') {
        if (this.started && !this.quiet) {
          this.quiet = true
          this.status('quiet')
        }
        return
      }
      this.clear()
      this.started = false
      this.quiet = false
      if (event.type === 'started') {
        if (
          event.source?.id !== this.id ||
          event.codec !== 'pcm_s16le' ||
          event.channels !== 2 ||
          event.sample_rate !== rate ||
          event.frame_samples !== samples
        )
          throw Error('Unsupported computer sound format')
        this.started = true
        this.last = 0n
        // A format announcement can be followed by a pause or immediate
        // disconnection. Only show a working input after the first packet.
        this.status('connecting')
      } else if (event.type === 'paused') this.status('off')
      else if (event.type === 'ended') {
        this.status(
          event.reason === 'unsupported'
            ? 'unsupported'
            : event.reason === 'unavailable'
              ? 'unavailable'
              : event.reason === 'sharing_stopped'
                ? 'stopped'
                : 'lost',
        )
      }
      return
    }
    if (!this.started || record[0] !== 3) return
    if (record.length !== header + samples * 4) throw Error('Invalid computer sound packet')
    const seq = new DataView(record.buffer, record.byteOffset + 2, 8).getBigUint64(0)
    if (seq <= this.last) return
    const gap = !!(record[1] & 1) || seq !== this.last + 1n
    if (!this.last || this.quiet) this.status('ready')
    this.quiet = false
    this.last = seq
    this.play(new DataView(record.buffer, record.byteOffset + header, samples * 4), gap)
  }
}

// Schedule short buffers on the Web Audio clock. Keep about two packets of
// jitter tolerance. Never play stale audio after a gap, source change or mute.
export function screenPlayout({ ctx, desktop }: Pick<Mixer, 'ctx' | 'desktop'>) {
  let next = 0
  let averageAhead = 0.04
  const queue = new Set<AudioBufferSourceNode>()
  const clear = () => {
    for (const node of queue) {
      node.onended = null
      node.disconnect()
      node.stop()
    }
    queue.clear()
    next = 0
    averageAhead = 0.04
  }
  const play = (pcm: DataView, gap: boolean) => {
    if (ctx.state !== 'running') return
    const now = ctx.currentTime
    if (gap || next - now > 0.12 || queue.size >= 8) clear()
    if (next < now + 0.003) {
      next = now + 0.04
      averageAhead = 0.04
    }
    // Two physical audio clocks can drift. Correct slowly (at most 0.25%)
    // instead of dropping a block or adding a pause every few minutes.
    averageAhead += 0.025 * (next - now - averageAhead)
    const speed = 1 + Math.max(-0.0025, Math.min(0.0025, (averageAhead - 0.04) * 0.15))
    const buffer = ctx.createBuffer(2, samples, rate)
    const left = buffer.getChannelData(0),
      right = buffer.getChannelData(1)
    for (let i = 0; i < samples; i++) {
      left[i] = pcm.getInt16(i * 4, true) / 32768
      right[i] = pcm.getInt16(i * 4 + 2, true) / 32768
    }
    const node = ctx.createBufferSource()
    node.buffer = buffer
    node.playbackRate.value = speed
    node.connect(desktop)
    node.onended = () => {
      queue.delete(node)
      node.disconnect()
    }
    queue.add(node)
    node.start(next)
    next += buffer.duration / speed
  }
  return { play, clear }
}

export function useLinkSound(watch: View | undefined, mixer: Mixer | null, enabled: boolean) {
  const [last, setLast] = useState<{ watch: View; status: Status }>()
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    if (!watch || !mixer || !enabled) {
      setLast(undefined)
      return
    }
    const player = screenPlayout(mixer)
    const owner = watch
    const controller = new AbortController()
    const { signal } = controller
    let retry = 0,
      timer = 0,
      state: Status = 'connecting'
    const report = (status: Status) => {
      if (signal.aborted) return
      state = status
      setLast({ watch: owner, status })
      if (status === 'ready' || status === 'quiet' || status === 'off') retry = 0
    }
    report('connecting')
    const receive = async () => {
      if (signal.aborted) return
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      const records = new Pictures(8192)
      const decoder = new ScreenSound(owner.id, report, player.play, player.clear)
      try {
        const response = await fetch('/sound/' + owner.id, {
          method: 'POST',
          signal,
          headers: { ...studioHeaders, 'X-Evani-View': owner.view },
        })
        // A missing HTTP route means the local bridge or Mac agent is old.
        // The sender reports unsupported inside a successful sound response.
        if ([404, 501].includes(response.status)) return report('localUpdate')
        if (!response.ok || !response.body) return
        if (response.headers.get('content-type') !== 'application/x-evani-audio') return report('localUpdate')
        reader = response.body.getReader()
        while (!signal.aborted) {
          const { value, done } = await reader.read()
          if (done || signal.aborted) return
          records.push(value, decoder.read)
        }
      } catch {
        // Audio has its own recovery path. Never replace a healthy picture.
      } finally {
        player.clear()
        void reader?.cancel().catch(() => {})
        if (!signal.aborted && !['unsupported', 'localUpdate', 'stopped'].includes(state)) {
          if (!['off', 'unavailable'].includes(state)) report('lost')
          timer = window.setTimeout(receive, Math.min(8000, 500 * 2 ** Math.min(4, retry++)))
        }
      }
    }
    void receive()
    return () => {
      controller.abort()
      clearTimeout(timer)
      player.clear()
    }
  }, [watch, enabled, mixer, attempt])
  const status: Status = !enabled ? 'muted' : last?.watch === watch && last ? last.status : 'connecting'
  const retrySound =
    watch && ['unsupported', 'localUpdate', 'stopped', 'unavailable'].includes(status)
      ? () => setAttempt((n) => n + 1)
      : undefined
  return { status, connected: status === 'ready' || status === 'quiet', retrySound, ...soundLabels[status] }
}
