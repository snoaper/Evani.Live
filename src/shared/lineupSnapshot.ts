import { safeLineupLink, safeLineupText, type LineupBrief } from './lineupProducer'
import { LINEUP_MINUTES_LIMIT } from './windowsLineup'

type Row = { topic: string; link?: string; script?: string; minutes?: number; target?: string }
const windowsShots = {
  '@keep': 'keep',
  '@original': 'studio',
  '@link': 'link',
  '@camera': 'camera',
  '@screen': 'screen',
} as const

function shot(platform: 'mac' | 'windows', target = '') {
  if (platform === 'windows')
    return Object.hasOwn(windowsShots, target) ? windowsShots[target as keyof typeof windowsShots] : 'keep'
  if (target === 'studio' || target === 'link' || target === 'camera') return target
  return 'screen'
}

// Both editors share only the current working copy. Explicitly project its
// fields so capture identifiers, event IDs and approvals stay on the device.
export function lineupSnapshot(
  platform: 'mac' | 'windows',
  listing: Pick<LineupBrief, 'title' | 'description'>,
  rows: Row[],
  index: number,
  start?: string,
) {
  let withheld = false
  function text(value = '') {
    const clean = safeLineupText(value)
    if (value.trim() && !clean) withheld = true
    return clean
  }
  const current: Omit<LineupBrief, 'notes'> = {
    title: text(listing.title),
    description: text(listing.description),
    ...(start && { start, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    segments: [],
  }
  rows.forEach((entry, i) => {
    const topic = text(entry.topic).trim()
    const script = text(entry.script)
    const link = safeLineupLink(entry.link || '')
    if (entry.link?.trim() && !link) withheld = true
    if (!topic && !script.trim() && !link) return
    const { minutes, target } = entry
    current.segments.push({
      topic: topic || 'Untitled segment ' + (i + 1),
      script,
      shot: shot(platform, target),
      ...(minutes && Number.isInteger(minutes) && minutes > 0 && minutes <= LINEUP_MINUTES_LIMIT ? { minutes } : {}),
      ...(link && { link }),
    })
    if (i === index) current.selected = current.segments.length
  })
  return { current, withheld }
}
