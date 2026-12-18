import { studioHeaders } from './windowId'
import { memo, useEffect, useRef, useState } from 'react'
import { EmojiBar } from '../src/renderer/src/components/EmojiBar'
import type { Channel } from './youtube'
import type { ConnectionView } from './youtubeConnection'

const isChunk = (path: string) => path.startsWith('chunk/')
const encoderTimeout = 10_000
const maxChunk = 1024 * 1024
class AccountChanged extends Error {}
export async function request(path: string, data: unknown = {}) {
  let response: Response
  try {
    response = await fetch('/youtube/' + path, {
      method: 'POST',
      headers: studioHeaders,
      body: data instanceof Blob ? data : JSON.stringify(data),
      signal: AbortSignal.timeout(
        isChunk(path)
          ? encoderTimeout
          : path === 'state'
            ? 6000
            : path === 'calendar' || path === 'replays'
              ? 150000
              : 45000,
      ),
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

// Keep exactly one request in flight. A delayed acknowledgement can leave many
// small fragments queued. Send those together, in order, without waiting to
// fill a batch. Dropping or retrying any bytes would corrupt the stream.
export function publish(
  r: MediaRecorder,
  id: string,
  finish: (problem: string) => void,
  status: (text: string) => void = () => {},
  startupMs = 0,
) {
  // Build a small one-time reserve before feeding FFmpeg. Use the same
  // ordered, bounded queue during startup. No additional delay per batch.
  const firstSend = performance.now() + startupMs
  const queue: { data: Blob; at: number }[] = []
  let bytes = 0,
    problem = '',
    sending: Promise<void> | undefined
  const abort = (message: string) => {
    problem ||= message
    if (r.state !== 'inactive') r.stop()
  }
  const backlog = () => {
    // The recorder's timeslice is a hint. Measure the age of the oldest
    // unacknowledged bytes, including the request currently in flight.
    const age = queue.length ? performance.now() - queue[0].at : 0
    if (age >= encoderTimeout) return abort('Video waited 10 seconds for the encoder. Check the YouTube connection.')
    status(age >= 2000 ? 'Waiting for encoder · ' + (age / 1000).toFixed(1) + ' s' : '')
  }
  async function drain() {
    try {
      const remaining = firstSend - performance.now()
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      while (queue.length && !problem) {
        let count = 1,
          size = queue[0].data.size
        while (count < queue.length && size + queue[count].data.size <= maxChunk) {
          size += queue[count].data.size
          count++
        }
        const body = count === 1 ? queue[0].data : new Blob(queue.slice(0, count).map((part) => part.data))
        await request('chunk/' + id, body)
        queue.splice(0, count)
        bytes -= size
        backlog()
      }
    } catch (error) {
      abort(error instanceof Error ? error.message : 'The local encoder stopped.')
    } finally {
      sending = undefined
    }
  }
  r.onerror = () => abort('The browser stopped supplying video. Check the selected source.')
  r.ondataavailable = ({ data }) => {
    if (problem || !data.size) return
    if (bytes + data.size > 8 * maxChunk || queue.length >= 256)
      return abort('The encoder input buffer filled. Check the YouTube connection or try 720p.')
    const at = performance.now()
    for (let off = 0; off < data.size; off += maxChunk) queue.push({ data: data.slice(off, off + maxChunk), at })
    bytes += data.size
    backlog()
    if (!problem && !sending) sending = drain()
  }
  r.onstop = async () => {
    await sending
    queue.length = 0
    status('')
    try {
      await request('stop', { id })
    } catch {
      const current = await request('state').catch(() => undefined)
      if (!current || (current.phase && current.phase !== 'Ending')) problem += ' Check the event in YouTube Studio.'
      else if (current.error) problem = current.error
    }
    finish(problem.trim())
  }
  r.start(250)
}
