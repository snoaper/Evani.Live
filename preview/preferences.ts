import { cleanPortrait, defaultPortrait } from './portrait'
import { cameraFrameOf, defaultFrame } from '../src/shared/cameraFrame'
import { cleanTags, isCategory } from '../src/shared/liveShow'
import { cleanMixer, DEFAULT_VOICE } from '../src/shared/liveMixer'
import type { LivePrivacy } from '../src/shared/liveStream'
import type { Delay, Rate } from './output'

export type Vertical = 'center' | 'fit' | 'off' | 'custom' | 'portrait'

const defaultsKey = 'evani-defaults-v1'
const draftKey = 'evani-draft-v1'
const legacyKey = 'evani-local'
export const fallback = {
  frame: defaultFrame,
  portrait: defaultPortrait,
  title: '',
  description: '',
  tags: '',
  categoryId: '',
  thumbnail: '',
  height: 720,
  rate: 'standard' as Rate,
  latency: 'low' as Delay,
  gain: 1,
  desktopGain: 1,
  duck: false,
  voice: DEFAULT_VOICE,
  visibility: 'public' as LivePrivacy,
  vertical: 'fit' as Vertical,
  device: '',
}
type Preferences = typeof fallback

// Allow only passive preferences. Never restore active inputs, a shared source, or account credentials.
export function preferences(value: unknown): Preferences {
  if (!value || typeof value !== 'object') return { ...fallback }
  const v = value as Partial<Preferences>
  const gain = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(2, Math.max(0, n)) : 1)
  return {
    portrait: cleanPortrait(v.portrait),
    frame: cameraFrameOf(v.frame),
    title: typeof v.title === 'string' ? v.title.slice(0, 100) : '',
    description: typeof v.description === 'string' ? v.description.slice(0, 5000) : '',
    tags: cleanTags(v.tags).join(', '),
    categoryId: isCategory(v.categoryId) ? v.categoryId : '',
    thumbnail: typeof v.thumbnail === 'string' && v.thumbnail.startsWith('data:image/jpeg;base64,') ? v.thumbnail : '',
    height: v.height === 1080 ? 1080 : 720,
    rate: v.rate === 'economy' ? 'economy' : 'standard',
    latency: v.latency === 'ultraLow' ? 'ultraLow' : 'low',
    gain: gain(v.gain),
    desktopGain: gain(v.desktopGain),
    duck: v.duck === true,
    voice: cleanMixer({ voice: v.voice }).voice,
    vertical:
      v.vertical === 'custom' || v.vertical === 'portrait' || v.vertical === 'center' || v.vertical === 'off'
        ? v.vertical
        : fallback.vertical,
    visibility: v.visibility === 'public' || v.visibility === 'unlisted' ? v.visibility : 'private',
    device: typeof v.device === 'string' ? v.device.slice(0, 512) : '',
  }
}
function load(key: string): Preferences | null {
  try {
    const source = key === draftKey ? sessionStorage : localStorage
    const raw = source.getItem(key)
    return raw ? preferences(JSON.parse(raw)) : null
  } catch {
    return null
  }
}
export const readDefaults = () => load(defaultsKey)
export const read = () => load(draftKey) ?? readDefaults() ?? load(legacyKey) ?? fallback
export function saveDefaults(info: Preferences) {
  localStorage.setItem(defaultsKey, JSON.stringify(preferences(info)))
}
export function saveVerticalLayout(layout: Pick<Preferences, 'vertical' | 'portrait'>) {
  const previous = readDefaults() ?? load(legacyKey) ?? fallback
  const next = preferences({ ...previous, vertical: layout.vertical, portrait: layout.portrait })
  saveDefaults(next)
  return next
}
export function saveDraft(info: Preferences) {
  const value = JSON.stringify(preferences(info))
  sessionStorage.setItem(draftKey, value)
  if (!localStorage.getItem(defaultsKey)) localStorage.setItem(legacyKey, value)
}
