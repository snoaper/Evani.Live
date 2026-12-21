import type { PlannerRequestFn } from './plannerIPC'
import { cleanLineupBrief, type LineupBrief } from './lineupProducer'
import { LINEUP_UPDATE_BYTES, startPlannerPeer, type PlannerCallbacks, type PlannerPeer } from './plannerPeer'

type Callbacks = {
  status(state: 'connected' | 'closed', message?: string): void
  cost(usd: number): void
  transcript: PlannerCallbacks['transcript']
}

const lost = 'Lost the connection to the studio.'
const leaseMs = 8500 // Stop locally before the host's nine-second lease expires.

type Editor = Omit<LineupBrief, 'notes'>

// Validate the full selected row before taking an excerpt. Do not copy
// arbitrary editor fields, links, notes or transcript text to the channel.
function focus(editor?: Editor) {
  const selected = editor?.selected
  if (selected === undefined) return { selected: null }
  if (
    !Number.isInteger(selected) ||
    selected < 1 ||
    !Array.isArray(editor?.segments) ||
    selected > editor.segments.length
  )
    return
  try {
    const [row] = cleanLineupBrief({
      title: '',
      description: '',
      notes: '',
      segments: [editor.segments[selected - 1]],
    }).segments
    return { selected, topic: row.topic, minutes: row.minutes, shot: row.shot, script: row.script ?? '' }
  } catch {
    // A work in progress may be invalid. Never send a stale pending edit.
    return
  }
}

type Focus = NonNullable<ReturnType<typeof focus>>

function focusMessage(next: Focus, previous?: Focus) {
  const type = 'untrusted lineup'
  if (next.selected === null) return JSON.stringify({ type, selected: null })
  const { selected, minutes, shot } = next
  const topic = [...next.topic]
  const script = [...next.script]
  // Keep the changed words in view even near the end of a long script.
  let at = 0
  if (previous?.selected === selected && previous.script !== next.script) {
    const before = [...previous.script]
    while (at < script.length && before[at] === script[at]) at++
  }
  const bytes = new TextEncoder()
  for (let n = 320; n > 0; n = Math.floor(n * 0.75)) {
    const from = Math.max(0, Math.min(at - Math.floor(n / 3), script.length - n))
    const scriptExcerpt =
      (from ? '…' : '') + script.slice(from, from + n).join('') + (from + n < script.length ? '…' : '')
    const content = JSON.stringify({
      type,
      selected,
      topic: topic.length > n / 2 ? topic.slice(0, Math.ceil(n / 2)).join('') + '…' : next.topic,
      minutes,
      shot,
      scriptExcerpt,
    })
    if (bytes.encode(content).length <= LINEUP_UPDATE_BYTES) return content
  }
  return JSON.stringify({ type, selected })
}

// Snapshot the editor on click, before a microphone permission prompt can
// delay negotiation. Only the lineup offer carries the complete brief.
export function startLineupConversation(
  request: PlannerRequestFn,
  callbacks: Callbacks,
  context?: LineupBrief,
): { stop: () => void; update: (current: Editor) => void } {
  const id = crypto.randomUUID()
  const snapshot = context === undefined ? {} : { context: structuredClone(context) }
  let peer: PlannerPeer | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let watchdog: ReturnType<typeof setTimeout>
  let deadline = 0
  let stopped = false,
    draining = false,
    checking = false
  let hostError = ''
  let connected = false
  let shared = focus(snapshot.context)
  let latest = shared
  let debounce: ReturnType<typeof setTimeout> | undefined

  function flush() {
    if (!active() || !connected || !peer || !latest || JSON.stringify(shared) === JSON.stringify(latest)) return
    const message = focusMessage(latest, shared)
    shared = latest
    peer.lineup(message)
  }

  function update(editor: Editor) {
    if (!active()) return
    const next = focus(editor)
    if (JSON.stringify(next) === JSON.stringify(latest)) return
    latest = next
    clearTimeout(debounce)
    if (connected && latest) debounce = setTimeout(flush, 400)
  }

  async function release() {
    try {
      await request({ type: 'stop', id })
    } catch {
      // The host expires this ID independently if the window disappears.
    }
  }

  function finish(message?: string, notify = true) {
    if (stopped) return
    stopped = true
    clearTimeout(debounce)
    clearTimeout(watchdog)
    clearInterval(timer)
    window.removeEventListener('pagehide', leave)
    // close() synchronously commits both partially spoken lines. The caller
    // can immediately snapshot the conversation when Build lineup is clicked.
    draining = true
    try {
      peer?.close()
    } finally {
      draining = false
      void release()
      if (notify) callbacks.status('closed', message)
    }
  }
  function leave() {
    finish('Voice planning ended.')
  }
  function renew() {
    clearTimeout(watchdog)
    deadline = Date.now() + leaseMs
    watchdog = setTimeout(() => finish(lost), leaseMs)
  }
  // After sleep, permission and signalling responses may run before timers.
  function active() {
    if (!stopped && Date.now() >= deadline) finish(lost)
    return !stopped
  }
  async function heartbeat() {
    if (checking || !active()) return
    checking = true
    try {
      const result = await request({ type: 'check', id })
      if (!active()) return
      if (!result.active) return finish(result.error || 'Voice planning ended.')
      renew()
      if (typeof result.cost === 'number' && Number.isFinite(result.cost) && result.cost >= 0)
        callbacks.cost(result.cost)
    } catch {
      finish(lost)
    } finally {
      checking = false
    }
  }

  async function begin() {
    const result = await request({ type: 'begin', id })
    if (stopped) {
      // A late begin can be accepted after the first stop reached the host.
      if (result.active) void release()
      return
    }
    if (!result.active) return finish(result.error || 'Could not open voice planning.')
    if (!active()) return
    renew()
    timer = setInterval(heartbeat, 2000)
    const started = startPlannerPeer({
      async exchange(sdp) {
        if (!active()) throw Error()
        const response = await request({ type: 'offer', id, sdp, lineup: true, ...snapshot })
        if (!active() || !response.answer) {
          hostError = response.error || ''
          throw Error()
        }
        return response.answer
      },
      transcript(speaker, text, final) {
        if (!stopped || (draining && final)) callbacks.transcript(speaker, text, final)
      },
      status(state, message) {
        if (!active()) return
        if (state === 'connected') {
          connected = true
          callbacks.status('connected')
          flush()
        } else if (state !== 'connecting') finish(hostError || message)
      },
    })
    if (stopped) started.close()
    else peer = started
  }

  window.addEventListener('pagehide', leave)
  renew()
  void begin().catch(() => finish('Could not reach the studio. Try again.'))
  return { stop: () => finish(undefined, false), update }
}
