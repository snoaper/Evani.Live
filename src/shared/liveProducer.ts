export type ProducerCue = { kind: 'check' | 'chat' | 'try'; text: string }
export interface ProducerAgenda {
  topics: string[]
  done: boolean[]
  current: number // zero-based, topics.length when finished
}
export interface ProducerView {
  agenda: ProducerAgenda
  enabled: boolean // user wants coaching
  active: boolean // actually monitoring
  screen: boolean // user wants program frames
  screenAvailable?: boolean
  ready: boolean // key configured
  status: string
  cost: number // USD
  cues: ProducerCue[]
}
export type ProducerAction =
  { type: 'agenda'; agenda: ProducerAgenda } | { type: 'enable'; on: boolean } | { type: 'screen'; on: boolean }

export const PRODUCER_LIMIT = 20
export const TOPIC_LIMIT = 30
export const TOPIC_LENGTH = 160

export function cleanAgenda(raw: unknown): ProducerAgenda {
  const x = (raw || {}) as Partial<ProducerAgenda>
  const topics: string[] = []
  const done: boolean[] = []
  if (Array.isArray(x.topics)) {
    x.topics.slice(0, TOPIC_LIMIT).forEach((value, i) => {
      if (typeof value !== 'string') return
      const topic = value.replace(/\s+/gu, ' ').trim().slice(0, TOPIC_LENGTH)
      if (!topic) return
      topics.push(topic)
      done.push(Array.isArray(x.done) && x.done[i] === true)
    })
  }
  const i = x.current
  const first = done.indexOf(false)
  const current =
    typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < topics.length && !done[i]
      ? i
      : first === -1
        ? topics.length
        : first
  return { topics, done, current }
}

export function agendaFromText(text: string, previous?: ProducerAgenda): ProducerAgenda {
  const a = cleanAgenda({ topics: text.split(/\r?\n/).filter((s) => s.trim()) })
  if (!previous) return a
  const remaining = previous.topics.map((_, i) => i)
  a.topics.forEach((topic, i) => {
    const found = remaining.findIndex((n) => previous.topics[n] === topic)
    if (found < 0) return
    const [n] = remaining.splice(found, 1)
    a.done[i] = previous.done[n]
    if (n === previous.current) a.current = i
  })
  return cleanAgenda(a)
}

export function producerActionOf(raw: unknown): ProducerAction | null {
  if (!raw || typeof raw !== 'object') return null
  const x = raw as Record<string, unknown>
  if ((x.type === 'enable' || x.type === 'screen') && typeof x.on === 'boolean') return { type: x.type, on: x.on }
  if (x.type === 'agenda' && Array.isArray((x.agenda as ProducerAgenda)?.topics)) {
    const a = x.agenda as ProducerAgenda
    if (
      a.topics.length > TOPIC_LIMIT ||
      a.topics.some((s) => typeof s !== 'string' || !s.trim() || s.length > TOPIC_LENGTH)
    )
      return null
    return { type: 'agenda', agenda: cleanAgenda(a) }
  }
  return null
}

export interface PeerContext {
  title: string
  topic: string
  next: string
  chat: { id: string; text: string }[]
}

export interface PeerCallbacks {
  exchange: (sdp: string) => Promise<string>
  cue: (cue: ProducerCue) => void
  status: (state: 'connected' | 'closed' | 'error') => void
}
export interface ProducerPeer {
  context(data: PeerContext): void
  close(): void
}
export interface WindowsPeer extends ProducerPeer {
  audio(base64: string): void
  frame(dataURL: string): void
}
