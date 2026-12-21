import { agendaLink } from './agendaLinks'
import { TOPIC_LENGTH, TOPIC_LIMIT } from './liveProducer'
import { unsafeScript } from './speakingProfile'

// Shot intentions only. IDs, window handles, display names and source
// approvals belong to a single live session and cannot be saved here.
export const lineupTargets = ['@keep', '@original', '@link', '@camera', '@screen'] as const
export type LineupSegment = { topic: string; link?: string; script?: string; target?: string }
export type LineupRequest =
  { op: 'load'; planId?: string } | { op: 'save'; planId?: string; segments: LineupSegment[]; revision: string }
export type LineupResult = { ok: true; segments: LineupSegment[]; revision: string } | { ok: false; error: string }
export const LINEUP_SCRIPT_LIMIT = 12_000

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
    segments.push({ topic, target, ...(link && { link }), ...(script && { script }) })
  }
  return { ok: true, segments }
}
