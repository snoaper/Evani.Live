import { TOPIC_LENGTH } from './liveProducer'

export interface PlannerDraft {
  title: string
  topics: string[]
  thumbnail?: string
}

export const PLANNER_LIMIT = 1 // USD per conversation
export const PLANNER_RATE = 0.05 // USD per audio minute
export const PLANNER_SECONDS = Math.floor((PLANNER_LIMIT * 60) / PLANNER_RATE)
export const PLANNER_RESERVE = 10 // seconds to drain and close the peer

// A voice session gives us transcript deltas, no schema-constrained output.
// Keep these short spoken labels consistent with the parser below.
export const PLANNER_FORMAT = `For each draft, say these exact labels aloud with real content in place of brackets:
Show title [short title]. First topic [opening]. Next topic [activity]. Next topic [payoff]. End of plan.
Use two to five short, concrete topics. Repeat Next topic as needed. If Chris gave a date or time, add a final Next topic saying Proposed time and his exact wording. Never invent dates. Each show needs its own Show title and End of plan.`

export const PLANNER_SUMMARY = `Read back the current stream ideas now as separate editable drafts. Cover up to three distinct shows, including revisions. Leave discarded ideas out. If Chris asked for one, give one. No preamble or closing remarks. If you have no idea yet, ask Chris for a subject.
${PLANNER_FORMAT}`

const titleMark = /\b(?:show|stream|episode)\s+title\b/iu
const topicMark =
  /\b(?:(?:first|next|second|third|fourth|fifth|last|final)\s+(?:topic|segment|agenda item)|(?:topic|segment|agenda item)\s+(?:one|two|three|four|five|[1-5]))\b/iu
const endMark = /\bend\s+(?:of\s+)?(?:(?:the|this)\s+)?(?:plan|draft)\b/iu

function plain(text: string, limit: number) {
  const clean = text
    .replace(/^[\s.,:;–—-]+/u, '')
    .replace(/^(?:is|will be|would be)\s+/u, '')
    .replace(/^[“"]|[\s”".,;:–—-]+$/gu, '')
    .trim()
  if (!/[\p{L}\p{N}]/u.test(clean) || /[<>]|https?:|www\.|\bsk-[a-z0-9_-]{12,}/iu.test(clean)) return ''
  return clean.slice(0, limit).trim()
}

const normalized = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim()

// Pass only the assistant transcript. A label can straddle audio fragments.
// Do not expose a half-spoken title or let one interrupted plan join the next.
export function plannerDrafts(transcript: string): PlannerDraft[] {
  const text = transcript.slice(-64000).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
  const plans = new Map<string, PlannerDraft>()
  for (const block of text.split(titleMark).slice(1)) {
    const end = block.search(endMark)
    if (end < 0 || end > 1800) continue
    const [rawTitle, ...items] = block.slice(0, end).split(topicMark)
    const title = plain(rawTitle, 100)
    if (!title) continue
    const topics: string[] = []
    for (const item of items) {
      const topic = plain(item, TOPIC_LENGTH)
      if (topic && !topics.some((old) => normalized(old) === normalized(topic))) topics.push(topic)
      if (topics.length === 6) break
    }
    if (!topics.length) continue
    const key = normalized(title)
    plans.delete(key)
    plans.set(key, { title, topics })
  }
  return [...plans.values()].slice(-3)
}

// A retry may be interrupted before Producer finishes a single show. Keep
// the last complete readback, without adding discarded shows to a revision.
export function latestReadback(transcript: string, starts: readonly number[]) {
  for (let i = starts.length; i >= 0; i--) {
    const plans = plannerDrafts(transcript.slice(starts[i - 1] ?? 0, starts[i]))
    if (plans.length) return { plans, previous: i < starts.length }
  }
  return { plans: [], previous: false }
}

// Interpret only explicit local times. Leave fuzzy language, timezone
// conversions and skipped daylight-saving hours for the host to review.
export function proposedStart(topics: string[], now = new Date()): string | undefined {
  const marker = topics.find((t) => /^proposed time\b/i.test(t))
  if (!marker) return
  const match =
    /^proposed time[:,]?\s+(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{4}-\d{2}-\d{2})\s*(?:,?\s+at\s+|,?\s+)(\d{1,2})(?::([0-5]\d))?\s*([ap]\.?m\.?)?$/i.exec(
      marker,
    )
  if (!match) return
  const [, rawDate, rawHour, rawMinute, ampm] = match
  const day = rawDate.toLowerCase(),
    n = Number(rawHour),
    minute = Number(rawMinute || '0')
  if (ampm ? n < 1 || n > 12 : n > 23 || !rawMinute) return
  const hour = ampm ? (n % 12) + (ampm[0].toLowerCase() === 'p' ? 12 : 0) : n
  const d = new Date(now)
  const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(day)
  if (weekday >= 0) d.setDate(d.getDate() + ((weekday + 7 - d.getDay()) % 7))
  else if (day === 'tomorrow') d.setDate(d.getDate() + 1)
  else if (day !== 'today') {
    const [y, m, date] = day.split('-').map(Number)
    d.setFullYear(y, m - 1, date)
    if (d.getDate() !== date || d.getMonth() !== m - 1 || d.getFullYear() !== y) return
  }
  d.setHours(hour, minute, 0, 0)
  if (weekday >= 0 && d <= now) d.setDate(d.getDate() + 7)
  if (d <= now || d.getHours() !== hour || d.getMinutes() !== minute) return
  const pad = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(hour) + ':' + pad(minute)
}
