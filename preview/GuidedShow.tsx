import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ProducerAgenda } from '../src/shared/liveProducer'
import {
  advanceAgenda,
  checkSegments,
  readSegments,
  segmentShot,
  storeSegments,
  type Segment,
  type Shot,
  type RunSources,
  type Row,
} from './showPlan'
import { createShowWindow } from './showWindow'
import { Lineup } from './Lineup'
import { isEvent, type BookingContext, type LineupOrigin, type ReturnToCalendar } from './lineupCalendar'
import { readPrivateLineup, savePrivateLineup, moveAgenda } from './planVoice'
import './lineup.css'

export type GuideHost = {
  booking: BookingContext
  program: RefObject<HTMLCanvasElement | null>
  portrait?: RefObject<HTMLCanvasElement | null>
  setupLocked: boolean
  sound: (id: string | undefined) => void
  shareWindow: () => Promise<string | undefined>
  background?: HTMLVideoElement
  channel: string
}
type Controls = GuideHost & {
  id: string
  agenda: ProducerAgenda
  save: (agenda: ProducerAgenda) => void
  mic: boolean
  screens: RunSources['screens']
  safe: boolean
  hold: string
  onAir: boolean
  directing: boolean
  beforeCut: () => void
  rewrite: (text: string) => Promise<string>
}
type Run = { key: string; index: number; away: boolean; shot?: Shot }
const storageId = (channel: string, id: string) => 'evani-lineup-v1:' + JSON.stringify([channel, id])
function readPlan(id: string, agenda: ProducerAgenda) {
  try {
    return readSegments(localStorage.getItem(id), agenda)
  } catch {
    return readSegments(null, agenda)
  }
}
export function useGuidedShow(p: Controls) {
  const { agenda } = p
  const storage = storageId(p.channel, p.id)
  // Keep the host's exact screen choices for this tab only, never on disk.
  const approved = useRef(new Map<string, { shape: string; targets: string[] }>())
  function restore(id: string, a: ProducerAgenda, segments: Segment[]) {
    const saved = approved.current.get(id)
    if (!saved || saved.shape !== JSON.stringify([a.topics, a.links])) return segments
    return segments.map((r, i) =>
      r.target === 'choose' && p.screens.some((s) => s.id === saved.targets[i])
        ? { ...r, target: saved.targets[i] }
        : r,
    )
  }
  const key = JSON.stringify([storage, agenda.topics, agenda.links])
  const [stored, setStored] = useState(() => ({
    key,
    rows: readPlan(storage, agenda),
  }))
  const rows = stored.key === key ? stored.rows : restore(storage, agenda, readPlan(storage, agenda))
  const [editing, edit] = useState<{ origin?: LineupOrigin; rows: Row[] }>()
  const origin = editing?.origin
  const [window] = useState(createShowWindow)
  const [stage, bind] = useState('')
  const [message, note] = useState('')
  const [run, setRun] = useState<Run>()
  const [hidden, hide] = useState(false)
  const index = agenda.current
  const active = run?.key === key && run.index === index ? run : undefined
  const done = index >= rows.length
  const next = advanceAgenda(agenda).current
  const sources: RunSources = {
    camera: p.background,
    screens: p.screens,
    stage,
    ready: window.ready,
    matches: window.matches,
  }
  const lastAir = useRef(p.onAir)
  const lastKey = useRef(key)
  const practiceStart = useRef<ProducerAgenda | undefined>(undefined)
  const [rehearsal, preview] = useState<Shot>()
  const stamp = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (lastKey.current !== key || lastAir.current !== p.onAir) {
      if (p.onAir && !lastAir.current && lastKey.current === key && practiceStart.current) p.save(practiceStart.current)
      practiceStart.current = undefined
      lastKey.current = key
      lastAir.current = p.onAir
      setRun(undefined)
      edit(undefined)
      note('')
      if (stored.key !== key) setStored({ key, rows })
    } else if (run && !active) setRun(undefined)
  }, [key, index, p.onAir])
  useLayoutEffect(() => {
    if (p.setupLocked || !p.safe) edit(undefined)
    if (!p.safe) setRun(undefined)
  }, [p.safe, p.setupLocked])
  useLayoutEffect(() => {
    bind('')
    approved.current.clear()
    return () => window.close()
  }, [window, p.channel])
  // A stopped share must never fall back to another window or a different
  // camera. Keep the shot selected (the compositor clears missing frames).
  const shot = active?.shot
  useLayoutEffect(() => {
    p.sound(shot?.audio)
    return () => p.sound(undefined)
  }, [shot?.audio, p.sound])
  useLayoutEffect(() => {
    if (!active?.shot || active.away) return
    const check = () => {
      try {
        const selected = segmentShot(rows[index].target, sources)
        if (selected?.video !== active.shot?.video)
          throw Error('The selected source changed. Check it before resuming.')
      } catch (e) {
        setRun({ ...active, away: true })
        note((e as Error).message)
      }
    }
    check()
    const timer = setInterval(check, 800)
    return () => clearInterval(timer)
  }, [active, p.screens, p.background, stage])
  function persist(a: ProducerAgenda, segments: Segment[]) {
    approved.current.set(storage, {
      shape: JSON.stringify([a.topics, a.links]),
      targets: segments.map((r) => r.target),
    })
    setStored({
      key: JSON.stringify([storage, a.topics, a.links]),
      rows: segments,
    })
    try {
      localStorage.setItem(storage, storeSegments(a, segments))
    } catch {
      note('Storage unavailable. Scripts will last for this tab only.')
    }
  }
  function stop() {
    setRun(undefined)
    note('')
  }
  function go(next = false) {
    // A double-click on Start or Next should never skip a segment.
    const now = performance.now()
    if (stamp.current !== undefined && now - stamp.current < 380) return
    if (!p.safe || p.hold) return note(p.hold || 'Check display privacy.')
    if (p.directing) return note('Turn Director off before using the lineup.')
    const a = next ? advanceAgenda(agenda) : agenda
    const i = a.current
    if (i === rows.length) {
      stop()
      p.save(a)
      return
    }
    try {
      const row = rows[i]
      const nextShot = segmentShot(row.target, sources)
      if (row.target === 'link') window.show(a.links![i])
      p.beforeCut()
      if (!p.onAir && !practiceStart.current) practiceStart.current = agenda
      stamp.current = now
      if (next) p.save(a)
      setRun({ index: i, key, away: false, shot: nextShot })
      hide(false)
      note('')
    } catch (e) {
      note('Segment ' + (i + 1) + ' · ' + (e as Error).message + ' Your place is unchanged.')
    }
  }
  function manual() {
    if (active) setRun({ ...active, away: true, shot: undefined })
  }
  function preflight() {
    if (!rows.length || !p.safe) return ''
    const items = rows.map((r, i) => ({ ...r, topic: agenda.topics[i], link: agenda.links?.[i] || '' }))
    const issues = checkSegments(items, sources)
    if (issues.length)
      return 'Lineup · ' + issues[0] + (issues.length > 1 ? ' Check ' + (issues.length - 1) + ' more.' : '')
    return (
      'Lineup · ' +
      rows.length +
      ' checked.' +
      (rows.some((r) => r.target === 'link') ? ' Verify game playback in rehearsal.' : '')
    )
  }
  const segment = active ? rows[index] : undefined
  function openLineup(from?: LineupOrigin) {
    if (!p.safe || p.setupLocked || active) return
    p.beforeCut()
    edit({ origin: from, rows: initialRows(from) })
  }
  function initialRows(origin?: LineupOrigin) {
    if (!origin || (isEvent(origin.item) && origin.item.id === p.booking.selected?.id))
      return rows.map((r, i) => ({ ...r, topic: agenda.topics[i], link: agenda.links?.[i] || '' }))
    const { item } = origin
    if (!item) return []
    const channel = isEvent(item) ? p.channel : ''
    const data = readPrivateLineup(item.id, channel)
    const id = storageId(channel, 'evani-agenda-v1:' + item.id)
    return restore(id, data.agenda, data.segments).map((r, i) => ({
      ...r,
      topic: data.agenda.topics[i],
      link: data.agenda.links?.[i] || '',
    }))
  }
  function savePlan(a: ProducerAgenda, segments: Segment[], result?: ReturnToCalendar) {
    stop()
    practiceStart.current = undefined
    if (!result) {
      persist(a, segments)
      p.save(a)
    } else {
      const { item } = result
      const channel = isEvent(item) ? p.channel : ''
      const id = storageId(channel, 'evani-agenda-v1:' + item.id)
      let message = result.message
      try {
        savePrivateLineup(item.id, channel, a, segments)
        approved.current.set(id, { shape: JSON.stringify([a.topics, a.links]), targets: segments.map((r) => r.target) })
        if (origin?.item && !isEvent(origin.item) && isEvent(item)) moveAgenda(origin.item.id)
      } catch {
        message = 'Calendar entry retained. Check the private lineup. Browser storage could not be updated.'
      }
      if (id === storage) {
        persist(a, segments)
        p.save(a)
      }
      p.booking.finish({ item, message })
    }
    edit(undefined)
  }
  const reader = segment?.script
    ? {
        identity: 'lineup:' + key + ':' + index,
        initial: segment.script,
        guided: {
          paused: !!active?.away || hidden || !!p.hold || !p.safe,
          autoPlay: true,
          title: agenda.topics[index],
        },
        onSave: (script: string) =>
          persist(
            agenda,
            rows.map((r, i) => (i === index ? { ...r, script } : r)),
          ),
        onClose: () => hide(true),
      }
    : undefined
  const controls = (
    <section className="el-guide" aria-label="Guided show">
      {!active && !p.setupLocked && (
        <button className="el-open" onClick={() => openLineup()}>
          Show lineup
        </button>
      )}
      {!active && !done && (
        <button className="ep-primary" onClick={() => go()}>
          {p.onAir ? 'Start lineup' : 'Try lineup'}
        </button>
      )}
      {active && (
        <>
          <strong>
            {active.away ? 'Off script' : 'Now'} · {index + 1} of {rows.length}
          </strong>
          <div>{agenda.topics[index]}</div>
          <div className="ep-actions">
            <button className="ep-primary" onClick={() => go(true)}>
              {next === rows.length ? 'Finish' : 'Next'}
            </button>
            {active.away ? (
              <button onClick={() => go()}>Resume</button>
            ) : (
              <button onClick={() => setRun({ ...active, away: true })}>Step away</button>
            )}
            <button onClick={stop}>Stop guide</button>
          </div>
          {next < rows.length && <p>Up next · {agenda.topics[next]}</p>}
        </>
      )}
      {!!message && <p role="status">{message}</p>}
    </section>
  )
  const editor = editing && !p.setupLocked && p.safe && (
    <Lineup
      booking={p.booking}
      origin={origin}
      initial={editing.rows}
      sources={sources}
      showWindow={window}
      bind={bind}
      shareWindow={p.shareWindow}
      program={p.program}
      portrait={p.portrait}
      mic={p.mic}
      preview={preview}
      rewrite={p.rewrite}
      cancel={() => edit(undefined)}
      save={savePlan}
    />
  )
  return {
    controls,
    editor,
    openLineup: p.safe && !p.setupLocked && !active ? openLineup : undefined,
    preflight,
    manual,
    shot: editing && !p.setupLocked && p.safe ? rehearsal : shot,
    active: !!active,
    stop,
    reader,
    toggle: () => hide(!hidden),
    visible: !!reader && !reader.guided.paused,
  }
}
