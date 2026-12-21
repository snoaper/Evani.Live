import { agendaLink } from './agendaLinks'
import { TOPIC_LENGTH, TOPIC_LIMIT } from './liveProducer'
import type { PlannedStream } from './liveShow'
import { unsafeScript } from './speakingProfile'

// Shot intentions only. IDs, window handles, display names and source
// approvals belong to a single live session and cannot be saved here.
export const lineupTargets = ['@keep', '@original', '@link', '@camera', '@screen'] as const
export type LineupSegment = { topic: string; link?: string; script?: string; target?: string; minutes?: number }
export type LineupShow = { title: string; description: string; at?: number }
export type LineupRequest =
  | { op: 'load'; planId?: string }
  | { op: 'save'; planId?: string; segments: LineupSegment[]; show?: LineupShow; revision: string }
export type LineupResult =
  | { ok: true; segments: LineupSegment[]; revision: string; show: LineupShow; planId?: string; plan?: PlannedStream }
  | { ok: false; error: string }
export const LINEUP_SCRIPT_LIMIT = 12_000
export const LINEUP_MINUTES_LIMIT = 720

export function validateLineupShow(
  raw: unknown,
  requireDate = false,
): { ok: true; show: LineupShow } | { ok: false; error: string } {
  const value = raw as Partial<LineupShow>
  if (typeof value?.title !== 'string' || typeof value.description !== 'string')
    return { ok: false, error: 'Check the title and description.' }
  const title = value.title.replace(/\s+/gu, ' ').trim()
  const description = value.description.replace(/\r\n?/g, '\n').trim()
  const at = value.at
  if (
    (requireDate && at === undefined) ||
    (at !== undefined && (!Number.isSafeInteger(at) || at <= 0 || at >= 8.64e15))
  )
    return { ok: false, error: 'Choose a valid date and time for this plan.' }
  if (at !== undefined && !title) return { ok: false, error: 'Add a title for this planned stream.' }
  if ([...title].length > 100 || [...description].length > 5000 || /[<>]/.test(title + description))
    return {
      ok: false,
      error: 'Use up to 100 characters for the title and 5,000 for the description. Leave out < and >.',
    }
  if (unsafeScript(title) || unsafeScript(description))
    return { ok: false, error: 'Remove credentials or hidden characters from the title or description.' }
  return { ok: true, show: { title, description, ...(at !== undefined && { at }) } }
}

export function validateLineup(raw: unknown): { ok: true; segments: LineupSegment[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length > TOPIC_LIMIT)
    return { ok: false, error: 'Use up to ' + TOPIC_LIMIT + ' segments.' }
  const segments: LineupSegment[] = []
  for (const [i, row] of raw.entries()) {
    const where = ' in segment ' + (i + 1) + '.'
    const topic = typeof row?.topic === 'string' ? row.topic.replace(/\s+/gu, ' ').trim() : ''
    if (!topic || topic.length > TOPIC_LENGTH || unsafeScript(topic))
      return { ok: false, error: 'Use a title of 1–' + TOPIC_LENGTH + ' characters' + where }
    const link = agendaLink(row.link)
    if (row.link !== undefined && row.link !== '' && (!link || unsafeScript(link)))
      return { ok: false, error: 'Use an HTTPS link without login details' + where }
    const target = row.target === undefined ? '@keep' : row.target
    if (!lineupTargets.includes(target) || (target === '@link' && !link))
      return { ok: false, error: 'Choose a valid shot and include a link for the show window' + where }
    const script = row.script === undefined ? '' : row.script
    if (typeof script !== 'string' || script.length > LINEUP_SCRIPT_LIMIT)
      return { ok: false, error: 'Use up to 12,000 script characters' + where }
    if (unsafeScript(script)) return { ok: false, error: 'Remove credentials or hidden characters' + where }
    const minutes = row.minutes
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > LINEUP_MINUTES_LIMIT))
      return { ok: false, error: 'Use 1–' + LINEUP_MINUTES_LIMIT + ' whole minutes' + where }
    segments.push({
      topic,
      target,
      ...(link && { link }),
      ...(script && { script }),
      ...(minutes !== undefined && { minutes }),
    })
  }
  return { ok: true, segments }
}
