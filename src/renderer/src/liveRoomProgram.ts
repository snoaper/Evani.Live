import { ROOM_AUDIO_RATE, ROOM_SIZE, type RoomState } from '../../shared/liveRoom'
import { api } from './util'
import { roomTrackAllowed, type RoomMediaSlot } from './liveRoomPeers'

type PickTrack = (id: string, slot: RoomMediaSlot) => MediaStreamTrack | undefined
const asset = 'live-music-tap.js'

export function createRoomProgram(pick: PickTrack) {
  let state: RoomState | null = null
  let audio: AudioContext | null = null
  let inputMix: GainNode | null = null
  let tap: AudioWorkletNode | null = null
  let monitor: GainNode | null = null
  let enabling: Promise<void> | null = null
  let videoPending = false
  let sending = false
  let hear = false
  const videos = new Map<string, { el: HTMLVideoElement; track: MediaStreamTrack }>()
  const microphones = new Map<string, { input: MediaStreamAudioSourceNode; gain: GainNode; track: MediaStreamTrack }>()

  function trackOf(id: string, slot: RoomMediaSlot) {
    const member = state?.room?.members.find((m) => m.id === id)
    if (!roomTrackAllowed(member, slot)) return undefined
    const t = pick(id, slot)
    return t?.readyState === 'live' && !t.muted ? t : undefined
  }

  function reconcileAudio() {
    if (!audio || !inputMix || !monitor) return
    const selected = new Map<string, MediaStreamTrack>()
    for (const m of state?.room?.members ?? []) {
      const t = trackOf(m.id, 'microphone')
      if (t) selected.set(m.id, t)
    }
    for (const [id, audio] of microphones) {
      if (selected.get(id) === audio.track) continue
      audio.input.disconnect()
      audio.gain.disconnect()
      microphones.delete(id)
    }
    for (const [id, track] of selected) {
      if (microphones.has(id)) continue
      const input = audio.createMediaStreamSource(new MediaStream([track]))
      const gain = audio.createGain()
      // Preserve conversational levels while leaving room for simultaneous speech.
      gain.gain.value = 0.85
      input.connect(gain)
      gain.connect(inputMix)
      if (id !== state?.profile.id) gain.connect(monitor)
      microphones.set(id, { input, gain, track })
    }
    monitor.gain.value = hear ? 1 : 0
  }

  async function enableAudio() {
    if (enabling) return enabling
    if (audio && tap) return audio.resume()
    const ctx = new AudioContext({ sampleRate: ROOM_AUDIO_RATE })
    audio = ctx
    enabling = (async () => {
      await ctx.resume()
      await ctx.audioWorklet.addModule(asset)
      if (ctx !== audio) return
      const mix = ctx.createGain()
      const guard = ctx.createDynamicsCompressor()
      guard.threshold.value = -12
      guard.ratio.value = 12
      const worklet = new AudioWorkletNode(ctx, 'evani-music-tap', { channelCount: 2 })
      const silence = ctx.createGain()
      silence.gain.value = 0
      const output = ctx.createGain()
      mix.connect(guard)
      guard.connect(worklet)
      worklet.connect(silence)
      silence.connect(ctx.destination)
      output.connect(ctx.destination)
      inputMix = mix
      tap = worklet
      monitor = output
      worklet.port.onmessage = ({ data }) => {
        if (sending && data?.pcm instanceof Float32Array) api.roomProgram('audio', data.pcm.buffer as ArrayBuffer)
      }
      reconcileAudio()
    })()
      .catch(async (err) => {
        if (audio === ctx) audio = null
        await ctx.close().catch(() => undefined)
        throw err
      })
      .finally(() => {
        enabling = null
      })
    return enabling
  }

  function videoOf(id: string, slot: 'camera' | 'screen', used: Set<string>) {
    const key = id + ':' + slot
    const track = trackOf(id, slot)
    if (!track) return null
    used.add(key)
    let cached = videos.get(key)
    if (cached?.track !== track) {
      if (cached) cached.el.srcObject = null
      const el = document.createElement('video')
      el.muted = true
      el.playsInline = true
      el.srcObject = new MediaStream([track])
      void el.play().catch(() => undefined)
      videos.set(key, (cached = { el, track }))
    }
    return cached.el.videoWidth && cached.el.readyState >= 2 ? cached.el : null
  }

  function draw(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) return
    const ctx = context
    const { width, height } = canvas
    const used = new Set<string>()
    const row = Math.round(height * 0.24)
    const gap = Math.max(3, Math.round(height * 0.008))
    const top = height - row - gap
    const room = state?.room
    ctx.fillStyle = '#10141b'
    ctx.fillRect(0, 0, width, height)

    function cell(
      x: number,
      y: number,
      w: number,
      h: number,
      video: HTMLVideoElement | null,
      fit: 'contain' | 'cover',
      words: string,
    ) {
      ctx.fillStyle = '#1f2835'
      ctx.fillRect(x, y, w, h)
      if (video) {
        const f =
          fit === 'contain'
            ? Math.min(w / video.videoWidth, h / video.videoHeight)
            : Math.max(w / video.videoWidth, h / video.videoHeight)
        const vw = video.videoWidth * f
        const vh = video.videoHeight * f
        ctx.save()
        ctx.beginPath()
        ctx.rect(x, y, w, h)
        ctx.clip()
        ctx.drawImage(video, x + (w - vw) / 2, y + (h - vh) / 2, vw, vh)
        ctx.restore()
      } else {
        ctx.fillStyle = '#b2c2d5'
        ctx.font = `500 ${Math.round(height * 0.027)}px system-ui`
        ctx.textAlign = 'center'
        ctx.fillText(words, x + w / 2, y + h / 2, w - 24)
      }
    }

    cell(
      gap,
      gap,
      width - gap * 2,
      top - gap,
      room?.screen ? videoOf(room.screen, 'screen', used) : null,
      'contain',
      room ? 'Waiting for a screen' : 'Group studio',
    )
    const tile = Math.floor((width - gap * (ROOM_SIZE + 1)) / ROOM_SIZE)
    const font = Math.round(height * 0.023)
    for (let i = 0; i < ROOM_SIZE; i++) {
      const member = room?.members[i]
      if (!member) continue
      const x = gap + i * (tile + gap)
      cell(x, top + gap, tile, row - gap, videoOf(member.id, 'camera', used), 'cover', 'Camera off')
      ctx.fillStyle = 'rgba(9,12,17,.8)'
      ctx.fillRect(x, height - font * 1.7, tile, font * 1.7)
      ctx.fillStyle = '#fff'
      ctx.font = `600 ${font}px system-ui`
      ctx.textAlign = 'left'
      ctx.fillText(member.name + (member.muted ? ' · Muted' : ''), x + gap * 2, height - font * 0.48, tile - gap * 4)
    }
    for (const [id, old] of videos) {
      if (used.has(id)) continue
      old.el.srcObject = null
      videos.delete(id)
    }
  }

  return {
    sync: (value: RoomState | null) => {
      state = value
      reconcileAudio()
    },
    refresh: reconcileAudio,
    enableAudio,
    monitor(on: boolean) {
      hear = on
      reconcileAudio()
    },
    draw,
    publish(on: boolean) {
      sending = on
    },
    frame(canvas: HTMLCanvasElement) {
      draw(canvas)
      if (!sending || videoPending) return
      videoPending = true
      canvas.toBlob(
        (blob) => {
          void (blob ? blob.arrayBuffer() : Promise.resolve(null))
            .then((data) => {
              if (sending && data) api.roomProgram('video', data)
            })
            .finally(() => {
              videoPending = false
            })
        },
        'image/jpeg',
        0.82,
      )
    },
    closeAudio() {
      sending = false
      for (const [id, item] of microphones) {
        item.input.disconnect()
        item.gain.disconnect()
        microphones.delete(id)
      }
      if (audio) void audio.close().catch(() => undefined)
      audio = null
      inputMix = null
      monitor = null
      tap = null
    },
  }
}
