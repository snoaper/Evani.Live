import { cleanAgenda, TOPIC_LENGTH, TOPIC_LIMIT, type ProducerAgenda } from '../src/shared/liveProducer'
import { agendaLink } from '../src/shared/agendaLinks'
import { unsafeScript } from '../src/shared/speakingProfile'
import { drawVideo } from './captureHealth'
import { timeKey } from './calendarDates'

export type Segment = { target: string; script: string; minutes?: number }
export type Row = Segment & { topic: string; link: string }

function validMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 720
}

// Add real elapsed minutes across clock changes. Compare local calendar dates
// separately so a 23-hour or 25-hour day still counts as a single rollover.
export function segmentTimes(rows: Segment[], start = ''): { labels: string[]; total: number } {
  const first = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(start) ? Date.parse(start) : NaN
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  const origin = day(new Date(first))
  const labels: string[] = []
  let total: number | undefined = 0
  for (const { minutes } of rows) {
    if (total !== undefined && Number.isFinite(first)) {
      const time = new Date(first + total * 60_000)
      const days = day(time) - origin
      labels.push(timeKey(time) + (days > 0 ? ' +' + days + 'd' : ''))
    } else labels.push('')
    total = total !== undefined && validMinutes(minutes) ? total + minutes : undefined
  }
  return { labels, total: total ?? 0 }
}

export function reorder<T>(rows: T[], from: number, to: number) {
  if (from === to || !rows[from] || !rows[to]) return rows
  const next = [...rows]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function lineupProblem(row: Row): string {
  if (!row.topic.trim() || row.topic.length > TOPIC_LENGTH || row.topic.includes('|') || unsafeScript(row.topic))
    return 'Enter a topic without a vertical bar or private keys.'
  if ((row.link.trim() || row.target === 'link') && (!agendaLink(row.link) || unsafeScript(row.link)))
    return 'Enter a valid HTTPS link without credentials.'
  if (row.minutes !== undefined && !validMinutes(row.minutes))
    return 'Enter 1 to 720 whole minutes or leave the duration blank.'
  if (row.script.length > 12000 || unsafeScript(row.script))
    return 'Check the script length and remove any private keys.'
  return ''
}

export function compileLineup(rows: Row[]) {
  if (!rows.length || rows.length > TOPIC_LIMIT) throw Error('Use 1 to ' + TOPIC_LIMIT + ' segments.')
  rows.forEach((row, i) => {
    const problem = lineupProblem(row)
    if (problem) throw Error('Segment ' + (i + 1) + ' · ' + problem)
  })
  return {
    agenda: cleanAgenda({
      topics: rows.map((r) => r.topic),
      links: rows.map((r) => r.link.trim()),
    }),
    segments: rows.map(({ script, target, minutes }) => ({
      script: script.trim(),
      target,
      ...(minutes !== undefined && { minutes }),
    })),
  }
}
export type Shot = {
  kind: 'camera' | 'screen'
  video: HTMLVideoElement
  name: string
  audio: string
}
type Screen = { id: string; name: string; video: HTMLVideoElement }
export type RunSources = {
  camera?: HTMLVideoElement
  screens: Screen[]
  stage: string
  ready: () => boolean
  matches: (track: MediaStreamTrack) => boolean | undefined
}

// Never infer which reconnected desktop to show from a title or a recycled ID.
export function readSegments(raw: string | null, agenda: ProducerAgenda): Segment[] {
  let rows: unknown
  try {
    const data = JSON.parse(raw || 'null')
    if (JSON.stringify([agenda.topics, agenda.links]) === JSON.stringify(data?.order)) rows = data.segments
  } catch {}
  return agenda.topics.map((_, i) => {
    const row = Array.isArray(rows) ? rows[i] : undefined
    const script =
      typeof row?.script === 'string' && row.script.length <= 12000 && !unsafeScript(row.script) ? row.script : ''
    const target =
      row?.target === 'choose' || row?.target === 'camera' || row?.target === 'studio'
        ? row.target
        : agenda.links?.[i]
          ? 'link'
          : 'studio'
    return { script, target, ...(validMinutes(row?.minutes) && { minutes: row.minutes }) }
  })
}

export function storeSegments(agenda: ProducerAgenda, rows: Segment[]) {
  return JSON.stringify({
    order: [agenda.topics, agenda.links],
    segments: rows.map(({ script, target, minutes }) => ({
      script,
      target: ['camera', 'link', 'studio'].includes(target) ? target : 'choose',
      ...(validMinutes(minutes) && { minutes }),
    })),
  })
}

export function advanceAgenda(agenda: ProducerAgenda) {
  const { current, topics, done } = agenda
  if (current >= topics.length) return agenda
  const covered = done.map((value, i) => value || current === i)
  const next = covered.findIndex((value, i) => !value && i > current)
  return cleanAgenda({ ...agenda, done: covered, current: next })
}

// Check the local tracks without navigating a page or starting a device.
export function checkSegments(rows: Row[], sources: RunSources) {
  const issues: string[] = []
  rows.forEach((row, i) => {
    try {
      const problem = lineupProblem(row)
      if (problem) throw Error(problem)
      segmentShot(row.target, sources)
    } catch (e) {
      issues.push(String(i + 1).padStart(2, '0') + ' · ' + (e as Error).message)
    }
  })
  return issues
}

function available(video: HTMLVideoElement | undefined) {
  return video && !video.paused && !video.ended && !!video.srcObject && drawVideo(video, () => {})
}

// A cut can only use an actual frame from the exact selected capture. A missing
// source holds the old segment, including its private script and Producer context.
export function segmentShot(target: string, sources: RunSources): Shot | undefined {
  if (target === 'studio') return
  if (target === 'camera') {
    if (!sources.camera || !available(sources.camera)) throw Error('Turn on your camera or choose Studio layout.')
    return {
      kind: 'camera',
      video: sources.camera,
      name: 'Camera only',
      audio: '',
    }
  }
  const link = target === 'link'
  if (link && !sources.ready()) throw Error('Open the show window in Show lineup first.')
  const source = sources.screens.find((item) => item.id === (link ? sources.stage : target))
  if (!source || !available(source.video))
    throw Error(
      link ? 'Choose the shared show window in Show lineup.' : 'Choose a working shared screen in Show lineup.',
    )
  if (link) {
    const stream = source.video.srcObject as MediaStream
    const track = stream.getVideoTracks()[0]
    if (!track || sources.matches(track) === false)
      throw Error('This is a different tab. Choose the Evani show window.')
  }
  return {
    kind: 'screen',
    video: source.video,
    name: link ? 'Show window' : source.name,
    audio: source.id,
  }
}
