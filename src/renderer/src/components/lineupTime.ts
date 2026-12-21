import { LINEUP_MINUTES_LIMIT, type LineupSegment } from '../../../shared/windowsLineup'

const pad = (n: number) => String(n).padStart(2, '0')
export const localInput = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Don't round or reinterpret an existing time (including a repeated hour
// when the clocks change). A skipped local hour must be corrected by hand.
export function localStart(value: string, previous?: number) {
  if (!value) return
  if (previous && value === localInput(previous)) return previous
  const at = Date.parse(value)
  if (Number.isFinite(at) && at > 0 && localInput(at) === value) return at
}

const clock = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' })
const anotherDay = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// Only continuous, explicit durations imply a later start. The next segment
// remains manual and a blank length never silently means zero minutes.
export function estimatedStarts(rows: LineupSegment[], at?: number) {
  const day = at ? new Date(at).toDateString() : ''
  let total: number | undefined = 0
  const starts = rows.map(({ minutes }) => {
    const next = at && total !== undefined ? at + total * 60_000 : undefined
    total =
      total !== undefined && minutes && Number.isInteger(minutes) && minutes > 0 && minutes <= LINEUP_MINUTES_LIMIT
        ? total + minutes
        : undefined
    if (!next || next >= 8.64e15) return ''
    return (new Date(next).toDateString() === day ? clock : anotherDay).format(next)
  })
  return { starts, total }
}
