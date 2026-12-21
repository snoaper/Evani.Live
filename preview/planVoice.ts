import { studioHeaders } from './windowId'
import type { PlannerRequestFn } from '../src/shared/plannerIPC'
import { cleanAgenda, type ProducerAgenda } from '../src/shared/liveProducer'
import { readSegments, storeSegments, type Segment } from './showPlan'

export const planVoice: PlannerRequestFn = async (command) => {
  const response = await fetch('/producer/plan', {
    method: 'POST',
    headers: studioHeaders,
    body: JSON.stringify(command),
    keepalive: command.type === 'stop',
    signal: AbortSignal.timeout(command.type === 'offer' ? 20000 : 4000),
  })
  if (!response.ok) throw Error('Could not reach the studio.')
  return response.json()
}

// Match Producer and GuidedShow. Drafts are local to the Mac and use the
// empty channel until the calendar returns a specific YouTube event ID.
function keys(id: string, channel: string) {
  const topics = 'evani-agenda-v1:' + id
  const links = topics + ':links'
  const lineup = 'evani-lineup-v1:' + JSON.stringify([channel, topics])
  return { topics, links, lineup }
}

function stored(id: string, channel: string) {
  const key = keys(id, channel)
  const topics = JSON.parse(localStorage.getItem(key.topics) ?? '[]')
  if (!Array.isArray(topics)) throw Error('Could not read the saved agenda.')
  const saved = JSON.parse(localStorage.getItem(key.links) ?? 'null')
  const agenda = cleanAgenda({
    topics,
    links: JSON.stringify(saved?.topics) === JSON.stringify(topics) ? saved.links : undefined,
  })
  return { agenda, segments: readSegments(localStorage.getItem(key.lineup), agenda) }
}

export function readPrivateLineup(id: string, channel: string): { agenda: ProducerAgenda; segments: Segment[] } {
  try {
    return stored(id, channel)
  } catch {
    return { agenda: cleanAgenda({}), segments: [] }
  }
}

// localStorage has no multi-key transaction. Take all snapshots first and
// roll back completed writes in reverse order if storage becomes full.
function commit(entries: [string, string | null][]) {
  const changes = entries
    .map(([key, next]) => ({ key, next, prior: localStorage.getItem(key) }))
    .filter(({ next, prior }) => next !== prior)
  function write(key: string, value: string | null) {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  }
  let written = 0
  try {
    for (const { key, next } of changes) {
      write(key, next)
      written++
    }
  } catch (error) {
    for (const { key, prior } of changes.slice(0, written).reverse()) {
      try {
        write(key, prior)
      } catch {
        // A browser may disable access altogether. Still restore other keys.
      }
    }
    throw error
  }
}

export function savePrivateLineup(id: string, channel: string, input: ProducerAgenda, segments: Segment[]): void {
  const key = keys(id, channel)
  const agenda = cleanAgenda(input)
  const { topics, links } = agenda
  if (topics.length !== input.topics.length || topics.length !== segments.length)
    throw Error('Check that each segment has a topic.')
  // storeSegments strips local screen IDs, so a new session requires the
  // user to choose its captured screen again. Validate scripts before saving.
  const lineup = storeSegments(agenda, segments)
  if (readSegments(lineup, agenda).some((row, i) => row.script !== segments[i].script))
    throw Error('Check the script length and remove any private keys.')
  commit([
    [key.lineup, topics.length ? lineup : null],
    [key.links, links ? JSON.stringify({ topics, links }) : null],
    [key.topics, JSON.stringify(topics)],
  ])
}

export function agendaText(id: string) {
  try {
    const topics = JSON.parse(localStorage.getItem(keys(id, '').topics) || '[]')
    return Array.isArray(topics) ? topics.join('\n') : ''
  } catch {
    return ''
  }
}
export function storeAgenda(id: string, topics: string[]) {
  const previous = stored(id, '')
  const next = cleanAgenda({ topics })
  if (JSON.stringify(previous.agenda.topics) === JSON.stringify(next.topics)) return
  // Match repeated topic names by occurrence. Never attach a removed topic's
  // script, game or shot to a new topic that happens to occupy its old slot.
  const remaining = previous.agenda.topics.map((_, i) => i)
  const matches = next.topics.map((topic) => {
    const at = remaining.findIndex((i) => previous.agenda.topics[i] === topic)
    return at < 0 ? -1 : remaining.splice(at, 1)[0]
  })
  const agenda = cleanAgenda({ topics: next.topics, links: matches.map((i) => previous.agenda.links?.[i] ?? '') })
  const defaults = readSegments(null, agenda)
  savePrivateLineup(
    id,
    '',
    agenda,
    matches.map((i, j) => previous.segments[i] ?? defaults[j]),
  )
}

export function moveAgenda(id: string, eventId?: string, channel = '') {
  if (id === eventId) return
  const before = keys(id, '')
  if (eventId) {
    if (localStorage.getItem(before.topics) === null) return
    const { agenda, segments } = stored(id, '')
    savePrivateLineup(eventId, channel, agenda, segments)
  }
  // Delete only after the destination is complete. A failed cleanup still
  // leaves a recoverable event copy and never removes another channel's data.
  commit([
    [before.lineup, null],
    [before.links, null],
    [before.topics, null],
  ])
}
