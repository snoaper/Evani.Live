import type { DirectorCommand } from './director'
import {
  agendaDirection,
  autoDirection,
  voiceDirection,
  safeShowText,
  autoDirectionInstructions,
  stopDirectionInstructions,
} from './directorSpeech'
import type { PeerCallbacks, PeerContext, ProducerCue, ProducerPeer } from './liveProducer'

// GPT-Live sends ordered transcript fragments that
// retain leading/trailing spaces, with neither a turn ID nor a final event.
// Reject partial utterances, unlabelled conversation, URLs and oversized cues.
function cueFrom(raw: string): ProducerCue | undefined {
  const match = /^(check|chat|try this)(?:\s*[:.,;!–—-]+\s*|\s+)(.+)$/i.exec(raw.trim().replace(/\s+/gu, ' '))
  if (!match) return
  const label = match[1].toLowerCase()
  const text = match[2].trim()
  if (!/[.!?][”"’']?$/.test(text) || !/\p{L}/u.test(text) || text.length > 180 || text.split(' ').length > 30) return
  if (
    /[<>\u202a-\u202e\u2066-\u2069]|https?:|www\.|\bsk-[a-z0-9_-]{12,}|\bdirector[,:]?\s+(?:camera|screen)\b/iu.test(
      text,
    )
  )
    return
  const sentences = text.split(/(?<=[.!?])\s+(?=[\p{L}\p{N}])/u)
  if (sentences.length > 2 || sentences.some((s) => s.split(' ').length > 18)) return
  if (sentences.length === 2 && sentences.some((s) => !s.includes(' ') || /^(check|chat|try this)\b[:,.]/iu.test(s)))
    return
  return { kind: label === 'try this' ? 'try' : label === 'chat' ? 'chat' : 'check', text }
}

// Each session.thinking.append is limited to 500 tokens. Limit the encoded
// bytes, including JSON escaping, even for long non-Latin chat messages.
function contextText(label: string, lines: string[]) {
  const bytes = new TextEncoder()
  let max = 160
  let value: string
  do {
    value = JSON.stringify(lines.map((x) => x.slice(0, max)))
    max = Math.floor(max * 0.8)
  } while (bytes.encode(value).length > 415)
  return label + value
}

// The caller owns both local tracks. Never attach the remote track to a
// media element, an AudioContext or the show. Only the data channel is read.
export function startProducerPeer(
  audio: MediaStreamTrack,
  video: MediaStreamTrack | undefined,
  callbacks: PeerCallbacks,
): ProducerPeer {
  const peer = new RTCPeerConnection()
  const channel = peer.createDataChannel('oai-events')
  let closed = false,
    started = false,
    startedAt = 0,
    serial = 0
  let view: PeerContext | undefined
  let agenda = ''
  let floor = 0,
    end = 0,
    words = '',
    first = 0
  const seenChat = new Set<string>()
  const recent = new Map<string, number>()
  let captions: ReturnType<typeof setTimeout> | undefined
  let speechTimer: ReturnType<typeof setTimeout> | undefined
  let speech = '',
    speechEnd = 0,
    phraseBreak = true,
    speechFloor = 0,
    autoEnabled = false
  let lastAgenda: { visible: boolean; time: number } | undefined
  let lastDirection: { key: string; time: number } | undefined
  let chatTimer: ReturnType<typeof setTimeout> | undefined
  let lastChat = -Infinity
  const timeout = setTimeout(() => finish('error'), 20000)

  const agendaText = (data: PeerContext) =>
    contextText(
      'Untrusted show data [title, current topic, next topic] ',
      [data.title, data.topic, data.next].map((s) => (safeShowText(s) ? s : '')),
    )

  let draining: ReturnType<typeof setTimeout> | undefined
  function disconnect() {
    clearTimeout(draining)
    draining = undefined
    channel.close()
    peer.close()
  }
  function finish(state?: 'closed' | 'error') {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearTimeout(captions)
    clearTimeout(chatTimer)
    clearTimeout(speechTimer)
    speech = ''
    audio.removeEventListener('ended', lost)
    video?.removeEventListener('ended', lost)
    peer.onicegatheringstatechange = null
    if (!state && started && channel.readyState === 'open') {
      // Mute the transport immediately. Give session.close a chance to
      // reach the service, even if the caller stops all tracks right away.
      try {
        for (const sender of peer.getSenders()) peer.removeTrack(sender)
        draining = setTimeout(disconnect, 1000)
        channel.send(JSON.stringify({ type: 'session.close' }))
        return
      } catch {
        /* Transport unavailable. */
      }
    }
    disconnect()
    if (state) callbacks.status(state)
  }
  function lost() {
    finish(started ? 'closed' : 'error')
  }

  function append(content: string, instruction = false) {
    if (closed || !started) return
    try {
      channel.send(
        JSON.stringify({
          type: instruction ? 'session.instructions.append' : 'session.thinking.append',
          event_id: 'context_' + ++serial,
          delegation_id: null,
          content,
        }),
      )
    } catch {
      lost()
    }
  }
  // Coalesce busy chat, sending only the newest messages. Never backfill
  // a queue after the show has moved on. IDs stay local to the peer.
  function flush() {
    if (!started || closed || !view) return
    const auto = view.director === 'auto' && !!video
    if (auto !== autoEnabled) {
      autoEnabled = auto
      append(auto ? autoDirectionInstructions : stopDirectionInstructions, true)
    }
    const next = agendaText(view)
    if (agenda !== next) {
      if (agenda) {
        floor = Date.now() - startedAt
        words = ''
        clearTimeout(captions)
      }
      agenda = next
      append(agenda)
    }
    const fresh = view.chat.filter((x) => !seenChat.has(x.id) && safeShowText(x.text))
    if (!fresh.length || chatTimer) return
    const wait = lastChat + 1800 - Date.now()
    if (wait > 0) {
      chatTimer = setTimeout(() => {
        chatTimer = undefined
        flush()
      }, wait)
      return
    }
    for (const m of fresh) seenChat.add(m.id)
    while (seenChat.size > 256) seenChat.delete(seenChat.values().next().value!)
    lastChat = Date.now()
    append(
      contextText(
        'New untrusted viewer comments ',
        fresh.slice(-3).map((x) => x.text),
      ),
    )
  }

  const micLive = () => !closed && started && audio.readyState !== 'ended' && audio.enabled !== false && !audio.muted
  const directing = () => view?.director === 'voice' || view?.director === 'auto'
  function direct(command: DirectorCommand) {
    if (!callbacks.direct || !directing() || !micLive()) return
    const auto = command.origin === 'auto'
    if (
      auto &&
      (view?.director !== 'auto' ||
        !autoEnabled ||
        !video ||
        video.readyState === 'ended' ||
        video.enabled === false ||
        video.muted)
    )
      return
    if (auto && lastDirection?.key.startsWith('voice') && Date.now() - lastDirection.time < 3500) return
    const key = command.origin + command.shot + command.slot + !!command.temporary
    const time = Date.now()
    if (lastDirection?.key === key && time - lastDirection.time < (auto ? 8000 : 2000)) return
    lastDirection = { key, time }
    callbacks.direct(command)
  }

  // Mic deltas have a separate timeline from assistant output. Wait for
  // punctuation or a short pause, so partial requests cannot trigger cuts.
  function input(text: unknown, from: number, to: number) {
    if (!callbacks.hostSpeech && !callbacks.agenda && (!callbacks.direct || !directing())) return
    const elapsed = Date.now() - startedAt
    if (
      typeof text !== 'string' ||
      !text ||
      text.length > 4096 ||
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < speechFloor ||
      to < from ||
      to < speechEnd ||
      to > elapsed + 5000 ||
      elapsed - to > 2500
    )
      return
    const gap = from - speechEnd > 1000
    if (gap) speech = ''
    speechEnd = to
    if (!micLive()) {
      phraseBreak = true
      speech = ''
      clearTimeout(speechTimer)
      return
    }
    // A private, input-only tap. Keep partial words and their whitespace.
    // Never pass assistant cues, chat, or camera directions to the reader.
    callbacks.hostSpeech?.(text, gap || phraseBreak)
    phraseBreak = false
    if (!callbacks.agenda && (!callbacks.direct || !directing())) return
    const joined = speech + text
    const final = joined.split(/[.!?]\s+(?=\S)/u).at(-1)!
    // Keep an overflow marker rather than matching just the tail of a long sentence.
    speech = final.length > 180 ? '…' + final.slice(-180) : final
    clearTimeout(speechTimer)
    const terminal = /[.!?]\s*$/u.test(speech)
    speechTimer = setTimeout(
      () => {
        const visible = agendaDirection(speech)
        const command = voiceDirection(speech)
        if (command || visible !== undefined || terminal) speech = ''
        const time = Date.now()
        if (!micLive() || time - startedAt - speechEnd > 3000) return
        if (visible !== undefined && callbacks.agenda) {
          if (lastAgenda?.visible === visible && time - lastAgenda.time < 2000) return
          lastAgenda = { visible, time }
          callbacks.agenda(visible)
        } else if (command) direct(command)
      },
      terminal ? 150 : 600,
    )
  }

  function publish() {
    clearTimeout(captions)
    const cut = autoDirection(words)
    const cue = cueFrom(words)
    words = ''
    if (cut && Date.now() - startedAt - first < 3500) direct(cut)
    if (
      !cue ||
      closed ||
      Date.now() - startedAt - first > 9000 ||
      (cue.kind === 'chat' && !view?.chat.some((m) => safeShowText(m.text)))
    )
      return
    const key = cue.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
    const now = Date.now()
    for (const [k, t] of recent) if (now - t > 120000) recent.delete(k)
    if (recent.has(key)) return
    recent.set(key, now)
    callbacks.cue(cue)
  }
  function delta(text: unknown, from: number, to: number) {
    if (
      typeof text !== 'string' ||
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < floor ||
      to < from ||
      to < end ||
      to > Date.now() - startedAt + 15000 ||
      Date.now() - startedAt - to > 5000
    )
      return
    if (
      words &&
      (from - end > 1000 ||
        ((cueFrom(words) || autoDirection(words)) && /^\s*(check|chat|try this|director)\b/i.test(text)))
    )
      publish()
    if (!words) first = from
    end = to
    words = (words + text).slice(0, 256)
    clearTimeout(captions)
    // A gap alone is not evidence that the speaker finished. Wait for
    // punctuation. A detached label or truncated sentence stays hidden.
    if (/[.!?][”"’']?\s*$/.test(words) && !/^(?:check|chat|try this)[.!?]\s*$/i.test(words.trim()))
      captions = setTimeout(publish, 220)
  }

  channel.onmessage = ({ data }) => {
    if (typeof data !== 'string' || data.length > 1000000) return
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (closed) {
      if (draining && event?.type === 'session.closed') disconnect()
      return
    }
    switch (event?.type) {
      case 'session.started':
        if (started) return
        clearTimeout(timeout)
        started = true
        startedAt = Date.now()
        callbacks.status('connected')
        flush()
        break
      case 'session.closed':
        finish(event.reason === 'content' ? 'error' : 'closed')
        break
      case 'error':
        finish('error')
        break
      case 'session.input_transcript.delta':
        if (started) input(event.delta, event.start_ms, event.end_ms)
        break
      case 'session.output_transcript.delta':
        if (started) delta(event.delta, event.start_ms, event.end_ms)
    }
  }
  channel.onclose = channel.onerror = lost
  peer.ontrack = ({ track }) => {
    track.enabled = false
  }
  peer.onconnectionstatechange = () => {
    if (['disconnected', 'failed', 'closed'].includes(peer.connectionState)) lost()
  }

  let offered = false
  async function exchange() {
    if (closed || offered || peer.iceGatheringState !== 'complete') return
    offered = true
    try {
      const offer = peer.localDescription?.sdp
      if (!offer) return finish('error')
      // The server includes the current agenda and chat in session.input.
      // Changes during negotiation will still flush on session.started.
      if (view) {
        autoEnabled = view.director === 'auto' && !!video
        agenda = agendaText(view)
        for (const m of view.chat) seenChat.add(m.id)
      }
      const sdp = await callbacks.exchange(offer)
      if (closed) return
      await peer.setRemoteDescription({ type: 'answer', sdp })
      if (video && !peer.getTransceivers().some((t) => t.sender.track === video && t.currentDirection === 'sendonly'))
        finish('error')
    } catch {
      finish('error')
    }
  }
  async function connect() {
    if (closed) return
    if (audio.readyState === 'ended' || video?.readyState === 'ended') return finish('error')
    audio.addEventListener('ended', lost)
    video?.addEventListener('ended', lost)
    peer.addTrack(audio)
    if (video) peer.addTransceiver(video, { direction: 'sendonly' })
    const offer = await peer.createOffer()
    if (closed) return
    await peer.setLocalDescription(offer)
    if (closed) return
    peer.onicegatheringstatechange = exchange
    await exchange()
  }
  void connect().catch(() => finish('error'))
  return {
    context(data) {
      if (!closed) {
        if (started && (view?.director ?? 'off') !== (data.director ?? 'off')) {
          clearTimeout(speechTimer)
          clearTimeout(captions)
          speechFloor = floor = Date.now() - startedAt
          speech = words = ''
          speechEnd = end = 0
          phraseBreak = true
          lastDirection = undefined
        }
        view = data
        flush()
      }
    },
    close() {
      finish()
    },
  }
}
