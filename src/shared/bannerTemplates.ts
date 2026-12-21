import { applyBrandingEdit, cleanBranding, type LiveBranding } from './liveShow'

export type NamedBanner<T> = { name: string; value: T }
export const bannerName = (value: unknown) =>
  typeof value === 'string'
    ? Array.from(
        value
          .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      )
        .slice(0, 40)
        .join('')
    : ''
export const templateKey = (scope: string) => 'evani-banner-templates-v1:' + scope

export function readTemplates<T>(raw: string | null, clean: (raw: unknown) => T): NamedBanner<T>[] {
  if (!raw) return []
  if (raw.length > 150000) throw Error()
  const items = JSON.parse(raw)
  if (!Array.isArray(items) || items.length > 40) throw Error()
  const names = new Set<string>()
  return items.map((item) => {
    const name = bannerName(item?.name)
    if (!name || names.has(name.toLowerCase()) || !item?.value || typeof item.value !== 'object') throw Error()
    names.add(name.toLowerCase())
    return { name, value: clean(item.value) }
  })
}

// A preset changes the design in the editor. It cannot change visibility,
// replace a project's logo file or lift existing locks.
export function brandingDraft(before: LiveBranding, raw: unknown) {
  const next = cleanBranding(raw)
  next.on = before.on
  next.logo.file = before.logo.file
  for (const key of ['banner', 'logo', 'colors', 'tagline', 'clock'] as const) next[key].lock = before[key].lock
  for (const counter of next.counters) counter.lock = before.counters.find((c) => c.id === counter.id)?.lock ?? 'free'
  return applyBrandingEdit(before, next)
}
