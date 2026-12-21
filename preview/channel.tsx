import { studioHeaders } from './windowId'
import { memo, useEffect, useRef, useState } from 'react'
import { EmojiBar } from '../src/renderer/src/components/EmojiBar'
import type { Channel } from './youtube'
import type { ConnectionView } from './youtubeConnection'

const isChunk = (path: string) => path.startsWith('chunk/')
const encoderTimeout = 10_000
const maxChunk = 1024 * 1024
class AccountChanged extends Error {}
export async function request(path: string, data: unknown = {}, cancel?: AbortSignal) {
  const deadline = AbortSignal.timeout(
    isChunk(path)
      ? encoderTimeout
      : path === 'state' || path === 'resume'
        ? 6000
        : path === 'calendar' || path === 'replays'
          ? 150000
          : 45000,
  )
  let response: Response
  try {
    response = await fetch('/youtube/' + path, {
      method: 'POST',
      headers: studioHeaders,
      body: data instanceof Blob ? data : JSON.stringify(data),
      signal: cancel ? AbortSignal.any([cancel, deadline]) : deadline,
    })
  } catch (e) {
    if (isChunk(path))
      throw Error(
        e instanceof Error && e.name === 'TimeoutError'
          ? 'The encoder stopped accepting video for 10 seconds. Check the YouTube connection.'
          : 'Lost the local connection to the encoder.',
      )
    throw Error('The local YouTube connection did not respond.')
  }
  if (!response.ok) {
    if (response.status === 412)
      throw Error('The saved intro changed or is unavailable. Check Intro video and review again.')
    if (response.status === 409)
      throw new AccountChanged('YouTube connection changed. Check the channel and try again.')
    if (isChunk(path))
      throw Error(
        response.status === 413
          ? 'The browser produced an oversized video chunk.'
          : 'The local encoder stopped accepting video.',
      )
    throw Error('YouTube request failed. Check the studio connection and permissions.')
  }
  return response.json()
}
// Older running bridges don't report Keychain support. Only show persistence
// when the bridge confirms the grant has actually been saved.
type Snapshot = Channel & Partial<ConnectionView> & { pending: boolean; localWriter?: boolean }
type AccountAction = 'upgradeCaptions' | 'connect' | 'reconnect' | 'cancel' | 'disconnect' | 'retry'
function accountUpdates() {
  try {
    return new BroadcastChannel('evani-youtube')
  } catch {
    // Sandboxed windows can still use polling and foreground refresh.
    return null
  }
}
export function useChannel() {
  const [channel, set] = useState<Snapshot | null>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const managing = useRef(false)
  const accountChanged = useRef<() => void>(() => {})

  useEffect(() => {
    let done = false,
      timer = 0,
      reading = false,
      queued = false,
      finishing = false,
      previous = ''
    // Same-origin windows only signal a change. Each window reads the
    // authoritative state itself, including after a long background pause.
    const updates = accountUpdates()
    function schedule(delay: number) {
      clearTimeout(timer)
      timer = window.setTimeout(refresh, delay)
    }
    function wake() {
      if (!document.hidden) {
        if (reading) queued = true
        else schedule(60)
      }
    }
    function changed() {
      if (reading) queued = true
      else schedule(0)
    }
    async function refresh() {
      if (done || reading) return
      reading = true
      const state: Snapshot | null = await request('state').catch(() => null)
      reading = false
      if (done) return
      if (queued) {
        queued = false
        schedule(0)
        return
      }
      const snapshot = JSON.stringify(state)
      if (snapshot !== previous) {
        previous = snapshot
        set(state)
      }
      // Keep Review and account actions disabled until this window has
      // read the result, even if a stale poll was still in flight.
      if (finishing) {
        finishing = managing.current = false
        setBusy(false)
      }
      schedule(2000)
    }
    accountChanged.current = () => {
      finishing = true
      changed()
      updates?.postMessage('refresh')
    }
    updates?.addEventListener('message', changed)
    window.addEventListener('focus', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    void refresh()
    return () => {
      done = true
      clearTimeout(timer)
      accountChanged.current = () => {}
      updates?.close()
      window.removeEventListener('focus', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [])
  useEffect(() => setProblem(''), [channel?.connection, channel?.channel, channel?.pending])

  async function manage(action: AccountAction, data?: Record<string, unknown>) {
    if (managing.current) return
    managing.current = true
    setBusy(true)
    setProblem('')
    try {
      await request(action, { ...data, accountRevision: channel?.accountRevision })
    } catch (error) {
      // Provider replies and filenames can include secrets.
      setProblem(
        error instanceof AccountChanged
          ? error.message
          : action === 'connect'
            ? 'Check the Desktop OAuth client details and try again.'
            : 'Could not change the YouTube connection. Check its status and try again.',
      )
    } finally {
      accountChanged.current()
    }
  }
  return { channel, manage, busy, problem }
}

// Audio meters refresh many times between chat updates. Reuse the message
// list, emoji bar and draft until a new channel snapshot arrives.
export const Chat = memo(function Chat({ state }: { state?: Channel }) {
  const [text, setText] = useState(''),
    [error, setError] = useState(''),
    [pollError, setPollError] = useState(''),
    [busy, setBusy] = useState(false)
  const feed = useRef<HTMLDivElement>(null)
  const messages = state?.messages ?? []
  const last = messages.at(-1)?.id
  const connected = state?.chat && !state.chatError
  const pollNotice = pollError || state?.pollError
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [last])
  // The pane remains mounted when Settings is open. An invisible feed has
  // no scroll height, so catch up to the latest message on return.
  useEffect(() => {
    const el = feed.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  async function send(action: 'send' | 'poll' | 'endPoll', data: unknown, reset?: () => void) {
    if (!state?.chat || busy) return
    setBusy(true)
    if (action === 'send') setError('')
    else setPollError('')
    try {
      await request(action, data)
      reset?.()
    } catch {
      if (action === 'send') setError('Message not confirmed. Check chat before sending again.')
      else setPollError('Poll change not confirmed. Check YouTube Studio before trying again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ev-channel">
      {state?.phase && (
        <div className="ev-chat-state" data-connected={!!connected} role="status">
          {state.chatError ||
            (connected
              ? 'Live chat connected'
              : state.phase === 'Ending'
                ? 'Chat closing'
                : 'Waiting for YouTube chat…')}
        </div>
      )}
      <div role="log" ref={feed} className="ev-feed">
        {!state?.phase && <p>Messages appear when YouTube live chat is available.</p>}
        {!messages.length && connected && <p>Waiting for the first message.</p>}
        {messages.map((m) => (
          <p key={m.id}>
            <b>{m.author}</b> {m.text}
          </p>
        ))}
      </div>
      {error && <span role="alert">{error}</span>}
      <EmojiBar messages={messages} insert={(e) => setText((old) => (old.length + e.length <= 200 ? old + e : old))} />
      <div className="ev-post">
        <input
          aria-label="Message"
          placeholder="Message as channel"
          value={text}
          maxLength={200}
          disabled={!state?.chat || busy}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          disabled={!state?.chat || !text.trim() || busy}
          onClick={() => void send('send', { text }, () => setText(''))}
        >
          Send
        </button>
      </div>
      {pollNotice && !state?.poll && (
        <div role="status" className="ev-poll-notice">
          {pollNotice.replace('Check Chat before trying again.', 'Check YouTube Studio before trying again.')}
        </div>
      )}
      {state?.poll ? (
        <div>
          {pollError && <div role="alert">{pollError}</div>}
          <strong>{state.poll.question}</strong>
          {state.poll.options.map((o) => (
            <p key={o.text}>
              {o.text} {o.votes}
            </p>
          ))}
          <button disabled={busy || !state.chat} onClick={() => void send('endPoll', {})}>
            End poll
          </button>
        </div>
      ) : (
        <details>
          <summary>New poll</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget,
                fields = new FormData(form)
              void send(
                'poll',
                { question: fields.get('question'), options: fields.getAll('option').filter(Boolean) },
                () => form.reset(),
              )
            }}
          >
            <input name="question" placeholder="Ask your audience" required maxLength={100} />
            {[1, 2, 3, 4].map((n) => (
              <input
                key={n}
                name="option"
                required={n <= 2}
                placeholder={'Option ' + n + (n > 2 ? ' (optional)' : '')}
                maxLength={35}
              />
            ))}
            <button disabled={!state?.chat || busy || state.pollPending}>Start poll</button>
          </form>
        </details>
      )}
    </div>
  )
})

// A recorder's container header belongs to exactly one encoder attempt. Drop
// buffered bytes on failure and create a fresh recorder after the bridge replies.
function uploadAttempt(
  recorder: MediaRecorder,
  path: string,
  startupMs: number,
  finish: (problem: string, deliberate: boolean) => void,
  status: (text: string) => void,
) {
  const controller = new AbortController()
  const pending: { data: Blob; at: number }[] = []
  const firstSend = performance.now() + startupMs
  let lastData = performance.now()
  let bytes = 0
  let closed = false
  let ending = false
  let sending: Promise<void> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined

  function discard() {
    if (closed) return
    closed = true
    clearTimeout(watchdog)
    controller.abort()
    pending.length = 0
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        // A recorder that failed may already have stopped.
      }
    }
  }

  function finishAttempt(problem: string) {
    if (closed) return
    discard()
    finish(problem, ending)
  }

  function checkDeadline() {
    if (closed) return
    // Include the in-flight write in the backlog. A stopped producer has
    // no more events to wake the uploader, so also monitor the last data.
    const queued = pending.length > 0
    const age = performance.now() - (pending[0]?.at ?? lastData)
    if (age >= encoderTimeout) {
      finishAttempt(
        queued ? 'Video waited 10 seconds for the encoder.' : 'The browser supplied no video for 10 seconds.',
      )
      return
    }
    status(queued && age >= 2000 ? 'Waiting for encoder · ' + (age / 1000).toFixed(1) + ' s' : '')
    clearTimeout(watchdog)
    watchdog = setTimeout(checkDeadline, encoderTimeout - age)
  }

  async function drain() {
    try {
      const remaining = firstSend - performance.now()
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      while (pending.length && !closed) {
        let count = 1,
          size = pending[0].data.size
        while (count < pending.length && size + pending[count].data.size <= maxChunk) {
          size += pending[count++].data.size
        }
        const body = count === 1 ? pending[0].data : new Blob(pending.slice(0, count).map((part) => part.data))
        await request(path, body, controller.signal)
        if (closed) return
        checkDeadline()
        if (closed) return
        pending.splice(0, count)
        bytes -= size
        checkDeadline()
      }
    } catch (error) {
      finishAttempt(error instanceof Error ? error.message : 'The local encoder stopped.')
    } finally {
      sending = undefined
    }
  }

  recorder.onerror = () => finishAttempt('The browser stopped supplying video.')
  recorder.ondataavailable = ({ data }) => {
    if (closed || !data.size) return
    checkDeadline()
    if (closed) return
    if (bytes + data.size > 8 * maxChunk || pending.length + Math.ceil(data.size / maxChunk) > 256)
      return finishAttempt('The encoder input buffer filled.')
    lastData = performance.now()
    for (let off = 0; off < data.size; off += maxChunk)
      pending.push({ data: data.slice(off, off + maxChunk), at: lastData })
    bytes += data.size
    checkDeadline()
    if (!closed && !sending) sending = drain()
  }
  recorder.onstop = async () => {
    if (!ending) return finishAttempt('The recorder stopped unexpectedly.')
    await sending
    finishAttempt('')
  }

  return {
    start() {
      checkDeadline()
      try {
        if (!closed) recorder.start(250)
      } catch {
        finishAttempt('The browser could not start the recorder.')
      }
    },
    discard,
    end() {
      if (closed || ending) return
      ending = true
      try {
        if (recorder.state === 'inactive') finishAttempt('')
        else recorder.stop()
      } catch {
        finishAttempt('The recorder could not finish normally.')
      }
    },
  }
}

type Publication = {
  recorder: MediaRecorder
  renew: () => MediaRecorder
  id: string
  generation: number
  vertical: boolean
  startVertical?: (generation: number) => (() => void) | undefined
  finish: (problem: string) => void
  status: (text: string) => void
  startupMs: number
}

export function publish(options: Publication) {
  const { id, renew, startVertical, status, finish, startupMs } = options
  const recovery = new AbortController()
  let generation = options.generation
  let attempt: ReturnType<typeof uploadAttempt> | undefined
  let closeVertical: (() => void) | undefined
  let ending = false
  let finished = false
  let reconnectUntil = 0
  let attemptStartedAt = 0

  function dispose() {
    finished = true
    recovery.abort()
    attempt?.discard()
    closeVertical?.()
  }

  function finishShow(problem: string) {
    if (finished) return
    dispose()
    status('')
    finish(problem)
  }

  async function endShow(problem: string) {
    try {
      await request('stop', { id })
    } catch {
      const current = await request('state').catch(() => undefined)
      if (!current || (current.phase && current.phase !== 'Ending')) {
        problem = [problem, 'Check the event in YouTube Studio.'].filter(Boolean).join(' ')
      } else if (current.error) problem = current.error
    }
    finishShow(problem)
  }

  async function reconnect() {
    // The bridge has the authoritative 90-second limit. This also bounds
    // retrying when the loopback bridge itself is unreachable.
    reconnectUntil ||= Date.now() + 100_000
    while (!ending && !finished && Date.now() < reconnectUntil) {
      try {
        const response = await request('resume', { id, generation }, recovery.signal)
        if (ending || finished) return
        if (response.status === 'ended') return finishShow(response.message || 'This YouTube event has ended.')
        if (
          response.status === 'ready' &&
          Number.isSafeInteger(response.generation) &&
          response.generation > generation
        ) {
          const fresh = renew()
          generation = response.generation
          startAttempt(fresh, response.vertical === true)
          return
        }
      } catch {
        // Resume is idempotent for a generation. Repeating the request
        // after a lost reply must never create a new YouTube event.
      }
      if (!ending && !finished) await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    if (!ending && !finished) finishShow('Could not reconnect. Check this event in YouTube Studio.')
  }

  function startAttempt(recorder: MediaRecorder, vertical: boolean) {
    attemptStartedAt = Date.now()
    const path = 'chunk/' + id + (generation ? '/' + generation : '')
    attempt = uploadAttempt(
      recorder,
      path,
      startupMs,
      (problem, deliberate) => {
        attempt = undefined
        closeVertical?.()
        closeVertical = undefined
        if (deliberate || ending) {
          void endShow(problem)
        } else {
          status('Reconnecting to the same YouTube stream…')
          void reconnect()
        }
      },
      status,
    )
    if (vertical) closeVertical = startVertical?.(generation)
    attempt.start()
  }

  startAttempt(options.recorder, options.vertical)
  return {
    stop() {
      if (ending || finished) return
      ending = true
      recovery.abort()
      if (attempt) attempt.end()
      else void endShow('')
    },
    dispose,
    recovered(advancedAt: number) {
      // An earlier attempt's last progress can still be in a status response.
      if (attempt && advancedAt >= attemptStartedAt) reconnectUntil = 0
    },
  }
}
