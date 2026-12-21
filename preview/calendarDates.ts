// Calendar navigation moves by local days, never by fixed 24-hour intervals.
const pad = (n: number) => String(n).padStart(2, '0')
export const dateKey = (date: Date) => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
export const timeKey = (date: Date) => pad(date.getHours()) + ':' + pad(date.getMinutes())
export const localDay = (key: string) => new Date(key + 'T12:00:00')
export function monthGrid(date: Date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1, 12)
  const offset = (first.getDay() + 6) % 7
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return Array.from(
    { length: Math.ceil((days + offset) / 7) * 7 },
    (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - offset + i, 12),
  )
}
export function localStart(day: string, time: string, original?: string) {
  // Preserve the exact offset of existing events during the repeated autumn hour.
  if (original && day === dateKey(new Date(original)) && time === timeKey(new Date(original))) return original
  const date = new Date(day + 'T' + time + ':00')
  if (!Number.isFinite(date.getTime()) || dateKey(date) !== day || timeKey(date) !== time) return ''
  return date.toISOString()
}
export function suggestedStart(day: string, now = new Date()) {
  const start = new Date(day + 'T18:00')
  if (dateKey(now) === day && start <= now) {
    start.setTime(now.getTime())
    start.setMinutes(0, 0, 0)
    start.setHours(start.getHours() + 1)
  }
  return start
}
