import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  agendaFromText,
  cleanAgenda,
  PRODUCER_LIMIT,
  TOPIC_LENGTH,
  TOPIC_LIMIT,
  type ProducerAgenda,
  type ProducerCue,
  type ProducerPeer,
  type ProducerView,
} from '../src/shared/liveProducer'
import { startProducerPeer } from '../src/shared/producerPeer'
import { studioHeaders } from './windowId'
import type { createMix } from './audio'
import './producer.css'

type Inputs = {
  mix: RefObject<ReturnType<typeof createMix> | null>
  canvas: RefObject<HTMLCanvasElement | null>
  onAir: boolean
  live: boolean
  mic: boolean
  hold: string
  share?: string
  eventId?: string
}

let serial = 0
async function post(path: string, sequence: number, body: unknown = {}, keepalive = false) {
  const response = await fetch('/producer/' + path, {
    method: 'POST',
    headers: { ...studioHeaders, 'X-Producer-Sequence': String(sequence) },
    body: JSON.stringify(body),
    keepalive,
    signal: AbortSignal.timeout(path === 'offer' ? 18000 : 3000),
  })
  if (!response.ok) throw Error()
  return response.json()
}
const labels = { check: 'Check', chat: 'Chat', try: 'Try this' }
const example: ProducerCue[] = [
  { kind: 'check', text: 'Chris, mention whether the model was already loaded before you quote that time.' },
  { kind: 'chat', text: 'Two viewers asked how long it took to start typing.' },
  { kind: 'try', text: 'Hide the names. Let chat pick a winner before you reveal the prices.' },
]

function readPlan(id: string): ProducerAgenda {
  try {
    return cleanAgenda({ topics: JSON.parse(localStorage.getItem(id) || '[]') })
  } catch {
    return cleanAgenda({})
  }
}

export function useProducer(p: Inputs) {
  const id = 'evani-agenda-v1:' + (p.eventId || 'studio')
  const [agenda, setAgenda] = useState(() => readPlan(id))
  const [draft, setDraft] = useState<string>()
  const [note, setNote] = useState('')
  const [armed, setArmed] = useState(false)
  const [frames, setFrames] = useState(false)
  const [demo, setDemo] = useState(false)
  const [ready, setReady] = useState<boolean>()
  const [fault, setFault] = useState('')
  const [view, setView] = useState<ProducerView>()
  const [allow, setAllow] = useState('')
  const [restart, retry] = useState(0)
  const current = useRef(agenda)
  current.current = agenda
  const safe = !p.share || allow === p.share
  const previous = useRef(p.onAir)
  const sample = demo && !p.onAir && safe
  const hold = !p.live
    ? 'Waiting for stream'
    : !safe
      ? 'Check display privacy'
      : p.hold || (!p.mic ? 'Paused · mic off' : '')
  useEffect(() => {
    setDraft(undefined)
    setAgenda(readPlan(id))
    setNote('')
    setArmed(false)
    setFrames(false)
    setView(undefined)
    setFault('')
  }, [id])
  useEffect(() => {
    setAllow('')
    setDemo(false)
  }, [p.share])
  useEffect(() => {
    if (p.onAir) {
      setDemo(false)
      setView(undefined)
    }
    if (!p.onAir && previous.current) {
      setArmed(false)
      setFrames(false)
      setView(undefined)
      setFault('')
      setAllow('')
      setAgenda((a) => cleanAgenda({ topics: a.topics }))
    }
    previous.current = p.onAir
  }, [p.onAir])
  useEffect(() => {
    let active = true
    const refresh = () =>
      void post('ready', 0)
        .then((r) => {
          if (active) setReady(r.ready === true)
        })
        .catch(() => {
          if (active) setReady(false)
        })
    refresh()
    const timer = ready ? undefined : setInterval(refresh, 10000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [ready])
  const enabled = armed && !hold
  useEffect(() => {
    if (!enabled) return
    // A resumed or renegotiated peer must never show the previous peer's cues.
    setView((v) => (v ? { ...v, cues: [], status: 'Connecting…' } : v))
    const seq = ++serial
    let disposed = false,
      busy = false,
      peer: ProducerPeer | undefined
    let mic: ReturnType<ReturnType<typeof createMix>['producerMic']> | undefined
    let video: MediaStreamTrack | undefined
    let last = Date.now(),
      timer: ReturnType<typeof setInterval>
    const finish = () => {
      if (disposed) return
      disposed = true
      clearInterval(timer)
      peer?.close()
      video?.stop()
      mic?.stop()
      void post('stop', ++serial, {}, true).catch(() => {})
    }
    const fail = (message: string) => {
      if (disposed) return
      finish()
      setFault(message)
      setArmed(false)
    }
    const lost = () => fail('Lost the producer connection. Restart to retry.')
    function start() {
      const graph = p.mix.current
      if (!graph) return fail('Turn on the studio microphone first.')
      mic = graph.producerMic()
      if (frames) {
        video = p.canvas.current?.captureStream(2).getVideoTracks()[0]
        if (!video) return fail('Could not share the program picture.')
      }
      peer = startProducerPeer(mic.track, video, {
        async exchange(sdp) {
          if (disposed) throw Error()
          const { answer, problem } = await post('offer', seq, { sdp })
          if (!answer || disposed) {
            fail(problem || 'GPT-Live could not connect.')
            throw Error()
          }
          return answer
        },
        cue(cue) {
          if (!disposed)
            void post('cue', seq, cue)
              .then((r) => {
                if (!disposed && r.view) setView(r.view)
              })
              .catch(lost)
        },
        status(state) {
          if (disposed) return
          if (state === 'connected') void post('connected', seq).catch(lost)
          if (state === 'closed') {
            finish()
            retry((n) => n + 1)
          }
          if (state === 'error') lost()
        },
      })
    }
    async function sync() {
      if (disposed) return
      if (Date.now() - last > 4300) return lost()
      if (busy) return
      busy = true
      try {
        const a = current.current
        const data = await post('sync', seq, { enabled: true, safe: true, mic: true, screen: frames, agenda: a })
        if (disposed) return
        if (Date.now() - last > 4300) return lost()
        last = Date.now()
        if (data.waiting) {
          setView((v) => (v ? { ...v, cues: [], status: 'Waiting for stream' } : v))
          if (peer) {
            finish()
            retry((n) => n + 1)
          }
          return
        }
        if (!data.view?.active) return fail(data.view?.status || 'Producer stopped.')
        if (!peer) start()
        if (disposed || a !== current.current) return
        peer?.context(data.context)
        setView(data.view)
      } catch {
        lost()
      } finally {
        busy = false
      }
    }
    const leave = () => {
      finish()
      setArmed(false)
    }
    window.addEventListener('pagehide', leave)
    timer = setInterval(sync, 750)
    void sync()
    return () => {
      window.removeEventListener('pagehide', leave)
      finish()
    }
  }, [enabled, frames, p.mix, p.canvas, restart, id])
  function save(a: ProducerAgenda) {
    setAgenda(a)
    setNote('')
    setDraft(undefined)
    setView((v) => (v ? { ...v, cues: [] } : v))
    try {
      localStorage.setItem(id, JSON.stringify(a.topics))
    } catch {
      setNote('Storage unavailable. Agenda saved for this tab only.')
    }
  }
  function update(i: number, check: boolean) {
    const done = [...agenda.done]
    done[i] = check ? !done[i] : false
    let now = check ? agenda.current : i
    if (done[now] || now >= done.length) {
      now = done.findIndex((v, j) => j > i && !v)
      if (now < 0) now = done.indexOf(false)
    }
    save(cleanAgenda({ ...agenda, done, current: now }))
  }
  function commit() {
    const lines = (draft || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (lines.length > TOPIC_LIMIT || lines.some((s) => s.length > TOPIC_LENGTH)) {
      setNote('Use up to ' + TOPIC_LIMIT + ' topics, each ' + TOPIC_LENGTH + ' characters or shorter.')
      return
    }
    save(agendaFromText(lines.join('\n'), agenda))
  }
  function toggle() {
    setDemo(false)
    setFault('')
    setArmed(!armed)
  }
  const editing = draft !== undefined || !agenda.topics.length
  const cues = sample ? example : enabled ? view?.cues || [] : []
  const top = (sample || armed || fault) && safe && (
    <section className="ev-producer ep-top" aria-label="Private producer">
      <header>
        <b>{sample ? 'Sample cues' : 'Producer'}</b>
        <button onClick={sample ? () => setDemo(false) : armed ? toggle : () => setFault('')}>
          {sample || !armed ? 'Close' : 'Pause'}
        </button>
      </header>
      {!sample && (
        <div className="ep-muted" role="status">
          {fault || hold || view?.status || 'Connecting…'} · ${(view?.cost || 0).toFixed(2)} / ${PRODUCER_LIMIT}
        </div>
      )}
      <ul aria-live="polite">
        {cues.map((c) => (
          <li key={c.kind}>
            <b className={'ep-' + c.kind}>{labels[c.kind]}</b> {c.text}
          </li>
        ))}
      </ul>
    </section>
  )
  const panel = !safe ? (
    <div className="ev-producer">
      <b>Protect your private notes</b>
      <p>Move Evani Live outside the captured window or display before revealing your agenda and producer cues.</p>
      <button onClick={() => setAllow(p.share!)}>Studio is outside the capture</button>
    </div>
  ) : (
    <div className="ev-producer" aria-label="Private agenda">
      <header>
        <b>Agenda</b>
        <div className="ep-muted">
          {agenda.topics.length
            ? agenda.done.filter(Boolean).length + ' of ' + agenda.topics.length + ' done'
            : 'Only you'}
        </div>
      </header>
      {editing ? (
        <>
          <textarea
            rows={5}
            aria-label="One agenda topic per line"
            placeholder={'One topic per line\nShow the setup\nRun the challenge\nTake questions'}
            value={draft ?? ''}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="ep-actions">
            <button className="ep-primary" onClick={commit} disabled={!agenda.topics.length && !draft?.trim()}>
              Save agenda
            </button>
            {!!agenda.topics.length && (
              <button
                onClick={() => {
                  setDraft(undefined)
                  setNote('')
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <ol>
            {agenda.topics.map((topic, i) => (
              <li key={i} className={agenda.current === i ? 'ep-now' : ''}>
                <input
                  type="checkbox"
                  checked={agenda.done[i]}
                  aria-label={'Done · ' + topic}
                  onChange={() => update(i, true)}
                />
                <button aria-current={agenda.current === i ? 'step' : undefined} onClick={() => update(i, false)}>
                  {topic}
                </button>
                {agenda.current === i && <b>Now</b>}
              </li>
            ))}
          </ol>
          <div className="ep-actions">
            {agenda.current < agenda.topics.length ? (
              <button className="ep-primary" onClick={() => update(agenda.current, true)}>
                Done &amp; next
              </button>
            ) : (
              <button onClick={() => save(cleanAgenda({ topics: agenda.topics }))}>Reset progress</button>
            )}
            <button onClick={() => setDraft(agenda.topics.join('\n'))}>Edit</button>
          </div>
        </>
      )}
      {note && <p role="status">{note}</p>}
      <section className="ep-setup">
        <header>
          <b>GPT-Live 1.2</b>
          <div className="ep-muted">$20 limit</div>
        </header>
        <p>
          When live, share your mic audio, title, current and next topics, and recent chat with OpenAI. Cues stay in
          this panel.
        </p>
        <label>
          <input type="checkbox" checked={frames} onChange={(e) => setFrames(e.target.checked)} /> Include outgoing
          video
        </label>
        <p>About {frames ? '$12.60' : '$9.00'} for three hours. Pauses on mute and breaks.</p>
        {ready === false && <p role="status">Connect an OpenAI API key to start Producer.</p>}
        <div className="ep-actions">
          <button disabled={!ready && !armed} className="ep-primary" onClick={toggle}>
            {armed ? 'Pause' : p.onAir ? 'Start producer' : 'Enable for stream'}
          </button>
          {!p.onAir && !armed && (
            <button aria-pressed={sample} onClick={() => setDemo(!demo)}>
              {sample ? 'Hide sample' : 'Sample cues'}
            </button>
          )}
        </div>
        {!!p.share && <button onClick={() => setAllow('')}>Hide private panel</button>}
      </section>
    </div>
  )
  return { top, panel }
}
