import { PLANNER_SECONDS, PLANNER_RESERVE, PLANNER_SUMMARY } from './plannerDrafts'

// Keep the host's ten-second reserve for shutdown inside the $1 session cap.
const planningMs = (PLANNER_SECONDS - PLANNER_RESERVE) * 1000
type Speaker = 'you' | 'producer'
type Status = 'connecting' | 'connected' | 'closed' | 'error'
export interface PlannerCallbacks {
  exchange(sdp: string): Promise<string>
  // Replace the pending line for this speaker on each update. A final
  // update commits the entire line, including on an explicit stop.
  transcript(speaker: Speaker, text: string, final: boolean): void
  // Sent only for a complete host line, never for a flush on disconnect.
  hostLine?(text: string, beganAt: number): void
  status(state: Status, message?: string): void
}
export interface PlannerPeer {
  artwork(state: 'ready' | 'local' | 'done' | 'failed'): void
  lineup(content: string): void
  summarize(): void
  close(): void
}

// Bound encoded context below the same 500-token ceiling as the live peer,
// regardless of script language or JSON escaping.
export const LINEUP_UPDATE_BYTES = 480

// A separate, user-initiated off-air conversation. Neither this input nor
// the assistant's audible replies are connected to the studio audio graph.
export function startPlannerPeer(callbacks: PlannerCallbacks): PlannerPeer {
  let pc: RTCPeerConnection | undefined
  let channel: RTCDataChannel | undefined
  let mic: MediaStream | undefined
  let output: HTMLAudioElement | undefined
  let incoming: MediaStreamTrack | undefined
  let started = false,
    stopped = false,
    offered = false
  let expires = Infinity,
    request = 0,
    lastSummary = -Infinity
  type Line = {
    text: string
    beganAt?: number
    end: number
    timer?: ReturnType<typeof setTimeout>
  }
  const lines: Record<Speaker, Line> = {
    you: { text: '', end: 0 },
    producer: { text: '', end: 0 },
  }
  let startedAt = 0
  let drain: ReturnType<typeof setTimeout> | undefined
  let limit: ReturnType<typeof setTimeout> | undefined
  const startup = setTimeout(
    () => finish('error', 'Voice planning timed out. Check microphone access and try again.'),
    30000,
  )

  function commit(speaker: Speaker) {
    const line = lines[speaker]
    clearTimeout(line.timer)
    const text = line.text.trim()
    line.text = ''
    if (text) callbacks.transcript(speaker, text, true)
    if (
      text &&
      speaker === 'you' &&
      !stopped &&
      Date.now() < expires &&
      channel?.readyState === 'open' &&
      line.beganAt !== undefined
    ) {
      callbacks.hostLine?.(text, line.beganAt)
    }
  }
  // The two speakers can overlap. GPT-Live sends text fragments, not turns.
  // Keep the text in the editor. Only the host's explicit Build lineup
  // action can pass a conversation to Codex. Never persist the recording.
  function delta(speaker: Speaker, text: unknown, from: number, to: number) {
    const line = lines[speaker]
    if (
      !started ||
      typeof text !== 'string' ||
      text.length > 4096 ||
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to < from ||
      to < line.end
    )
      return
    if (from - line.end > 1050 || line.text.length > 1500) commit(speaker)
    if (!line.text) line.beganAt = Math.min(startedAt + from, Date.now())
    line.text += text
    line.end = to
    clearTimeout(line.timer)
    line.timer = setTimeout(() => commit(speaker), 1250)
    if (line.text.trim()) callbacks.transcript(speaker, line.text.trim(), false)
  }

  function disconnect() {
    clearTimeout(drain)
    drain = undefined
    channel?.close()
    pc?.close()
  }
  function finish(state?: 'closed' | 'error', message?: string, finalized = false) {
    if (stopped) return
    stopped = true
    clearTimeout(startup)
    clearTimeout(limit)
    window.removeEventListener('pagehide', leave)
    if (output) {
      output.pause()
      output.srcObject = null
    }
    incoming?.stop()
    mic?.getTracks().forEach((track) => track.stop())
    if (started && !finalized && channel?.readyState === 'open') {
      // No media remains live while waiting for session.closed.
      drain = setTimeout(disconnect, 1000)
      try {
        channel.send(JSON.stringify({ type: 'session.close' }))
      } catch {
        disconnect()
      }
    } else disconnect()
    commit('you')
    commit('producer')
    if (state) callbacks.status(state, message)
  }
  function leave() {
    finish('closed')
  }
  function lost() {
    finish('error', 'Voice planning disconnected. Your conversation so far is available.')
  }
  function timeRemaining() {
    if (Date.now() >= expires) finish('closed', 'Planning time limit reached.')
    return !stopped
  }
  function onMessage({ data }: MessageEvent) {
    if (typeof data !== 'string' || data.length > 1_000_000) return
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (stopped) {
      if (drain && event?.type === 'session.closed') disconnect()
      return
    }
    if (!timeRemaining()) return
    switch (event?.type) {
      case 'session.started':
        if (started) return
        started = true
        startedAt = Date.now()
        clearTimeout(startup)
        callbacks.status('connected')
        break
      case 'session.input_transcript.delta':
        delta('you', event.delta, event.start_ms, event.end_ms)
        break
      case 'session.output_transcript.delta':
        delta('producer', event.delta, event.start_ms, event.end_ms)
        break
      case 'session.closed':
        if (event.reason === 'content') finish('error', 'The planning conversation was ended by the service.', true)
        else finish('closed', 'Voice planning ended.', true)
        break
      case 'error':
        finish('error', 'Voice planning is unavailable. Check your connection and GPT-Live access.')
    }
  }

  async function connect() {
    if (!navigator.mediaDevices?.getUserMedia)
      return finish('error', 'Microphone access is unavailable in this window.')
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
    } catch {
      return finish('error', 'Allow microphone access for voice planning and try again.')
    }
    if (stopped) return mic.getTracks().forEach((track) => track.stop())
    const [track] = mic.getAudioTracks()
    if (!track || track.readyState === 'ended') return finish('error', 'No working microphone was found.')
    track.addEventListener('ended', lost)
    const peer = (pc = new RTCPeerConnection())
    peer.addTrack(track, mic)
    peer.ontrack = ({ track }) => {
      if (stopped || track.kind !== 'audio' || incoming) return track.stop()
      incoming = track
      incoming.addEventListener('ended', lost)
      output = new Audio()
      output.srcObject = new MediaStream([track])
      void output.play().catch(() => finish('error', 'Allow audio playback for the producer, then try again.'))
    }
    peer.onconnectionstatechange = () => {
      if (['disconnected', 'failed', 'closed'].includes(peer.connectionState)) lost()
    }
    channel = peer.createDataChannel('oai-events')
    channel.onmessage = onMessage
    channel.onclose = channel.onerror = lost
    const offer = await peer.createOffer()
    if (stopped) return
    await peer.setLocalDescription(offer)
    if (stopped) return

    async function exchange() {
      if (offered || stopped || peer.iceGatheringState !== 'complete') return
      offered = true
      const sdp = peer.localDescription?.sdp
      if (!sdp) return lost()
      expires = Date.now() + planningMs
      limit = setTimeout(() => finish('closed', 'Planning time limit reached.'), planningMs)
      try {
        const answer = await callbacks.exchange(sdp)
        if (!stopped) await peer.setRemoteDescription({ type: 'answer', sdp: answer })
      } catch {
        finish('error', 'Could not connect to GPT-Live. Check the API key and model access.')
      }
    }
    peer.onicegatheringstatechange = exchange
    await exchange()
  }
  window.addEventListener('pagehide', leave)
  callbacks.status('connecting')
  void connect().catch(lost)
  return {
    close() {
      finish()
    },
    lineup(content) {
      if (!started || !timeRemaining() || channel?.readyState !== 'open') return
      if (!content || new TextEncoder().encode(content).length > LINEUP_UPDATE_BYTES) return
      try {
        channel.send(
          JSON.stringify({
            type: 'session.thinking.append',
            event_id: 'lineup_' + ++request,
            delegation_id: null,
            content,
          }),
        )
      } catch {
        lost()
      }
    },
    artwork(state) {
      if (!started || !timeRemaining() || channel?.readyState !== 'open') return
      const content = {
        ready:
          'Three thumbnail options for a scheduled YouTube stream are on screen. Briefly ask Chris to say publish followed by the number he wants. Never give an example number.',
        local: 'Three draft thumbnails are on screen. Ask which number Chris wants to keep locally.',
        done: 'Evani has applied the choice. Briefly direct Chris to the result on screen.',
        failed: 'Evani could not complete the thumbnail request. Point Chris to the message on screen.',
      }[state]
      try {
        channel.send(
          JSON.stringify({
            type: 'session.instructions.append',
            event_id: 'art_' + ++request,
            delegation_id: null,
            content,
          }),
        )
      } catch {
        lost()
      }
    },
    summarize() {
      if (!started || !timeRemaining() || Date.now() - lastSummary < 3000 || channel?.readyState !== 'open') return
      lastSummary = Date.now()
      try {
        channel.send(
          JSON.stringify({
            type: 'session.instructions.append',
            event_id: 'plan_' + ++request,
            delegation_id: null,
            content: PLANNER_SUMMARY,
          }),
        )
      } catch {
        lost()
      }
    },
  }
}
