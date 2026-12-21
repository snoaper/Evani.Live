import { agendaLink } from './agendaLinks'
import { TOPIC_LENGTH, TOPIC_LIMIT } from './liveProducer'
import { TITLE_MAX, DESCRIPTION_MAX_BYTES } from './liveStream'
import { unsafeScript } from './speakingProfile'
import { LINEUP_MINUTES_LIMIT, LINEUP_SCRIPT_LIMIT } from './windowsLineup'

export type LineupBrief = {
  title: string
  description: string
  notes: string
  start?: string
  timezone?: string
  selected?: number // one-based position in this editor snapshot
  segments: {
    topic: string
    minutes?: number
    link?: string
    script?: string
    shot?: 'camera' | 'studio' | 'link' | 'screen' | 'keep'
  }[]
}
export const LINEUP_BRIEF_BYTES = 96 * 1024
export const LINEUP_BRIEF_TOO_LARGE =
  'Keep the lineup, scripts and conversation within 96 KB. Shorten them and try again.'
export type LineupProposal = {
  title: string
  description: string
  segments: { topic: string; minutes: number; script: string; link: string; shot: 'studio' | 'camera' | 'link' }[]
}
export type BuildLineup = (input: LineupBrief) => Promise<LineupProposal>

// The editor can share local timing and shot intentions as context. Never
// accept source identifiers, permissions, scheduling or broadcast commands.
function fields(raw: unknown, allowed: string[], label: string) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(raw)) ||
    Object.keys(raw).some((key) => !allowed.includes(key))
  )
    throw Error(label + ' contains unexpected fields.')
  return raw as Record<string, unknown>
}

function privateText(value: string) {
  return (
    unsafeScript(value) ||
    /\b(?:api[ _-]?key|stream[ _-]?key|access[ _-]?token|password|passphrase|client[ _-]?secret|authorization)\s*(?:is\s+|[:=]\s*)\S+|\b(?:sk-[\w-]{12,}|github_pat_[\w-]{16,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)\b/i.test(
      value,
    )
  )
}

function plain(raw: unknown, label: string, singleLine = false) {
  if (typeof raw !== 'string') throw Error(label + ' must be text.')
  if (raw.length > 80_000 || privateText(raw))
    throw Error('Check the length of ' + label + ' and remove any credentials or hidden characters.')
  return raw.replace(singleLine ? /\s+/gu : /\r\n?/g, singleLine ? ' ' : '\n').trim()
}

// Syntactic screening only. Never fetch, resolve or open a model suggestion.
// Keep public DNS names, without IP literals, private hosts or custom ports.
const privateHost =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|private|corp|arpa|onion|invalid|test|localhost\.run|localtest\.me|lvh\.me|nip\.io|sslip\.io)$/
const signed =
  /[?#&;](?:[^?#&;=]*(?:token|secret|signature|session|credential|password|auth|api[-_]?key)[^?#&;=]*|jwt|sig|key|pwd|code|state|sid)=|\/(?:token|secret|password|session|api[-_]?key)[/=:]/i
const scheme = /\b(?:[a-z][a-z\d+.-]{0,20}:\/\/|(?:https?|javascript|file|vbscript|mailto|blob|data):\S|www\.)/i
function publicLink(raw: unknown, label: string) {
  if (typeof raw === 'string' && !raw.trim()) return ''
  const link = agendaLink(raw)
  if (link) {
    const url = new URL(link)
    const dns = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/.test(url.hostname)
    if (dns && !url.port && !privateHost.test(url.hostname)) {
      // Check escaped keys and nested destinations before accepting a link.
      let path = link.slice(link.indexOf('://') + 3)
      for (let depth = 0; depth <= 2; depth++) {
        if (
          privateText(path) ||
          signed.test(path) ||
          scheme.test(path.replace(/^www\./i, '')) ||
          /[<>\\\p{Cc}\p{Cf}]|\/\//u.test(path)
        )
          break
        if (!/%[\da-f]{2}/i.test(path)) return link
        try {
          path = decodeURIComponent(path)
        } catch {
          break
        }
      }
    }
  }
  throw Error(label + ' must be a public HTTPS link without sign-in details, tokens or local addresses.')
}

function publicCopy(text: string, label: string) {
  if (scheme.test(text) || /\b(?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}[/?#]|\b[\w.+-]{1,64}@[\w.-]+\./i.test(text))
    throw Error('Keep URLs and email addresses out of ' + label + '. Use a segment link instead.')
  if (/[<>]|`|\*\*|__|\]\(|^\s*(?:#{1,6}|[-*])\s+/m.test(text))
    throw Error('Use plain text without markup in ' + label + '.')
}

function listing(input: Record<string, unknown>, proposal: boolean) {
  const title = plain(input.title, 'title', true)
  const description = plain(input.description, 'description')
  if ([...title].length > TITLE_MAX) throw Error('Use up to 100 characters for the title.')
  if (new TextEncoder().encode(description).length > DESCRIPTION_MAX_BYTES)
    throw Error('Use up to 5,000 UTF-8 bytes for the description.')
  if (proposal) {
    if (!/[\p{L}\p{N}]/u.test(title) || !/[\p{L}\p{N}]/u.test(description))
      throw Error('Producer must supply a title and a public description.')
    publicCopy(title, 'the title')
    publicCopy(description, 'the description')
  } else {
    if (/[<>]/.test(title + description)) throw Error('Remove angle brackets from the title and description.')
    checkReferences(title + '\n' + description)
  }
  return { title, description }
}

function checkReferences(text: string) {
  for (const word of text.split(/\s+/u)) {
    if (scheme.test(word) || /^[("'“‘]*\/\//u.test(word))
      publicLink(word.replace(/^[("'“‘]+|[)"'”’.,!]+$/gu, ''), 'A reference in your brief')
  }
}

// Editors use these projections to keep unsafe fields out of a conversation.
// The process accepting a complete brief independently validates every field.
export function safeLineupText(text: string): string {
  if (typeof text !== 'string' || privateText(text)) return ''
  try {
    checkReferences(text)
    return text
  } catch {
    return ''
  }
}

export function safeLineupLink(link: string): string {
  try {
    return publicLink(link, 'Segment link')
  } catch {
    return ''
  }
}

function topicOf(value: unknown, label: string) {
  const topic = plain(value, label + ' topic', true)
  if (!/[\p{L}\p{N}]/u.test(topic) || topic.length > TOPIC_LENGTH || topic.includes('|'))
    throw Error(label + ' needs a topic of up to ' + TOPIC_LENGTH + ' characters without a vertical bar.')
  publicCopy(topic, label + ' topic')
  return topic
}
function duration(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > LINEUP_MINUTES_LIMIT)
    throw Error(label + ' needs 1 to 720 whole minutes.')
  return value
}

function timing(input: Record<string, unknown>, count: number) {
  const { start, timezone, selected } = input
  // Validate wall-clock fields without converting to the machine's time zone.
  if (start !== undefined) {
    if (typeof start !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d$/.test(start))
      throw Error('Use a local start date and time in YYYY-MM-DDTHH:mm format.')
    const date = new Date(start + ':00Z')
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== start)
      throw Error('Check the local start date and time.')
  }
  if (timezone !== undefined) {
    if (typeof timezone !== 'string' || !/^[A-Za-z][A-Za-z_0-9+/-]{0,99}$/.test(timezone))
      throw Error('Check the time zone.')
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone })
    } catch {
      throw Error('Check the time zone.')
    }
  }
  if (
    selected !== undefined &&
    (typeof selected !== 'number' || !Number.isInteger(selected) || selected < 1 || selected > count)
  )
    throw Error('Choose a segment in the current lineup.')
  return {
    ...(start !== undefined && { start }),
    ...(timezone !== undefined && { timezone }),
    ...(selected !== undefined && { selected }),
  }
}

export function cleanLineupBrief(raw: unknown): LineupBrief {
  const input = fields(raw, ['title', 'description', 'notes', 'segments', 'start', 'timezone', 'selected'], 'The brief')
  const { title, description } = listing(input, false)
  const notes = plain(input.notes, 'notes')
  if (notes.length > 40_000) throw Error('Keep the conversation and notes within 40,000 characters.')
  checkReferences(notes)
  if (!Array.isArray(input.segments) || input.segments.length > TOPIC_LIMIT)
    throw Error('Use up to ' + TOPIC_LIMIT + ' topics in the brief.')
  const segments = Array.from(input.segments, (value, i): LineupBrief['segments'][number] => {
    const label = 'Segment ' + (i + 1)
    const row = fields(value, ['topic', 'minutes', 'link', 'script', 'shot'], label)
    const { script, shot } = row
    if (script !== undefined) {
      if (typeof script !== 'string' || script.length > LINEUP_SCRIPT_LIMIT)
        throw Error(label + ' needs a script of up to 12,000 characters.')
      if (privateText(script)) throw Error('Remove credentials or hidden characters from the script in ' + label + '.')
      checkReferences(script)
    }
    if (
      shot !== undefined &&
      shot !== 'studio' &&
      shot !== 'camera' &&
      shot !== 'link' &&
      shot !== 'screen' &&
      shot !== 'keep'
    )
      throw Error(label + ' has an unknown shot.')
    const link = row.link === undefined ? '' : publicLink(row.link, label)
    const untitled = row.topic === undefined || (typeof row.topic === 'string' && !row.topic.trim())
    const topic = untitled && (script?.trim() || link) ? label : topicOf(row.topic, label)
    return {
      topic,
      ...(row.minutes !== undefined && { minutes: duration(row.minutes, label) }),
      ...(link && { link }),
      ...(script !== undefined && { script }),
      ...(shot !== undefined && { shot }),
    }
  })
  if (!segments.length && !/[\p{L}\p{N}]/u.test(title + description + notes))
    throw Error('Add a title, topic or notes so Producer knows what the show is about.')
  const brief = { title, description, notes, segments, ...timing(input, segments.length) }
  if (new TextEncoder().encode(JSON.stringify(brief)).length > LINEUP_BRIEF_BYTES) throw Error(LINEUP_BRIEF_TOO_LARGE)
  return brief
}

export function cleanLineupProposal(raw: unknown, brief: LineupBrief): LineupProposal {
  // Recheck the request when accepting a response from another process. A
  // suggested URL still needs review, even if it appeared in the brief.
  cleanLineupBrief(brief)
  const input = fields(raw, ['title', 'description', 'segments'], 'The proposed lineup')
  const { title, description } = listing(input, true)
  if (!Array.isArray(input.segments) || input.segments.length < 1 || input.segments.length > TOPIC_LIMIT)
    throw Error('Producer must supply 1 to ' + TOPIC_LIMIT + ' complete segments.')
  const segments = Array.from(input.segments, (value, i): LineupProposal['segments'][number] => {
    const label = 'Segment ' + (i + 1)
    const row = fields(value, ['topic', 'minutes', 'script', 'link', 'shot'], label)
    const topic = topicOf(row.topic, label)
    const minutes = duration(row.minutes, label)
    const script = plain(row.script, label + ' script')
    if (!/\p{L}/u.test(script) || script.length > LINEUP_SCRIPT_LIMIT || /[\[\]]|\{\{/.test(script))
      throw Error(label + ' needs a spoken script of up to 12,000 characters without stage directions.')
    publicCopy(script, label + ' script')
    const link = publicLink(row.link, label)
    const shot = row.shot
    if (shot !== 'camera' && shot !== 'studio' && shot !== 'link') throw Error(label + ' has an unknown shot.')
    if (shot === 'link' && !link) throw Error(label + ' needs a public HTTPS link for the show window.')
    return { topic, minutes, script, link, shot }
  })
  return { title, description, segments }
}
