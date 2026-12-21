import type { DirectorAction, DirectorCommand, DirectorMode, DirectorView } from './director'
import { agendaLink, parseAgendaLines } from './agendaLinks'
import { guidedActionOf, type GuidedAction, type GuidedView } from './guidedShow'
export type ProducerCue = { kind: 'check' | 'chat' | 'try'; text: string }
export interface ProducerAgenda {
  topics: string[]
  links?: string[] // private, same order as topics, blank if a topic has no link
  done: boolean[]
  current: number // zero-based, topics.length when finished
}
export type AgendaDesign = 'producer' | 'codex'
export interface ProducerView {
  agenda: ProducerAgenda
  guided?: GuidedView
  agendaTemplates?: { names: string[]; note: string; request?: number; ok?: boolean }
  agendaPage?: { style: AgendaDesign; visible: boolean; busy: boolean; note: string }
  director?: DirectorView
  enabled: boolean // user wants coaching
  active: boolean // actually monitoring
  listening?: boolean // an unblocked mic peer has finished connecting
  screen: boolean // user wants program frames
  screenAvailable?: boolean
  ready: boolean // key configured
  status: string
  cost: number // USD
  cues: ProducerCue[]
}
export type ProducerAction =
  | DirectorAction
  | GuidedAction
  | { type: 'agendaTemplate'; op: 'save' | 'replace' | 'use' | 'delete'; name: string; request: number }
  | { type: 'agenda'; agenda: ProducerAgenda }
  | { type: 'agendaPage'; visible: boolean; style?: AgendaDesign }
  | { type: 'saveAgenda'; style: AgendaDesign }
  | { type: 'enable'; on: boolean }
  | { type: 'screen'; on: boolean }

export const PRODUCER_LIMIT = 20
export const TOPIC_LIMIT = 30
export const TOPIC_LENGTH = 160

// Keep pasted URLs out of design briefs, Producer prompts and on-air labels.
export function agendaLabel(value: string, fallback: string) {
  return (
    value
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+|\b(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]\S*)?/gi, '')
      .replace(/\s+/gu, ' ')
      .trim() || fallback
  )
}

export function cleanAgenda(raw: unknown): ProducerAgenda {
  const x = (raw || {}) as Partial<ProducerAgenda>
  const topics: string[] = []
  const links: string[] = []
  const done: boolean[] = []
  if (Array.isArray(x.topics)) {
    x.topics.slice(0, TOPIC_LIMIT).forEach((value, i) => {
      if (typeof value !== 'string') return
      const topic = value.replace(/\s+/gu, ' ').trim().slice(0, TOPIC_LENGTH)
      if (!topic) return
      topics.push(topic)
      links.push(Array.isArray(x.links) ? agendaLink(x.links[i]) : '')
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
  return { topics, done, current, ...(links.some(Boolean) && { links }) }
}

export function agendaFromText(text: string, previous?: ProducerAgenda): ProducerAgenda {
  // Legacy playlists may also contain ordinary pipes. Preserve those titles,
  // without turning an invalid URL into something sent to the model.
  const a = cleanAgenda(
    parseAgendaLines(text) ?? {
      topics: text.split(/\r?\n/).map((s) => s.replace(/\s+\|\s+\S+:.*$/u, '')),
    },
  )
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
  if (x.type === 'guided') return guidedActionOf(x)
  if (x.type === 'agendaTemplate') {
    const { op, name, request } = x
    if (
      (op === 'save' || op === 'replace' || op === 'use' || op === 'delete') &&
      typeof name === 'string' && name.trim() && name.length <= 60 && !/[\p{Cc}\p{Cf}]/u.test(name) &&
      typeof request === 'number' && Number.isSafeInteger(request) && request > 0
    ) return { type: 'agendaTemplate', op, name: name.trim(), request }
    return null
  }
  if (x.type === 'director' && (x.mode === 'off' || x.mode === 'auto' || x.mode === 'voice'))
    return { type: 'director', mode: x.mode }
  if (
    x.type === 'directorSource' &&
    typeof x.id === 'string' &&
    x.id.trim() &&
    x.id.length <= 512 &&
    typeof x.on === 'boolean'
  )
    return { type: 'directorSource', id: x.id, on: x.on }
  if ((x.type === 'enable' || x.type === 'screen') && typeof x.on === 'boolean') return { type: x.type, on: x.on }
  if (x.type === 'agendaPage' && typeof x.visible === 'boolean') {
    if (x.style === undefined) return { type: 'agendaPage', visible: x.visible }
    if (x.style === 'producer' || x.style === 'codex') return { type: 'agendaPage', visible: x.visible, style: x.style }
  }
  if (x.type === 'saveAgenda' && (x.style === 'producer' || x.style === 'codex'))
    return { type: 'saveAgenda', style: x.style }
  if (x.type === 'agenda' && Array.isArray((x.agenda as ProducerAgenda)?.topics)) {
    const a = x.agenda as ProducerAgenda
    if (
      a.topics.length > TOPIC_LIMIT ||
      a.topics.some((s) => typeof s !== 'string' || !s.trim() || s.length > TOPIC_LENGTH) ||
      (a.links !== undefined &&
        (!Array.isArray(a.links) ||
          a.links.length !== a.topics.length ||
          a.links.some((s) => s !== '' && !agendaLink(s))))
    )
      return null
    return { type: 'agenda', agenda: cleanAgenda(a) }
  }
  return null
}

export interface PeerContext {
  director?: DirectorMode
  title: string
  topic: string
  next: string
  chat: { id: string; text: string }[]
}

export interface PeerCallbacks {
  hostSpeech?(text: string, boundary: boolean): void
  direct?(command: DirectorCommand): void
  agenda?(visible: boolean): void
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
