import type { PlannerRequestFn } from './plannerIPC'
import type { LineupBrief } from './lineupProducer'
import { startPlannerPeer, type PlannerCallbacks, type PlannerPeer } from './plannerPeer'

type Callbacks = {
  status(state: 'connected' | 'closed', message?: string): void
  cost(usd: number): void
  transcript: PlannerCallbacks['transcript']
}

const lost = 'Lost the connection to the studio.'
const leaseMs = 8500 // Stop locally before the host's nine-second lease expires.

// Snapshot the editor on click, before a microphone permission prompt can
// delay negotiation. Only the lineup offer carries these private details.
export function startLineupConversation(
  request: PlannerRequestFn,
  callbacks: Callbacks,
  context?: LineupBrief,
): { stop: () => void } {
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
        if (state === 'connected') callbacks.status('connected')
        else if (state !== 'connecting') finish(hostError || message)
      },
    })
    if (stopped) started.close()
    else peer = started
  }

  window.addEventListener('pagehide', leave)
  renew()
  void begin().catch(() => finish('Could not reach the studio. Try again.'))
  return { stop: () => finish(undefined, false) }
}
