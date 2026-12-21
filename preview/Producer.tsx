import { Teleprompter, type ReaderInput } from '../src/renderer/src/components/Teleprompter'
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
import { studioRewrite } from './speakingClient'
import type { createMix } from './audio'
import { useDirector, producerPicture, type StudioInputs } from './Director'
import { useAgendaPage } from './AgendaPage'
import { TemplatePicker } from './AgendaTemplates'
import { useGuidedShow, type GuideHost } from './GuidedShow'
import { parseAgendaLines } from '../src/shared/agendaLinks'
import './producer.css'

type Inputs = StudioInputs &
  GuideHost & {
    title?: string
    accountRevision?: string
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
  {
    kind: 'check',
    text: 'Chris, mention that you matched the volume on both mics. The louder one can sound better just because it’s louder.',
  },
  {
    kind: 'chat',
    text: 'Chat wants to hear the room noise. Go quiet for five seconds on each mic so they can compare.',
  },
  { kind: 'try', text: 'Let chat vote A or B before you reveal the prices. Then ask who’s sticking with the $39 mic.' },
]

function readPlan(id: string): ProducerAgenda {
  try {
    const topics = JSON.parse(localStorage.getItem(id) || '[]')
    const saved = JSON.parse(localStorage.getItem(id + ':links') || 'null')
    return cleanAgenda({
      topics,
      links: JSON.stringify(saved?.topics) === JSON.stringify(topics) ? saved.links : undefined,
    })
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
  const [reading, setReading] = useState(false)
  const reader = useRef<ReaderInput | null>(null)
  const [connected, setConnected] = useState(false)
  const [demo, setDemo] = useState(false)
  const [size, setSize] = useState(() => {
    try {
      const px = Number(localStorage.getItem('evani-cue-size'))
      if ([22, 28, 36].includes(px)) return px
    } catch {}
    return 28
  })
  function resize(px: number) {
    setSize(px)
    try {
      localStorage.setItem('evani-cue-size', String(px))
    } catch {}
  }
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
    setReading(false)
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
      setAgenda((a) => cleanAgenda({ topics: a.topics, links: a.links }))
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
    window.addEventListener('evani-key-changed', refresh)
    const timer = ready ? undefined : setInterval(refresh, 10000)
    return () => {
      active = false
      window.removeEventListener('evani-key-changed', refresh)
      clearInterval(timer)
    }
  }, [ready])
  const enabled = armed && !hold
  const page = useAgendaPage({
    agenda,
    links: agenda.links ?? [],
    title: p.title || 'Today’s agenda',
    accountRevision: p.accountRevision,
    safe,
    identity: id,
    live: enabled,
  })
  const director = useDirector({
    camera: p.camera,
    screens: p.screens,
    active: enabled,
    safe,
    identity: id,
    frames,
    hold: !!hold && p.live,
    onAir: p.onAir,
    hideAgenda: page.hide,
    showing: !!page.poster,
  })
  const controls = useRef({ director, page, enabled })
  controls.current = { director, page, enabled }
  useEffect(() => {
    if (!enabled) return
    // A resumed or renegotiated peer must never show the previous peer's cues.
    setView((v) => (v ? { ...v, cues: [], status: 'Connecting…' } : v))
    const seq = ++serial
    let disposed = false,
      busy = false,
      peer: ProducerPeer | undefined
    let mic: ReturnType<ReturnType<typeof createMix>['producerMic']> | undefined
    let video: ReturnType<typeof producerPicture> | undefined
    let last = Date.now(),
      timer: ReturnType<typeof setInterval>
    const finish = () => {
      if (disposed) return
      disposed = true
      setConnected(false)
      clearInterval(timer)
      peer?.close()
      video?.stop()
      mic?.stop()
      void post('stop', ++serial, {}, true).catch(() => {})
    }
    const fail = (message: string) => {
      if (disposed) return
      finish()
      controls.current.director.off()
      controls.current.page.hide()
      setFault(message)
      setArmed(false)
    }
    const lost = () => fail('Lost the producer connection. Restart to retry.')
    function start() {
      const graph = p.mix.current
      if (!graph) return fail('Turn on the studio microphone first.')
      mic = graph.producerMic()
      if (frames) {
        if (!p.canvas.current) return fail('Could not share the program picture.')
        video = producerPicture(p.canvas.current, () => controls.current.director.pictures())
      }
      peer = startProducerPeer(mic.track, video?.track, {
        hostSpeech(text, boundary) {
          if (!disposed && controls.current.enabled) reader.current?.(text, boundary)
        },
        direct(command) {
          if (!disposed && controls.current.enabled) controls.current.director.direct(command)
        },
        agenda(visible) {
          if (!disposed && controls.current.enabled) controls.current.page.voice(visible)
        },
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
          if (state === 'connected') {
            setConnected(true)
            void post('connected', seq).catch(lost)
          }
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
        const data = await post('sync', seq, {
          enabled: true,
          safe: true,
          mic: true,
          screen: frames,
          director: controls.current.director.mode,
          agenda: { topics: a.topics, current: a.current, done: a.done },
        })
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
        peer?.context({ ...data.context, director: controls.current.director.mode })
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
      if (a.links) localStorage.setItem(id + ':links', JSON.stringify({ topics: a.topics, links: a.links }))
      else localStorage.removeItem(id + ':links')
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
    const parsed = parseAgendaLines(draft || '')
    if (!parsed) return setNote('Use a title followed by | and a valid https:// link.')
    const lines = parsed.topics
    if (lines.length > TOPIC_LIMIT || lines.some((s) => s.length > TOPIC_LENGTH)) {
      setNote('Use up to ' + TOPIC_LIMIT + ' topics, each ' + TOPIC_LENGTH + ' characters or shorter.')
      return
    }
    save(agendaFromText(draft || '', agenda))
  }
  function toggle() {
    setDemo(false)
    setFault('')
    if (armed) {
      director.off()
      page.hide()
    }
    setArmed(!armed)
  }
  const editing = draft !== undefined || !agenda.topics.length
  const guide = useGuidedShow({
    ...p,
    id,
    agenda,
    save,
    safe,
    screens: p.screens || [],
    directing: director.mode !== 'off',
    beforeCut: () => {
      setReading(false)
      director.manual()
    },
    rewrite: (text) => studioRewrite(text, p.accountRevision),
  })
  const toggleReader = () => (guide.reader ? guide.toggle() : setReading(!reading))
  const readerOpen = guide.reader ? guide.visible : reading
  const cues = sample ? example : enabled ? view?.cues || [] : []
  const top = (sample || armed || fault) && safe && (
    <section className="ev-producer ep-top" aria-label="Private producer">
      <header>
        <b>{sample ? 'Sample cues' : 'Producer'}</b>
        <span className="ep-private">Only you</span>
        {!sample && (
          <span role="status">
            {fault || hold || view?.status || 'Connecting…'} · ${(view?.cost || 0).toFixed(2)} / ${PRODUCER_LIMIT}
          </span>
        )}
        {!sample && armed && director.status}
        <button aria-pressed={readerOpen} onClick={toggleReader}>
          Teleprompter
        </button>
        <div className="ep-size" role="group" aria-label="Prompt size">
          {[22, 28, 36].map((px) => (
            <button key={px} aria-pressed={px === size} aria-label={px + ' pixel prompts'} onClick={() => resize(px)}>
              {px}
            </button>
          ))}
        </div>
        <button onClick={sample ? () => setDemo(false) : armed ? toggle : () => setFault('')}>
          {sample || !armed ? 'Close' : 'Pause'}
        </button>
      </header>
      <ul aria-live="polite" style={{ fontSize: size }}>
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
        <button aria-pressed={readerOpen} onClick={toggleReader}>
          Teleprompter
        </button>
        <div className="ep-muted">
          {agenda.topics.length
            ? agenda.done.filter(Boolean).length + ' of ' + agenda.topics.length + ' done'
            : 'Only you'}
        </div>
      </header>
      {draft === undefined && guide.controls}
      {!guide.active && (!editing || (!agenda.topics.length && !draft?.trim())) && (
        <TemplatePicker
          key={id}
          agenda={agenda}
          onLoad={(next) => {
            page.resetVoice()
            save(next)
          }}
        />
      )}
      {guide.active ? null : editing ? (
        <>
          <p>One topic per line. Add a private link with “Topic | https://example.com”.</p>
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
              <button onClick={() => save(cleanAgenda({ topics: agenda.topics, links: agenda.links }))}>
                Reset progress
              </button>
            )}
            <button
              onClick={() =>
                setDraft(agenda.topics.map((t, i) => (agenda.links?.[i] ? t + ' | ' + agenda.links[i] : t)).join('\n'))
              }
            >
              Edit
            </button>
          </div>
        </>
      )}
      {note && <p role="status">{note}</p>}
      {!editing && page.panel}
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
        {!guide.active && director.panel}
        {ready === false && <p role="status">Add an OpenAI API key in Computer settings to start Producer.</p>}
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
  return {
    top: (
      <>
        {top}
        {safe && (guide.reader || reading) && (
          <Teleprompter
            key={id}
            identity={id}
            host={reader}
            listening={enabled && connected}
            rewrite={(text) => studioRewrite(text, p.accountRevision)}
            account={p.accountRevision}
            waiting={!armed ? 'Enable Producer to follow your voice' : hold || 'Connecting to Producer…'}
            onClose={() => setReading(false)}
            {...guide.reader}
          />
        )}
        {page.overlay}
        {guide.editor}
      </>
    ),
    panel,
    shot: guide.shot ?? director.shot,
    shotName: guide.shot?.name || director.name,
    guided: !!guide.shot,
    preflight: guide.preflight,
    openLineup: guide.openLineup,
    manual: () => {
      guide.manual()
      director.manual()
    },
    poster: page.poster,
  }
}
