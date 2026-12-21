// Evani.Live's reserved strip while live (docs/live-reserved-strip.md), without Electron: liveStrip.ts
// runs it; tests/liveStrip.test.mjs and scripts/live-strip-check.mjs run it in plain Node.
//
// On a screen wider than 16:9 (a 3440x1440 ultrawide), going live keeps the right-hand strip for the
// streamer instead of changing the screen size:
//
//   - rust-shell/strip (evani-strip.exe) holds the strip as a real Windows appbar, so maximised and
//     snapped windows fill only the 16:9 part on the left, and gives it back when the stream ends,
//     Evani.App quits or is killed (a state file and `recover` at the next start for a hard crash);
//   - the stream captures only that 16:9 part (the capture's crop_right): the strip is never on stream;
//   - the panels sit in the strip in a topmost window kept out of every capture: private producer cues
//     above chat mentions and the stream deck (the scenes, layouts, the cameras ticked
//     for the side panel and the microphone: the same actions as their shortcuts) in the top-right
//     corner, then the tools (Sound: camera and microphone on and off, each sound's volume and dip;
//     Quality; the banner helper; Agenda; Director) and the live chat with a box to answer it, down the right side
//     (owner 2026-11-19).
//
// Here: the program's lines read and checked, the mentions, the deck, the panels' data and page,
// and the crop. Our own code.

import path from 'node:path'
import type { LiveChatMessage } from '../shared/liveStream'
import { presetById } from '../shared/liveQuality'
import { PAIR_SCENE_ID, PRESET_LABEL, SCENE_NAME_MAX, SCENES_MAX, cleanSceneName } from '../shared/liveLayout'
import { isCameraSourceId } from '../shared/phoneCam'
import { DUCK_LIMITS, VOLUME_MAX, type LiveMixer } from '../shared/liveMixer'
import { screenCropFor } from '../shared/liveScreenCrop'
import { agendaTools } from '../shared/agendaLinks'
import { createVoiceFollower } from '../shared/teleprompterVoice'
import { unsafeScript } from '../shared/speakingProfile'
import { producerActionOf, PRODUCER_LIMIT, TOPIC_LENGTH, TOPIC_LIMIT, type ProducerView, type ProducerAction } from '../shared/liveProducer'

export const STRIP_EXE = 'evani-strip.exe'

// The program: an installed copy's helpers folder, else a build of this checkout.
export function findStripBinary(o: { platform: NodeJS.Platform; resourcesBin?: string; repoDir: string; override?: string; exists: (f: string) => boolean }): string | null {
  if (o.platform !== 'win32') return null
  const places = [
    o.override ? path.join(o.override, STRIP_EXE) : null,
    o.resourcesBin ? path.join(o.resourcesBin, STRIP_EXE) : null,
    path.join(o.repoDir, 'rust-shell', 'target', 'release', STRIP_EXE),
    path.join(o.repoDir, 'rust-shell', 'target', 'debug', STRIP_EXE)
  ].filter((p): p is string => !!p)
  return places.find((p) => o.exists(p)) ?? null
}

// ---- Geometry ----

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

// A screen's split and the crop live in src/shared/liveScreenCrop.ts (the stream and the Layout
// preview use the same one).
export { MIN_STRIP, stripSplit } from '../shared/liveScreenCrop'

const int = (v: unknown, min = -1_000_000, max = 1_000_000): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : null)
export function boxOf(v: unknown): Box | null {
  const r = v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  if (!r) return null
  const x = int(r.x)
  const y = int(r.y)
  const width = int(r.width, 1)
  const height = int(r.height, 1)
  return x !== null && y !== null && width !== null && height !== null ? { x, y, width, height } : null
}

// ---- What the program says, checked ----

export type StripEvent =
  | { event: 'reserved'; device: string; handle: string; monitor: Box; strip: Box; region: Box; work: Box | null; workBefore: Box | null; fullscreen: boolean; pid: number }
  | { event: 'released'; ok: boolean; repaired: boolean; work: Box | null }
  | { event: 'recovered'; ok: boolean; nothing: boolean; held: boolean; repaired: boolean }
  | { event: 'moved'; strip: Box }
  | { event: 'fullscreen'; on: boolean }
  | { event: 'notify'; state: string; fullscreen: boolean }
  | { event: 'shown'; excluded: boolean; rect: Box | null; pid: number }
  | { event: 'page'; data: unknown }
  | { event: 'closed' }
  | { event: 'parentGone' }
  | { event: 'failed'; error: string }
  | { event: 'error'; error: string }
  | { event: 'eval'; result: string }
  | { event: 'monitors'; list: { device: string; handle: string; rect: Box; work: Box; primary: boolean; dpi: number }[] }
  | { event: 'status'; on: boolean; strip: Box | null; work: Box | null }

const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.slice(0, max) : '')
const DEVICE = /^\\\\\.\\DISPLAY\d{1,3}$/

export function stripEventOf(line: string): StripEvent | null {
  let r: Record<string, any>
  try {
    r = JSON.parse(line)
  } catch {
    return null
  }
  if (!r || typeof r !== 'object') return null
  switch (r.event) {
    case 'reserved': {
      const monitor = boxOf(r.monitor)
      const strip = boxOf(r.strip)
      const region = boxOf(r.region)
      if (!DEVICE.test(str(r.device)) || !monitor || !strip || !region) return null
      return { event: 'reserved', device: r.device, handle: /^\d{1,20}$/.test(str(r.handle)) ? r.handle : '', monitor, strip, region, work: boxOf(r.work), workBefore: boxOf(r.workBefore), fullscreen: r.fullscreen === true, pid: int(r.pid, 0) ?? 0 }
    }
    case 'released':
      return { event: 'released', ok: r.ok === true, repaired: r.repaired === true, work: boxOf(r.work) }
    case 'recovered':
      return { event: 'recovered', ok: r.ok === true, nothing: r.nothing === true, held: r.held === true, repaired: r.repaired === true }
    case 'moved': {
      const strip = boxOf(r.strip)
      return strip ? { event: 'moved', strip } : null
    }
    case 'fullscreen':
      return { event: 'fullscreen', on: r.on === true }
    case 'notify':
      return { event: 'notify', state: str(r.state, 40), fullscreen: r.fullscreen === true }
    case 'shown':
      return { event: 'shown', excluded: r.excluded === true, rect: boxOf(r.rect), pid: int(r.pid, 0) ?? 0 }
    case 'page':
      return { event: 'page', data: r.data }
    case 'closed':
    case 'parentGone':
      return { event: r.event }
    case 'failed':
    case 'error':
      return { event: r.event, error: str(r.error) || 'Something went wrong.' }
    case 'eval':
      return { event: 'eval', result: str(r.result, 20_000) }
    case 'status':
      return { event: 'status', on: r.on === true, strip: boxOf(r.strip), work: boxOf(r.work) }
    case 'monitors':
      return {
        event: 'monitors',
        list: (Array.isArray(r.list) ? r.list : []).flatMap((m: any) => {
          const rect = boxOf(m?.rect)
          const work = boxOf(m?.work)
          return DEVICE.test(str(m?.device)) && rect && work ? [{ device: m.device, handle: str(m.handle, 24), rect, work, primary: m.primary === true, dpi: int(m.dpi, 1, 2000) ?? 96 }] : []
        })
      }
    default:
      return null
  }
}

// ---- The crop: only the 16:9 part goes on stream ----

// The capture's crop for a shared screen while the strip is held on it (physical pixels).
export function stripCrop(o: { sharedMonitor: string | null; held: { handle: string; device: string; strip: Box; monitor: Box } | null; sharedDevice?: string | null }): { right: number } | null {
  const h = o.held
  if (!h) return null
  const same = (!!o.sharedMonitor && o.sharedMonitor === h.handle) || (!!o.sharedDevice && o.sharedDevice === h.device)
  if (!same) return null
  const crop = screenCropFor({ screen: null, live: true, held: { monitor: h.monitor, strip: h.strip }, on: true })
  return crop ? { right: crop.right } : null
}

// ---- The dynamic display's watch while live (liveStream.ts checkStrip) ----
//
// The owner (2026-12-08): "If I lose the dynamic display during a stream ... it's still active, but the
// side panel is gone ... you only actually display the part that was there before." While live the
// strip is checked every few seconds; whatever went is put back and the capture follows the strip.

export type StripMissing = 'program' | 'space' | 'panels' | 'moved'

// What is missing now (null: all there). barUp: the program holding the strip runs; status: what it
// says Windows has now (null: no answer); held: the strip the stream was set up with; panelsUp: the
// panels' window runs.
export function stripMissingOf(o: { barUp: boolean; status: { on: boolean; strip: Box | null; work: Box | null } | null; held: { strip: Box } | null; panelsUp: boolean }): StripMissing | null {
  if (!o.barUp || !o.held) return 'program'
  const st = o.status
  if (st) {
    if (!st.on) return 'space'
    // Windows no longer keeps the strip (Explorer restarted, a display change): the screen's work area
    // reaches into it again, so maximised windows spread over the whole width.
    const now = st.strip ?? o.held.strip
    if (st.work && st.work.x + st.work.width > now.x + 2) return 'space'
    if (st.strip && (Math.abs(st.strip.x - o.held.strip.x) > 2 || Math.abs(st.strip.width - o.held.strip.width) > 2)) return 'moved'
  }
  if (!o.panelsUp) return 'panels'
  return null
}

export function stripMissingWords(m: StripMissing): string {
  if (m === 'program') return 'The dynamic display’s helper stopped, so the side panel and its space went.'
  if (m === 'space') return 'Windows stopped keeping the side panel’s space, so windows could spread over the whole screen.'
  if (m === 'panels') return 'The side panel closed.'
  return 'The side panel moved.'
}

// Putting it back by itself: at most 3 tries in 2 minutes (a strip Windows keeps refusing never loops);
// the Reset button always tries.
export const HEAL_TRIES = 3
export const HEAL_WINDOW_MS = 120_000
export function mayHeal(tries: readonly number[], now: number): boolean {
  return tries.filter((t) => now - t < HEAL_WINDOW_MS).length < HEAL_TRIES
}

// ---- Mentions ----

// The names that count as the owner: the name set in the tab, else the channel's own name (spaces
// taken out, as a handle has none). "@Snoaper", "@snoaper" and "@SNOAPER," all match "Snoaper".
export function mentionNames(set: string, channel: string | null): string[] {
  const clean = (s: string) => s.replace(/^@+/, '').replace(/\s+/g, '').slice(0, 60)
  return [...new Set([clean(set), clean(channel ?? '')].filter((n) => n.length >= 2).map((n) => n.toLowerCase()))]
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function isMention(text: string, names: readonly string[]): boolean {
  if (!names.length || !text) return false
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@(?:${names.map(escape).join('|')})(?![\\p{L}\\p{N}_])`, 'iu')
  return re.test(text)
}

// ---- The stream deck: the existing actions, each one button ----

export type DeckKind = 'scene' | 'layout' | 'camera' | 'mic'
export interface DeckButton {
  id: string // scene:<id> | layout:<preset> | cam:<camera id> | mic:toggle
  kind: DeckKind
  label: string
  key: string | null // its shortcut, shown small
  active: boolean
  disabled?: boolean
}

export const LAYOUT_WORDS: Record<string, string> = PRESET_LABEL

// Ticked cameras up to this many (the in-use one first if it would be cut: deckOf).
export const DECK_CAMERAS_MAX = 12

export function deckOf(o: {
  scenes: readonly { id: string; name: string; hotkey: string | null }[]
  sceneId: string
  presets: readonly string[]
  preset?: string | null
  cameras: readonly { id: string; title: string; key: string | null; active: boolean }[]
  micOn: boolean
  micKey: string | null
  hidden?: readonly string[] // cameras left out of the side panel (the camera in use always shows)
}): DeckButton[] {
  const out: DeckButton[] = []
  const paired = o.sceneId === PAIR_SCENE_ID
  for (const s of o.scenes.slice(0, SCENES_MAX)) out.push({ id: `scene:${s.id}`, kind: 'scene', label: s.name, key: s.hotkey, active: s.id === o.sceneId })
  for (const p of o.presets) if (Object.hasOwn(LAYOUT_WORDS, p)) out.push({ id: `layout:${p}`, kind: 'layout', label: LAYOUT_WORDS[p], key: null, active: !paired && p === o.preset, ...(paired && { disabled: true }) })
  const hidden = new Set(o.hidden ?? [])
  const cams = o.cameras.filter((c) => c.active || !hidden.has(c.id))
  const shown = cams.slice(0, DECK_CAMERAS_MAX)
  const inUse = cams.find((c) => c.active)
  if (inUse && !shown.includes(inUse)) shown[shown.length - 1] = inUse
  for (const c of shown) out.push({ id: `cam:${c.id}`, kind: 'camera', label: c.title, key: c.key, active: c.active, ...(paired && { disabled: true }) })
  out.push({ id: 'mic:toggle', kind: 'mic', label: o.micOn ? 'Microphone on' : 'Microphone off', key: o.micKey, active: o.micOn })
  return out
}

// A press from the page, checked: only a button that is on the deck now.
export function deckPressOf(raw: unknown, deck: readonly DeckButton[]): DeckButton | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!r || r.type !== 'deck' || typeof r.id !== 'string') return null
  return deck.find((b) => !b.disabled && b.id === r.id) ?? null
}

// ---- What the panels show ----

// One sound on the stream, as the side panel's Sound tab shows it.
export type StripSoundId = 'desktop' | 'mic' | 'music' | 'intro'
export interface StripSound {
  id: StripSoundId
  label: string
  on: boolean // the sound is switched on (desktop sound, the microphone, the soundtrack playing, the intro playing)
  canSwitch: boolean // the panel has an on/off switch for it
  volume: number // 0..2
  muted: boolean
  duck: boolean | null // dips while you talk (null: it can't: the microphone itself, the intro)
  hushed: boolean // silent for now because the intro is playing
}

export interface StripQuality {
  preset: string // the size in use ("1080p30"): YouTube's presets only (src/shared/liveQuality.ts)
  choices: { id: string; label: string; enabled: boolean; why: string | null }[]
  height: number
  fps: number
  kbps: number // follows the size
  encoder: string | null // the video encoder in use ("NVIDIA", "Software")
  nowFps: number
  nowKbps: number
  dropped: number
  note: string // "Changing to 720p30…" while a change is being applied
}

export interface StripBannerLine {
  who: 'you' | 'helper'
  text: string
}

export interface StripBanner {
  on: boolean
  name: string | null // the banner showing now
  busy: boolean
  words: string // what it is doing ("Designing…")
  lines: StripBannerLine[]
  canUndo: boolean
}

export interface StripTools {
  scene?: {
    id: string; name: string; canAdd: boolean; canRename: boolean; canRemove: boolean; paired: boolean
    revision: number
    targets: { id: string; name: string; canRemove: boolean }[]
  }
  // Only names and current choices cross the bridge. Images, video files
  // and camera settings remain in the main process.
  backgrounds?: { id: string; name: string; mode: 'off' | 'blur' | 'replace'; template?: string }[]
  templates?: string[]
  camera: { on: boolean; name: string | null; canSwitch: boolean }
  sounds: StripSound[]
  duckAmount: number // dB
  intro: boolean // the intro video is playing: it is over everything
  quality: StripQuality
  banner: StripBanner
  reply: { open: boolean; note: string } // the chat box: open while the live chat is
}

export interface StripFeed {
  type: 'state'
  live: boolean
  status: string // "Live", "Starting…"
  names: string[] // who counts as the owner, for the highlight
  mentions: { id: string; author: string; text: string; at: number }[]
  chat: { id: string; author: string; text: string; at: number; mention: boolean; mine: boolean }[]
  chatNote: string // when there is no chat to show yet
  deck: DeckButton[]
  fullscreen: boolean
  tools?: StripTools
  producer?: ProducerView // omitted unless the panels are safely outside the broadcast
}

export const CHAT_KEEP = 150
export const MENTIONS_KEEP = 12
export const STRIP_BANNER_LINES = 8

export function stripFeedOf(o: { live: boolean; status: string; chat: readonly LiveChatMessage[]; names: readonly string[]; deck: DeckButton[]; fullscreen: boolean; chatOpen: boolean; tools?: StripTools; producer?: ProducerView }): StripFeed {
  const chat = o.chat.slice(-CHAT_KEEP).map((m) => ({ id: m.id, author: m.author.slice(0, 80), text: m.text.slice(0, 600), at: m.at, mention: !m.mine && isMention(m.text, o.names), mine: !!m.mine }))
  const mentions = chat
    .filter((m) => m.mention)
    .slice(-MENTIONS_KEEP)
    .reverse()
    .map(({ id, author, text, at }) => ({ id, author, text, at }))
  return {
    type: 'state',
    live: o.live,
    status: o.status,
    names: [...o.names],
    mentions,
    chat,
    chatNote: chat.length ? '' : o.chatOpen ? 'No messages yet.' : 'The chat shows here once you’re live on YouTube.',
    deck: o.deck,
    fullscreen: o.fullscreen,
    ...(o.producer ? { producer: o.producer } : {}),
    ...(o.tools ? { tools: o.tools } : {})
  }
}

// The Sound tab's rows: the sounds the stream has or can have now. The microphone and the desktop
// sound always (each with its switch), the soundtrack once a folder is picked, the intro while it plays.
export function stripSoundsOf(o: { mixer: LiveMixer; desktopOn: boolean; micOn: boolean; music: { folder: boolean; playing: boolean }; intro: { playing: boolean; volume: number } }): StripSound[] {
  const m = o.mixer
  const hushed = o.intro.playing
  const out: StripSound[] = [
    { id: 'mic', label: 'Microphone', on: o.micOn, canSwitch: true, volume: m.mic.volume, muted: m.mic.muted, duck: null, hushed },
    { id: 'desktop', label: 'Desktop sound', on: o.desktopOn, canSwitch: true, volume: m.desktop.volume, muted: m.desktop.muted, duck: m.duck.on, hushed }
  ]
  if (o.music.folder) out.push({ id: 'music', label: 'Music', on: o.music.playing, canSwitch: true, volume: m.music.volume, muted: false, duck: m.duck.music === true, hushed })
  if (o.intro.playing) out.push({ id: 'intro', label: 'Intro video', on: true, canSwitch: true, volume: o.intro.volume, muted: false, duck: null, hushed: false })
  return out
}

// ---- What the panel may ask for (each checked; anything else is ignored) ----

export type ReaderSettings = { mode: 'voice' | 'wpm'; anchor: number; wpm: number }
// WebView2's native helper accepts at most 4 KiB for non-agenda messages.
const scriptBytes = 3800
export function readerSettingsOf(raw: unknown): ReaderSettings | null {
  const { mode, anchor, wpm } = (raw || {}) as Partial<ReaderSettings>
  if ((mode !== 'voice' && mode !== 'wpm') || typeof anchor !== 'number' || !Number.isFinite(anchor) || anchor < 0 || anchor > 1 ||
      typeof wpm !== 'number' || !Number.isInteger(wpm) || wpm < 60 || wpm > 240 || wpm % 5) return null
  return { mode, anchor, wpm }
}

export type StripAction =
  | { type: 'producer'; action: ProducerAction }
  | { type: 'followVoice'; token: number } // 0 unsubscribes; no script or speech leaves the panel
  | { type: 'readerSettings'; settings: ReaderSettings }
  | { type: 'readerRewrite'; token: number; script: string }
  | { type: 'deck'; id: string }
  | { type: 'scene'; op: 'add' | 'rename'; id: string; name: string }
  | { type: 'scene'; op: 'remove'; id: string; confirmed: true; revision: number }
  | { type: 'background'; sceneId: string; id: string; mode: 'off' | 'blur' }
  | { type: 'background'; sceneId: string; id: string; mode: 'template'; name: string }
  | { type: 'switch'; what: 'camera' | StripSoundId; on: boolean }
  | { type: 'volume'; id: StripSoundId; value: number }
  | { type: 'mute'; id: 'mic' | 'desktop'; on: boolean }
  | { type: 'duck'; id: 'desktop' | 'music'; on: boolean }
  | { type: 'duckAmount'; value: number }
  | { type: 'quality'; preset: string }
  | { type: 'chat'; text: string }
  | { type: 'banner'; text: string }
  | { type: 'bannerUndo' }
  | { type: 'bannerStop' }

export const STRIP_CHAT_MAX = 200 // YouTube's own limit for a chat message
export const STRIP_BANNER_MAX = 600
const SOUND_IDS: readonly StripSoundId[] = ['desktop', 'mic', 'music', 'intro']
// eslint-disable-next-line no-control-regex
const typed = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const sceneId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id)

export function stripActionOf(raw: unknown): StripAction | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!r || typeof r.type !== 'string') return null
  switch (r.type) {
    case 'followVoice':
      return typeof r.token === 'number' && Number.isSafeInteger(r.token) && r.token >= 0
        ? { type: 'followVoice', token: r.token } : null
    case 'readerSettings': {
      const settings = readerSettingsOf(r.settings)
      return settings ? { type: 'readerSettings', settings } : null
    }
    case 'readerRewrite': {
      if (r.token === 0 && r.script === undefined) return { type: 'readerRewrite', token: 0, script: '' }
      if (typeof r.token !== 'number' || !Number.isSafeInteger(r.token) || r.token <= 0 ||
          typeof r.script !== 'string' || !r.script.trim() || r.script.length > scriptBytes ||
          Buffer.byteLength(JSON.stringify(r.script)) > scriptBytes || unsafeScript(r.script)) return null
      return { type: 'readerRewrite', token: r.token, script: r.script }
    }
    case 'producer': {
      const action = producerActionOf(r.action)
      return action ? { type: 'producer', action } : null
    }
    case 'deck':
      return typeof r.id === 'string' && r.id.length <= 500 ? { type: 'deck', id: r.id } : null
    case 'scene': {
      if (!sceneId(r.id) || (r.id === PAIR_SCENE_ID && r.op === 'add')) return null
      if (r.op === 'remove') return r.confirmed === true && typeof r.revision === 'number' && Number.isSafeInteger(r.revision) && r.revision > 0
        ? { type: 'scene', op: 'remove', id: r.id, confirmed: true, revision: r.revision } : null
      if ((r.op !== 'add' && r.op !== 'rename') || typeof r.name !== 'string' || r.name.length > SCENE_NAME_MAX || unsafeScript(r.name)) return null
      const name = cleanSceneName(r.name)
      return name ? { type: 'scene', op: r.op, id: r.id, name } : null
    }
    case 'background':
      if (!sceneId(r.sceneId) || !isCameraSourceId(r.id)) return null
      if (r.mode === 'off' || r.mode === 'blur') return { type: 'background', sceneId: r.sceneId, id: r.id, mode: r.mode }
      if (r.mode === 'template' && typeof r.name === 'string' && r.name && !unsafeScript(r.name) && cleanSceneName(r.name) === r.name)
        return { type: 'background', sceneId: r.sceneId, id: r.id, mode: 'template', name: r.name }
      return null
    case 'switch':
      return (r.what === 'camera' || SOUND_IDS.includes(r.what as StripSoundId)) && typeof r.on === 'boolean' ? { type: 'switch', what: r.what as 'camera' | StripSoundId, on: r.on } : null
    case 'volume': {
      const v = finite(r.value)
      return SOUND_IDS.includes(r.id as StripSoundId) && v !== null ? { type: 'volume', id: r.id as StripSoundId, value: Math.round(Math.min(VOLUME_MAX, Math.max(0, v)) * 100) / 100 } : null
    }
    case 'mute':
      return (r.id === 'mic' || r.id === 'desktop') && typeof r.on === 'boolean' ? { type: 'mute', id: r.id, on: r.on } : null
    case 'duck':
      return (r.id === 'desktop' || r.id === 'music') && typeof r.on === 'boolean' ? { type: 'duck', id: r.id, on: r.on } : null
    case 'duckAmount': {
      const v = finite(r.value)
      return v !== null ? { type: 'duckAmount', value: Math.round(Math.min(DUCK_LIMITS.amount[1], Math.max(DUCK_LIMITS.amount[0], v))) } : null
    }
    case 'quality': {
      return presetById(r.preset) ? { type: 'quality', preset: String(r.preset) } : null
    }
    case 'chat': {
      const text = typed(r.text, STRIP_CHAT_MAX)
      return text ? { type: 'chat', text } : null
    }
    case 'banner': {
      const text = typed(r.text, STRIP_BANNER_MAX)
      return text ? { type: 'banner', text } : null
    }
    case 'bannerUndo':
    case 'bannerStop':
      return { type: r.type }
    default:
      return null
  }
}

// The mixer after a Sound-tab change (null: not a mixer change). The saved mixer, never the hushed one.
export function mixerAfter(m: LiveMixer, a: StripAction): LiveMixer | null {
  if (a.type === 'volume' && (a.id === 'desktop' || a.id === 'mic')) return { ...m, [a.id]: { ...m[a.id], volume: a.value } }
  if (a.type === 'volume' && a.id === 'music') return { ...m, music: { ...m.music, volume: a.value } }
  if (a.type === 'mute') return { ...m, [a.id]: { ...m[a.id], muted: a.on } }
  if (a.type === 'duck' && a.id === 'desktop') return { ...m, duck: { ...m.duck, on: a.on } }
  if (a.type === 'duck' && a.id === 'music') return { ...m, duck: { ...m.duck, music: a.on } }
  if (a.type === 'duckAmount') return { ...m, duck: { ...m.duck, amount: a.value } }
  return null
}

// A reply to someone in the chat starts with their name, as YouTube shows it ("@Snoaper ").
export const replyPrefix = (author: string): string => {
  const name = author.replace(/^@+/, '').replace(/\s+/g, '').slice(0, 60)
  return name ? `@${name} ` : ''
}

// ---- The tab's words ----

export interface StripStatus {
  held: boolean
  region: Box | null
  strip: Box | null
  excluded: boolean | null
  fullscreen: boolean
  problem: string | null
}

export const FULLSCREEN_WORDS =
  'A full-screen app is running. Full-screen games cover the whole screen, panels included, and ignore the strip. Play in a window (maximised) to keep the panels beside it; the stream still shows only the left 16:9 part.'

export function stripWords(st: StripStatus): string {
  if (st.problem) return st.problem
  if (!st.held || !st.region) return ''
  return `The right ${st.strip?.width ?? 0} px of your screen is kept for your panels while you’re live; the stream shows the ${st.region.width} × ${st.region.height} part on the left.`
}

// ---- The panels' page (drawn by WebView2 in the strip; data arrives as JSON messages) ----
//
// Top: private producer cues, then "For you" beside the stream deck. Middle: the tools, one
// tab at a time (Sound, Scenes, Quality, Banner helper, Agenda, Director). Bottom: the live chat with a box to answer it
// (clicking a line answers that person). The page sends only the checked actions of stripActionOf (and
// where its typing boxes are, which the strip program keeps for itself);
// the boxes and sliders are built once and only their values follow the feed, so a slider being
// dragged or a half-typed message is never thrown away by an update.
//
// Typing: the window never takes the keyboard from the game on a click, except a click in a typing box
// (chat, banners, agenda, bitrate, teleprompter script and marker, or a chat line to answer). The page
// reports where those are ({type:'typingBoxes'}, client pixels; rust-shell/strip typing_boxes_of) whenever
// the layout moves, and the window takes the keyboard only for a click inside one (owner 2026-11-21: "I
// can't actually type in the message box or in the AI helper box"). When the strip is too short for every
// panel, the panels give way and the reply and helper boxes stay pinned at the bottom of theirs, their
// lists scrolling above them (the owner's default, 2026-11-21).

export const STRIP_PAGE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Evani.Live panels</title>
<style>
:root{color-scheme:dark;--bg:#0d1017;--card:#161b26;--card2:#1c2331;--line:#262f40;--text:#e9edf5;--muted:#8d97ab;--accent:#ff4fa3;--blue:#2f6bff;--lime:#b6f23a;--orange:#ff7a1a;--violet:#8a4dff;--red:#ff3b30}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:15px/1.4 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;overflow:hidden}
#app{display:flex;flex-direction:column;height:100%;padding:12px;gap:10px;overflow-y:auto}
#top{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:10px;max-height:30vh;min-height:72px;flex:0 1 auto}
@media (max-width:560px){#top{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(60px,.8fr) minmax(88px,1.2fr);min-height:158px;max-height:38vh}}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
h2{margin:0;padding:10px 14px 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);display:flex;align-items:center;gap:8px;font-weight:600;user-select:none}
h2 .n{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--text);background:var(--card2);border-radius:999px;padding:1px 8px;font-size:12px;letter-spacing:0}
.dot{width:8px;height:8px;border-radius:50%;background:var(--muted)}.live .dot{background:var(--red);box-shadow:0 0 0 4px #ff3b3033}
.list{overflow-y:auto;padding:0 10px 10px;min-height:0;flex:1}
.list::-webkit-scrollbar,.pane::-webkit-scrollbar{width:8px}.list::-webkit-scrollbar-thumb,.pane::-webkit-scrollbar-thumb{background:var(--line);border-radius:8px}
.m{background:linear-gradient(90deg,#ff4fa338,#ff4fa314);border:1px solid #ff4fa388;border-radius:10px;padding:8px 10px;margin-top:8px;font-size:16px;cursor:pointer}.m.new{animation:in .3s ease-out}
.m .a,.c .a{font-weight:650;margin-right:6px;overflow-wrap:anywhere}.m .a{color:var(--accent)}
.m .t,.c .t{overflow-wrap:anywhere}
.m .w{float:right;color:var(--muted);font-size:12px;margin-left:8px}
.empty{color:var(--muted);padding:6px 4px 10px;font-size:14px}
#deck .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));grid-auto-rows:max-content;align-content:start;gap:6px;padding:0 10px 10px;overflow-y:auto;min-height:0}
button{font:inherit;color:inherit;cursor:pointer;background:var(--card2);border:1px solid var(--line);border-radius:10px;transition:transform .08s,border-color .15s,background .15s}
button:hover{border-color:#3a4760}button:active{transform:scale(.97)}button:disabled{opacity:.5;cursor:default;transform:none}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
#dg button{padding:8px 10px 6px;display:flex;flex-direction:column;gap:1px;min-height:42px;overflow:hidden;text-align:left}
#dg button .l{font-weight:650;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dg button .k{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dg button.scene.on{background:#2f6bff26;border-color:var(--blue)}#dg button.camera.on{background:#b6f23a1c;border-color:var(--lime)}
#dg button.mic.on{background:#b6f23a1c;border-color:var(--lime)}#dg button.mic:not(.on){background:#ff3b3022;border-color:var(--red)}
#dg button.layout{border-style:dashed}#dg button.layout.on{background:#2f6bff26;border-color:var(--blue)}
.sep{grid-column:1/-1;font-size:11px;color:var(--muted);letter-spacing:.06em;text-transform:uppercase;margin-top:2px}
#tools{max-height:36vh;min-height:150px;flex:0 1 auto}
#tools.setup{min-height:clamp(222px,30vh,330px)}
#chat{flex:1 1 0;min-height:170px}
#p-banner{display:flex;flex-direction:column;overflow:hidden}
#p-banner>*{flex:none}#p-banner>#bLines{flex:1 1 auto;min-height:0;overflow-y:auto}
.tabs{display:flex;gap:4px;padding:8px 10px 0;flex-wrap:wrap}
.tabs button{padding:5px 12px;border-radius:999px;font-size:13px;font-weight:600;color:var(--muted)}
.tabs button.on{background:#2f6bff26;border-color:var(--blue);color:var(--text)}
.pane{overflow-y:auto;padding:8px 10px 10px;min-height:0;flex:1}
#p-scenes button{font-size:13px;font-weight:600;padding:6px 11px}
#p-scenes .danger{color:#ffb6ad}
#scCurrent,#scQuestion{overflow-wrap:anywhere;color:var(--text);font-size:14px}
#scCurrent{flex:1 1 124px}
#scForm,#scConfirm,#scChoose{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px}
#scForm input{flex:1 1 140px}
#scTarget{flex:1 1 160px}
#scQuestion{flex:1 1 180px}
#scConfirm.active{border:1px solid var(--orange);padding:7px;border-radius:8px}
#scConfirm.active #scQuestion{color:#ffd2b0;font-weight:600}
#scBackgrounds{border-top:1px solid var(--line);margin-top:5px;padding-top:8px}
#scCameras{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(224px,100%),1fr));gap:7px}
#scCameras label{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;overflow-wrap:anywhere;font-weight:600;font-size:13px}
#scCameras select{font-weight:400}
.intro{background:#8a4dff26;border:1px solid var(--violet);border-radius:10px;padding:6px 10px;font-size:13px;margin-bottom:8px}
.row{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(70px,150px) 40px 112px;align-items:center;gap:6px 8px;padding:6px 0;border-bottom:1px solid var(--line)}
.row:last-child{border-bottom:0}.row>span:last-child{justify-self:end}
.row .name{font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row .name small{display:block;color:var(--muted);font-weight:400;font-size:11.5px}
.row .pc{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;min-width:38px;text-align:right}
@media (max-width:480px){.row{grid-template-columns:auto minmax(0,1fr) 40px auto}.row input[type=range]{grid-column:1/-1;grid-row:2}}
.sw{position:relative;width:38px;height:22px;border-radius:999px;padding:0;background:#3a2230;border-color:#ff3b3088;flex:none}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#e9edf5;transition:left .15s}
.sw.on{background:#b6f23a33;border-color:var(--lime)}.sw.on::after{left:18px}
.chip{font-size:12px;padding:3px 9px;border-radius:999px;white-space:nowrap}
.chip.on{background:#ff7a1a2a;border-color:var(--orange)}
input[type=range]{width:100%;accent-color:var(--blue);margin:0}
.line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--muted);padding:6px 0}
.line input[type=range]{flex:1;min-width:90px}
.q{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.q label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--muted)}
select,input[type=number],textarea,input[type=text]{font:inherit;font-size:14px;color:var(--text);background:var(--card2);border:1px solid var(--line);border-radius:8px;padding:6px 8px;min-width:0;width:100%}
.stat{font-size:12.5px;color:var(--muted);margin-top:8px;font-variant-numeric:tabular-nums}
.note{font-size:12.5px;color:#ffd2b0;margin-top:6px}
.bl{display:flex;flex-direction:column;gap:6px;margin-bottom:8px}
.bl div{font-size:13.5px;padding:6px 9px;border-radius:9px;overflow-wrap:anywhere}
.bl .you{background:var(--card2);align-self:flex-end;max-width:90%}.bl .helper{background:#2f6bff1f;border:1px solid #2f6bff55;max-width:95%}
form{display:flex;gap:6px;align-items:flex-end}
form textarea{resize:none;height:38px;max-height:90px}
form button,.act{padding:7px 14px;font-weight:650;white-space:nowrap}
.primary{background:var(--blue);border-color:var(--blue);color:#fff}
.small{font-size:12.5px;color:var(--muted)}
#chat .list{display:flex;flex-direction:column}
.c{padding:5px 6px;border-radius:8px;cursor:pointer}.c+.c{margin-top:2px}.c:hover{background:#ffffff0a}
.c.mention{background:#ff4fa314;box-shadow:inset 3px 0 0 var(--accent)}.c.mine .a{color:var(--lime)}.c.mine{cursor:default}
.c .a{color:#7fb0ff}
.composer{flex:none;padding:8px 10px 10px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:6px}
.to{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted)}.to b{color:var(--accent);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.to button{padding:0 7px;border-radius:999px;font-size:12px}
.warn{background:#ff7a1a22;border:1px solid #ff7a1a88;color:#ffd2b0;border-radius:10px;padding:8px 10px;font-size:13px;margin:0 10px 10px}
#producer{flex:none;padding:9px 10px;overflow-y:auto;margin-inline:-8px}
/* Reserve space when listening so a new cue cannot move a deck button under the pointer. */
#producer.active{height:clamp(282px,36vh,590px)}
#producer.active.largeType{height:clamp(330px,44vh,710px)}
@media (max-width:560px){
  #producer.active{height:clamp(334px,40vh,630px)}
  #producer.active.largeType{height:clamp(390px,48vh,760px)}
}
@media (min-width:561px) and (max-height:800px){#producer.active~#top{min-height:116px}}
.p-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.p-head h2{padding:0;color:var(--text);margin-right:auto}
#producer.active .dot{background:var(--lime)}
#pCost{font-size:12px;font-variant-numeric:tabular-nums;color:#afbbcf}
#producer button,#p-agenda button{padding:5px 11px;font-size:13px;font-weight:600;border-radius:8px}
#pSettings{display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;margin-top:5px}
#pSettings label{font-size:13px;display:flex;align-items:center;gap:5px;cursor:pointer}
#pSettings input{margin:0;accent-color:var(--blue)}
#pStatus,#pDisclosure{font-size:13px;overflow-wrap:anywhere;color:#b9c4d6}
#pStatus{flex:1;min-width:120px}
#pDisclosure{margin-top:5px;text-wrap:pretty}
#pSize{font-variant-numeric:tabular-nums}
#pCues{flex:1;margin:0;padding:0;list-style:none;overflow-y:auto;min-height:50px}
#pCues::-webkit-scrollbar{width:7px}
#pCues::-webkit-scrollbar-thumb{background:#465167;border-radius:8px}
#pCues:empty{min-height:0;font-size:20px}
#producer.active #pCues:empty::after{content:attr(data-idle);display:block;padding:10px 0;margin-top:8px;border-top:1px solid var(--line);overflow-wrap:anywhere;color:#b9c4d6}
#pCues li{padding:7px 0 3px;margin-top:3px;border-top:1px solid var(--line);font-size:28px;line-height:1.24;font-weight:550;overflow-wrap:anywhere}
#producer.smallType #pCues li{font-size:22px}
#producer.largeType #pCues li{font-size:36px}
#pCues b{color:#ffb97a;font-size:.78em;font-weight:700;margin-right:.45em;white-space:nowrap}
#pCues .chat{color:#8cbaff}
#pCues .try{color:var(--lime)}
#pPrompt[aria-expanded=true]{border-color:#72edc2;color:#85ffd5}
#teleprompter{--mint:#83ffd0;flex:none;margin-inline:-12px;border:0;border-radius:0;background:#080e15}
@media (max-width:440px){#teleprompter{margin-inline:-6px}}
#tEditor{padding:10px 12px;color:#b9c4d6;font-size:13px}
#tText,#tDraftPreview{display:block;resize:vertical;min-height:64px;max-height:28vh;margin:5px 0 7px}
#tPersonalize{margin:8px 0 10px}
#tDisclosure{flex:1;min-width:170px}
#tRewriteNote:not(:empty){margin:5px 0;color:var(--mint)}
#tCompare{margin:6px 0 10px}
#tDraftPreview{border-color:#72edc2}
#tTrack{overflow:hidden}
#tRail{position:relative;height:22px;cursor:ew-resize;touch-action:none;user-select:none;outline-offset:-2px}
#tRail:focus-visible{outline:2px solid var(--blue)}
#tRail::before{content:'';position:absolute;inset:8px 0 auto;height:1px;background:#31434d}
#tMarker{position:absolute;top:5px;width:22px;height:7px;transform:translateX(-50%);border-radius:8px;background:var(--mint)}
#tMarker::after{content:'';position:absolute;top:6px;left:5px;border:6px solid transparent;border-top-color:var(--mint)}
#tLine{display:flex;width:max-content;gap:.3em;white-space:nowrap;line-height:1.28;color:#fff;font-size:28px;font-weight:650}
#producer.smallType+#teleprompter #tLine{font-size:22px}
#producer.largeType+#teleprompter #tLine{font-size:36px}
#tLine span{unicode-bidi:isolate}
#tLine [aria-current=true]{color:var(--mint)}
@media(prefers-reduced-motion:no-preference){#tLine.following{transition:transform 100ms ease-out}}
#tControls{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:9px 12px}
#teleprompter button{font-size:13px;font-weight:650;border-radius:8px;padding:5px 10px}
#tPlay{min-width:65px;background:var(--mint);color:#082119}
#tMode{width:auto;max-width:100%;font-size:13px;font-weight:600;padding:5px 7px}
#tVoiceStatus{flex:1;min-width:148px;font-size:13px;color:#c0ccda}
#tControls label{display:flex;align-items:center;gap:7px;flex:1;min-width:155px;font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
#tSpeed{min-width:70px;flex:1;accent-color:var(--mint)}
#dStop{color:#ffd2b0;border-color:#ff7a1a88}
#dTab.armed::before{content:"";display:inline-block;width:7px;height:7px;background:var(--lime);border-radius:50%;margin-right:5px}
#p-director{font-size:13px;color:#b9c4d6;overflow-wrap:anywhere;scroll-padding-top:42px}
#dModes{position:sticky;top:-8px;display:grid;grid-template-columns:0.65fr 1fr 1.15fr;gap:4px;padding:8px 0 6px;background:var(--card);z-index:1}
#dModes button{padding:6px 2px;border-radius:8px;font-weight:600;color:var(--text)}
#dModes button[aria-pressed=true]{border-color:var(--blue);background:#2f6bff26}
#dModes #dOff[aria-pressed=false]{border-color:#ff7a1a88;color:#ffd2b0}
#dStatus{color:var(--text);font-weight:600}
#dDisclosure,#dHelp{margin:5px 0 0}
#dGroups{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(222px,100%),1fr));gap:10px;margin:9px 0 6px}
#dGroups h3{margin:0 0 5px;color:var(--text);font-size:13px}
#dGroups button{display:flex;width:100%;align-items:center;text-align:left;gap:8px;padding:6px 8px;border-radius:8px;margin-bottom:4px;color:var(--text)}
#dGroups button span{flex:1;min-width:0;overflow-wrap:anywhere;unicode-bidi:isolate}
#dGroups button b{flex:none;color:#b9c4d6;font-weight:600;font-size:12px}
#dGroups button[aria-pressed=true]{background:#b6f23a0a;border-color:#b6f23a66}
#dGroups button[aria-pressed=true] b{color:var(--lime)}
#dGroups button.missing b{color:#ffd2b0}
#dHelp{border-top:1px solid var(--line);padding-top:7px}
#aSummary{flex:1;min-width:75px;color:#b9c4d6;font-size:13px}
#aPlan .p-head{position:sticky;top:-8px;background:var(--card);padding:4px 0}
#gControls{display:flex;gap:6px;flex-wrap:wrap}
#gGuide{font-size:13px;border-bottom:1px solid var(--line);padding:5px 0;color:#b9c4d6;overflow-wrap:anywhere}
#gGuide summary{cursor:pointer;color:var(--text);font-weight:600}
#gGuide select{min-width:0;max-width:100%;flex:1 1 124px;padding:5px 7px;font-size:13px}
#gScript{resize:vertical;min-height:56px;max-height:22vh;display:block;margin:6px 0}
#gNote{color:var(--text);margin:3px 0}
#gGuide .line{padding:3px 0}
#aTemplates{padding:5px 0;border-bottom:1px solid var(--line);font-size:13px;color:#b9c4d6;overflow-wrap:anywhere}
#aTemplates summary{cursor:pointer;font-weight:600;color:var(--text)}
#aTemplates .line{display:flex;flex-wrap:wrap;gap:6px;padding:4px 0;color:var(--text)}
#aTemplates select,#aTemplates input{flex:1 1 112px;min-width:0;max-width:100%;font-size:13px;padding:6px 8px}
#aTemplates input{border-radius:8px;color:var(--text);border:1px solid var(--line);background:var(--bg)}
#aPage{padding:6px 0 7px;border-bottom:1px solid var(--line);font-size:13px;color:#b9c4d6;overflow-wrap:anywhere}
#aPage .line{padding:4px 0;gap:6px;color:var(--text)}
#aPage select{width:auto;max-width:100%;font-size:13px;padding:5px 7px}
#aPageNote{color:var(--text)}
#aTopics{padding:0;margin:6px 0 0;list-style:none}
#aTopics li{display:flex;align-items:center;border-radius:8px}
#aTopics li.now{background:#ff4fa31a}
#aTopics button{border:0;background:transparent;text-align:left;overflow-wrap:anywhere;padding:7px 9px}
#aTopics button:hover{background:#ffffff0b}
#aTopics button[aria-pressed]{min-width:34px;color:#afbbcf;font-size:16px}
#aTopics button[aria-pressed=true]{color:var(--lime)}
#aTopics .done button+button{color:#acb8ca;font-weight:400}
#aTopics button+button{flex:1;font-size:14px}
#aTopics button[aria-current=step]::before{content:'Now';font-weight:650;text-transform:uppercase;letter-spacing:.06em;font-size:11px;color:#ff77b7;margin-right:8px}
#aEditor label{display:block;color:#b9c4d6;font-size:13px;margin-top:5px}
#aText{display:block;margin:4px 0 6px;resize:vertical;min-height:60px;max-height:18vh}
#aIssue{overflow-wrap:anywhere}
@media (max-width:440px){
  #app{padding:6px;gap:6px}
  #producer{padding:7px;margin-inline:-4px}
  .tabs{padding:7px 6px 0;gap:3px}
  .tabs button{padding:5px 7px;font-size:12px}
}
.hide{display:none!important}
@keyframes in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
</style></head>
<body><div id="app">
<section id="producer" aria-label="Private producer">
<div class="p-head">
<h2><span class="dot"></span>Producer</h2>
<span id="pCost" title="Estimated API cost for this stream"></span>
<button type="button" class="hide" id="pSize"></button>
<button type="button" class="hide" id="pPrompt" aria-controls="teleprompter" aria-expanded="false">Teleprompter</button>
<button type="button" class="hide" id="dStop">Turn director off</button>
<button type="button" class="hide" id="pToggle" aria-describedby="pDisclosure pStatus">Start</button>
</div>
<div id="pSettings">
<span id="pStatus" role="status">Waiting for a private display…</span>
<label class="hide" id="pScreenLabel"><input type="checkbox" id="pScreen" aria-describedby="pDisclosure"><span id="pScreenText">Share on-air screen with GPT-Live (~1 fps)</span></label>
</div>
<div class="hide" id="pDisclosure"></div>
<ul id="pCues" tabindex="0" aria-live="polite" aria-label="Producer cues"></ul>
</section>
<section class="hide" id="teleprompter" aria-label="Private teleprompter">
<div id="tEditor">
<label for="tText">Private script · Only you see this</label>
<textarea id="tText" rows="3" placeholder="Type or paste your script…" spellcheck="false" autocomplete="off"></textarea>
<div class="p-head" id="tPersonalize">
<button type="button" id="tRewrite" aria-describedby="tDisclosure" disabled>Speak like me</button>
<span id="tDisclosure">Uses your Codex subscription. Sends this draft and your saved style guide. Transcripts stay on this computer.</span>
</div>
<div id="tRewriteNote" role="status"></div>
<div class="hide" id="tCompare">
<label for="tDraftPreview">Suggested wording</label>
<textarea id="tDraftPreview" rows="3" readonly spellcheck="false" autocomplete="off"></textarea>
<div class="p-head">
<button type="button" class="primary" id="tUseDraft">Use this draft</button>
<button type="button" id="tKeepOriginal">Keep original</button>
<span>Check product names, details and claims before saving.</span>
</div>
</div>
<div class="p-head">
<button type="button" class="primary" id="tSave">Save script</button>
<button type="button" id="tCancel">Cancel</button>
<span>Drag the mint marker under your camera.</span>
</div>
</div>
<div class="hide" id="tReader">
<div id="tTrack">
<div id="tRail" tabindex="0" role="slider" aria-label="Reading position under camera" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" title="Drag under your camera or use the arrow keys"><div id="tMarker"></div></div>
<div id="tLine"></div>
</div>
<div id="tControls">
<button type="button" id="tPlay">Play</button>
<button type="button" id="tRestart">Restart</button>
<select id="tMode" aria-label="Teleprompter pace"><option value="wpm">Words per minute</option><option value="voice">Follow my voice</option></select>
<label id="tPace"><input id="tSpeed" type="range" min="60" max="240" step="5" value="150" aria-label="Words per minute"><span id="tRate">150 WPM</span></label>
<span class="hide" id="tVoiceStatus" role="status"></span>
<button type="button" id="tEdit">Edit</button>
</div>
</div>
</section>
<div id="top">
<section id="mentions"><h2><span>For you</span><span class="n" id="mn">0</span></h2><div class="list" id="ml"></div></section>
<section id="deck"><h2 id="dh"><span class="dot"></span><span id="status">Stream deck</span></h2><div class="grid" id="dg"></div></section>
</div>
<section id="tools">
<div class="tabs" role="tablist" id="tabs">
<button type="button" role="tab" data-tab="sound" aria-controls="p-sound" aria-selected="true" class="on">Sound</button>
<button type="button" role="tab" data-tab="scenes" aria-controls="p-scenes" aria-selected="false" id="scTab" disabled>Scenes</button>
<button type="button" role="tab" data-tab="quality" aria-controls="p-quality" aria-selected="false">Quality</button>
<button type="button" role="tab" data-tab="banner" aria-controls="p-banner" aria-selected="false">Banner helper</button>
<button type="button" role="tab" data-tab="agenda" aria-controls="p-agenda" aria-selected="false" id="aTab" disabled>Agenda</button>
<button type="button" role="tab" data-tab="director" aria-controls="p-director" aria-selected="false" id="dTab" disabled>Director</button>
</div>
<div class="pane" id="p-sound" role="tabpanel">
<div class="intro hide" id="introNote">The intro video is playing: it is over everything, and the other sounds are silent until it ends.</div>
<div class="row" id="camRow"><button type="button" class="sw" id="camSw" aria-label="Camera on or off"></button><span class="name">Camera<small id="camName"></small></span><span></span><span></span><span></span></div>
<div id="sounds"></div>
<div class="line" id="duckLine"><span>Dip by</span><input type="range" id="duckAmt" min="3" max="40" step="1" aria-label="How far sounds dip while you talk"><span id="duckPc" class="pc"></span></div>
</div>
<div class="pane hide" id="p-scenes" role="tabpanel" aria-labelledby="scTab">
<div class="line">
<strong id="scCurrent"></strong>
<button type="button" id="scAdd">Add scene</button>
<button type="button" id="scRename">Rename</button>
<button type="button" id="scRemove" class="danger" aria-controls="scCleanup" aria-expanded="false">Delete scenes</button>
</div>
<form class="hide" id="scForm">
<input type="text" id="scName" maxlength="${SCENE_NAME_MAX}" aria-label="Scene name" placeholder="Scene name" autocomplete="off" required>
<button type="submit" class="primary" id="scSave">Save</button>
<button type="button" id="scCancel">Cancel</button>
</form>
<div class="hide" id="scCleanup">
<div id="scChoose">
<select id="scTarget" aria-label="Scene to delete" aria-describedby="scHelp"></select>
<button type="button" id="scDone">Done</button>
</div>
<div class="hide" id="scConfirm" role="group" aria-labelledby="scQuestion">
<span id="scQuestion" role="status"></span>
<button type="button" class="danger" id="scDelete">Delete scene</button>
<button type="button" id="scKeep">Cancel</button>
</div>
</div>
<div class="small" id="scHelp"></div>
<div id="scBackgrounds">
<div id="scCameras"></div>
<div class="stat" id="scBackgroundNote"></div>
</div>
</div>
<div class="pane hide" id="p-quality" role="tabpanel">
<div class="q">
<label>Size<select id="qH"></select></label>
<div class="stat" id="qBit"></div>
</div>
<div class="stat" id="qStat"></div>
<div class="note hide" id="qNote"></div>
</div>
<div class="pane hide" id="p-banner" role="tabpanel">
<div class="small" id="bNow"></div>
<div class="bl" id="bLines"></div>
<form id="bForm"><textarea id="bText" maxlength="600" placeholder="Ask for a change: bigger names, a blue theme, show the viewer count…" aria-label="Ask the banner helper"></textarea><button type="submit" class="primary" id="bSend">Send</button></form>
<div class="line"><span id="bWords"></span><span style="flex:1"></span><button type="button" class="act hide" id="bStop">Stop</button><button type="button" class="act hide" id="bUndo">Undo</button></div>
</div>
<div class="pane hide" id="p-director" role="tabpanel" aria-labelledby="dTab">
<div id="dModes" role="group" aria-label="Director mode" aria-describedby="dDisclosure">
<button type="button" id="dOff" aria-pressed="true">Off</button>
<button type="button" id="dVoice" aria-pressed="false" disabled>Voice only</button>
<button type="button" id="dAuto" aria-pressed="false" disabled>Auto + voice</button>
</div>
<div id="dStatus" role="status"></div>
<p id="dDisclosure">Allow up to four of each for this stream. Any allowed source can go on air. With screen sharing on, GPT-Live sees all allowed sources while directing, including those off air.</p>
<div id="dGroups">
<div><h3>Cameras · Camera 1 is you</h3><div id="dCameras"></div></div>
<div><h3>Screens &amp; windows</h3><div id="dScreens"></div></div>
</div>
<p id="dHelp">Voice only follows your cues. Auto + voice can also switch shots on its own. Say “Zoom in on me for a second”, “Just me” or “Back to screen”. “Hold shot” pauses automatic cuts until you choose Auto again.</p>
</div>
<div class="pane hide" id="p-agenda" role="tabpanel" aria-labelledby="aTab">
<div id="aPlan">
<div class="p-head">
<span id="aSummary"></span>
<button type="button" id="aEdit">Edit</button>
<button type="button" class="primary" id="aNext">Done &amp; next</button>
<div class="hide" id="gControls">
<button type="button" class="hide" id="gInteract">Use window</button>
<button type="button" class="hide" id="gAway">Step away</button>
<button type="button" class="primary" id="gNext">Start</button>
</div>
</div>
<div id="gGuide" class="hide">
<div id="gNote" role="status"></div>
<details id="gSetup">
<summary>Set up segments</summary>
<div class="line"><select id="gTopic" aria-label="Segment"></select><select id="gTarget" aria-label="Full-screen shot"></select></div>
<div id="gHint"></div>
<textarea id="gScript" aria-label="Segment script" rows="2" placeholder="Optional private script for this segment"></textarea>
<div>Script edits here last until you close the panel. Allow all sources in Director before assigning shots.</div>
<div class="line"><button type="button" id="gCheck">Check setup</button><button type="button" id="gDone">Done</button></div>
</details>
</div>
<details class="hide" id="aTemplates">
<summary id="atSummary">Templates</summary>
<div class="line" id="atPick">
<select id="atSelect" aria-label="Agenda template"></select>
<button type="button" id="atUse">Use</button>
</div>
<div class="line" id="atCreate">
<input type="text" maxlength="60" id="atName" aria-label="Template name" placeholder="Template name" autocomplete="off" spellcheck="false">
<button type="button" id="atSave">Save template</button>
</div>
<div class="line" id="atManage">
<button type="button" id="atReplace">Update from agenda</button>
<button type="button" id="atDelete">Delete</button>
<button type="button" id="atNew">New</button>
</div>
<div class="line" id="atCheck">
<span id="atQuestion"></span>
<button type="button" id="atConfirm">Confirm</button>
<button type="button" id="atCancel">Cancel</button>
</div>
<div id="atNote" role="status"></div>
</details>
<div class="hide" id="aPage">
<div>Private agenda · Say “OK, agenda today”</div>
<div class="line">
<select id="aStyle" aria-label="Agenda design"><option value="producer">Producer</option><option value="codex">Codex</option></select>
<button type="button" id="aOpen">Open page</button>
<button type="button" id="aExport">Save HTML</button>
</div>
<div>Saved HTML includes links. Opened links can appear in a shared browser. Codex design sends branding, title and topics to Codex.</div>
<div id="aPageNote" role="status"></div>
</div>
<ol id="aTopics"></ol>
</div>
<div class="hide" id="aEditor">
<label for="aText">One topic per line · Up to ${TOPIC_LIMIT} topics<br>Optional link · Topic | https://example.com</label>
<textarea id="aText" rows="4" placeholder="Introduce the challenge&#10;Try a prompt from chat&#10;Compare the results" spellcheck="false"></textarea>
<div class="p-head">
<button type="button" id="aSave" class="primary">Save agenda</button>
<button type="button" id="aCancel">Cancel</button>
</div>
</div>
<div class="note hide" id="aIssue" role="alert"></div>
</div>
</section>
<section id="chat"><h2><span>Live chat</span><span class="n" id="cn">0</span></h2><div class="warn hide" id="fs"></div><div class="list" id="cl"></div>
<div class="composer"><div class="to hide" id="to"><span>Replying to</span><b id="toName"></b><button type="button" id="toX" aria-label="Don’t reply to them">×</button></div>
<form id="cForm"><textarea id="cText" maxlength="200" placeholder="Reply in the live chat…" aria-label="Reply in the live chat"></textarea><button type="submit" class="primary" id="cSend">Send</button></form>
<div class="small" id="cNote"></div></div>
</section>
</div>
<script>
(function(){
var wv = window.chrome && window.chrome.webview;
function $(id){return document.getElementById(id)}
function el(tag, cls, text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function send(m){ if(wv) wv.postMessage(m); if(window.__sent) window.__sent.push(m) }
function ago(at){var s=Math.max(0,Math.round((Date.now()-at)/1000));return s<60?s+'s':Math.round(s/60)+'m'}
var stick = true, last = null, seenM = {}, tab = 'sound', soundsKey = '', replyTo = '';
var cl = $('cl');
cl.addEventListener('scroll', function(){ stick = cl.scrollHeight - cl.scrollTop - cl.clientHeight < 40 });
// tabs
var tabs = document.querySelectorAll('#tabs button');
function selectTab(name){
  tab = name;
  $('tools').classList.toggle('setup',tab === 'agenda' || tab === 'director' || tab === 'scenes');
  if(tab !== 'scenes' && sceneEdit === 'remove') editScene('');
  tabs.forEach(function(b){
    var selected = name === b.dataset.tab;
    b.classList.toggle('on', selected);
    b.setAttribute('aria-selected', String(selected));
    $('p-'+b.dataset.tab).classList.toggle('hide', !selected);
  });
  if(tab === 'agenda') revealCurrent();
  boxesSoon();
}
tabs.forEach(function(b){ b.addEventListener('click', function(){ selectTab(b.dataset.tab) }) });
// Only the private WebView consumes this feed. Never put a cue in chat or the banner composer.
function producer(){ return last && last.producer }
function askProducer(action){ if(producer()) send({type:'producer', action:action}) }
$('pToggle').addEventListener('click',function(){
  var p = producer();
  if(p) askProducer({type:'enable', on:!p.enabled});
});
$('pScreen').addEventListener('change',function(){ askProducer({type:'screen', on:$('pScreen').checked}) });
// The text size is a local display choice, never part of a producer command.
var cueSize = 28;
function setCueSize(size){
  cueSize = size;
  $('producer').classList.toggle('smallType',size === 22);
  $('producer').classList.toggle('largeType',size === 36);
  $('pSize').textContent = 'Aa '+size;
  $('pSize').title = 'Change cue size · '+size+' px · Choose 22, 28 or 36';
  $('pSize').setAttribute('aria-label',$('pSize').title);
  measurePrompt();
  boxesSoon();
}
$('pSize').addEventListener('click',function(){setCueSize(cueSize === 28 ? 36 : cueSize === 36 ? 22 : 28)});
setCueSize(cueSize);
var cueKey = '', cueTimeout;
function drawCues(cues){
  var key = JSON.stringify(cues);
  if(key === cueKey) return;
  cueKey = key;
  clearTimeout(cueTimeout);
  var list = $('pCues');
  list.textContent = '';
  list.scrollTop = 0;
  var labels = {check:'Check', chat:'Chat', try:'Try this'};
  cues.slice(0,3).forEach(function(cue){
    var li = el('li');
    li.append(el('b',cue.kind,labels[cue.kind]), el('span','',cue.text));
    list.appendChild(li);
  });
  // The host expires cues too. Never leave them pinned if the connection stalls.
  if(cues.length) cueTimeout = setTimeout(function(){ list.textContent = ''; boxesSoon() },15000);
}
// Matching stays inside the private WebView. Only the explicit rewrite
// button sends any script text to the host. A draft never starts playback.
var tOpen = false, tEditing = true, tScript = '', tDraft = '', tWords = [], tCenters = [];
var tAnchor = .5, tMarker = 0, tProgress = 0, tHighlight = -1, tWpm = 150, tFrame = 0, tLast;
var makeFollower = (${createVoiceFollower.toString()});
var tVoice = false, tArmed = false, tFollower = null, tToken = 0;
function restorePromptSettings(prefs){
  if(tOpen || !prefs) return;
  tVoice = prefs.mode === 'voice';
  $('tMode').value = tVoice ? 'voice' : 'wpm';
  if(typeof prefs.anchor==='number' && prefs.anchor>=0 && prefs.anchor<=1) tAnchor=prefs.anchor;
  if(Number.isInteger(prefs.wpm) && prefs.wpm>=60 && prefs.wpm<=240) {
    tWpm=prefs.wpm;
    $('tSpeed').value=String(tWpm);
    $('tRate').textContent=tWpm+' WPM';
  }
}
// Migrate the old browser setting where available. NavigateToString in the
// native panel has no stable origin, so the host keeps these three values.
try { restorePromptSettings(JSON.parse(localStorage.getItem('evani-reader-settings') || '{}')) } catch {}
var tSaveTimer;
function rememberPromptSettings(){
  clearTimeout(tSaveTimer);
  tSaveTimer = setTimeout(function(){
    send({type:'readerSettings',settings:{anchor:tAnchor,wpm:tWpm,mode:tVoice?'voice':'wpm'}});
  },150);
}
function canFollowVoice(){
  var p = producer();
  return !!(tVoice && tArmed && tOpen && !tEditing && !document.hidden && p && last.live && p.enabled && p.active && p.listening);
}
function stopFollowing(){
  if(!tFollower) return;
  tFollower = null;
  send({type:'followVoice',token:0});
}
function syncVoice(){
  var p = producer();
  if(!canFollowVoice()) stopFollowing();
  else if(!tFollower){
    tFollower = makeFollower(tScript,Math.floor(tProgress));
    send({type:'followVoice',token:++tToken});
  }
  $('tLine').classList.toggle('following',!!tFollower);
  $('tPace').classList.toggle('hide',tVoice);
  $('tVoiceStatus').classList.toggle('hide',!tVoice);
  if(!tVoice || !tOpen || tEditing) return;
  var hint = tFollower ? 'Following your voice' :
    !last.live ? 'Waiting for the stream and Producer.' :
    p && (!p.ready || p.cost >= ${PRODUCER_LIMIT}) ? 'Producer unavailable. Use words per minute.' :
    !p || !p.enabled ? 'Waiting for Producer. Press Start above.' :
    p.listening ? 'Ready to follow' :
    'Waiting · '+p.status;
  if($('tVoiceStatus').textContent !== hint) $('tVoiceStatus').textContent = hint;
}
function followSpeech(m){
  if(!tFollower || !canFollowVoice() || m.token !== tToken ||
     typeof m.text !== 'string' || !m.text.length || m.text.length > 4096 ||
     typeof m.boundary !== 'boolean' || !Number.isSafeInteger(m.at) || Math.abs(Date.now()-m.at)>2500) return;
  var next = tFollower.push(m.text,m.boundary);
  if(next <= Math.floor(tProgress)) return;
  tProgress = Math.min(tWords.length,next+.5);
  paintPrompt();
  if(tProgress >= tWords.length) pausePrompt();
}
function paintPrompt(){
  if(!tCenters.length) return;
  // Hold for half a beat at each end for one full interval per word.
  var at = Math.max(0,Math.min(tCenters.length-1,tProgress-.5));
  var i = Math.floor(at), next = Math.min(i+1,tCenters.length-1);
  var f = Math.max(0,Math.min(1,(at-i-.25)*2));
  var x = tCenters[i] + (tCenters[next]-tCenters[i])*f*f*(3-2*f);
  $('tLine').style.transform = 'translateX('+(tMarker-x)+'px)';
  var active = Math.round(at);
  if(active !== tHighlight){
    if(tHighlight >= 0) tWords[tHighlight].setAttribute('aria-current','false');
    tWords[active].setAttribute('aria-current','true');
    tHighlight = active;
  }
}
function alignPrompt(){
  if(!tOpen || tEditing) return;
  var r = $('tRail').getBoundingClientRect();
  // Centre on the complete strip, even with a scrollbar or wrapped controls.
  tMarker = Math.min(r.width-11,Math.max(11,window.innerWidth*tAnchor-r.left));
  $('tMarker').style.left = tMarker+'px';
  $('tRail').setAttribute('aria-valuenow',String(Math.round(tAnchor*10000)/100));
  paintPrompt();
}
function measurePrompt(){
  if(!tOpen || tEditing) return;
  var left = $('tLine').getBoundingClientRect().left;
  tCenters = tWords.map(function(word){
    var r = word.getBoundingClientRect();
    return r.left-left+r.width/2;
  });
  alignPrompt();
}
function pausePrompt(){
  if(tFrame) cancelAnimationFrame(tFrame);
  if(tFrame && tProgress > 0 && tProgress < tWords.length){
    tProgress = Math.floor(tProgress)+.5;
    paintPrompt();
  }
  tFrame = 0;
  tLast = undefined;
  tArmed = false;
  syncVoice();
  $('tPlay').textContent = 'Play';
}
function movePrompt(now){
  if(!producer() || !tOpen || tEditing || document.hidden) return pausePrompt();
  // A suspended WebView should not skip a sentence when it wakes up.
  var elapsed = tLast === undefined ? 0 : Math.min(100,now-tLast);
  tLast = now;
  tProgress = Math.min(tWords.length,tProgress+elapsed*tWpm/60000);
  paintPrompt();
  if(tProgress >= tWords.length) return pausePrompt();
  tFrame = requestAnimationFrame(movePrompt);
}
var tRewriteId = 0, tRequest = null, tTimeout;
var unsafeDraft = (${unsafeScript.toString()});
function editingPrivately(){
  return tOpen && tEditing && producer() && !document.hidden && !last.fullscreen;
}
function clearRewrite(note){
  if(tRequest) send({type:'readerRewrite',token:0});
  tRequest = null;
  clearTimeout(tTimeout);
  $('tDraftPreview').value = '';
  $('tCompare').classList.toggle('hide',true);
  $('tPersonalize').classList.toggle('hide',false);
  $('tRewriteNote').textContent = note || '';
  $('tRewrite').disabled = !$('tText').value.trim();
  $('tSave').disabled = false;
  boxesSoon();
}
$('tText').addEventListener('input',function(){ clearRewrite() });
$('tRewrite').addEventListener('click',function(){
  if(!editingPrivately() || tRequest) return;
  var script = $('tText').value;
  if(!script.trim()) return;
  if(new TextEncoder().encode(JSON.stringify(script)).length > ${scriptBytes})
    return clearRewrite('Shorten the script for Codex. You can still save it as written.');
  if(unsafeDraft(script)) return clearRewrite('Remove credentials or hidden characters before rewriting.');
  tRequest = {type:'readerRewrite',token:++tRewriteId,script:script};
  $('tRewrite').disabled = true;
  $('tRewriteNote').textContent = 'Writing a draft with Codex…';
  tTimeout = setTimeout(function(){ clearRewrite('No draft received. Your script is unchanged.') },150000);
  send(tRequest);
});
function showRewrite(s){
  if(!tRequest || s.token !== tRequest.token) return;
  var current = tRequest.script === $('tText').value && editingPrivately();
  tRequest = null;
  clearRewrite(current && s.note);
  if(!current || typeof s.draft !== 'string' || !s.draft.trim() || unsafeDraft(s.draft)) return;
  $('tDraftPreview').value = s.draft;
  $('tCompare').classList.toggle('hide',false);
  $('tPersonalize').classList.toggle('hide',true);
  $('tRewrite').disabled = true;
  $('tSave').disabled = true;
}
$('tKeepOriginal').addEventListener('click',function(){ clearRewrite() });
$('tUseDraft').addEventListener('click',function(){
  if(!editingPrivately() || !$('tDraftPreview').value) return;
  $('tText').value = $('tDraftPreview').value;
  clearRewrite('Edit the draft or choose Save script to keep it.');
});
function showPrompt(open,edit){
  pausePrompt();
  if(tOpen && tEditing) tDraft = $('tText').value;
  tOpen = open && !!producer();
  tEditing = edit;
  $('pPrompt').setAttribute('aria-expanded',String(tOpen));
  $('teleprompter').classList.toggle('hide',!tOpen);
  $('tReader').classList.toggle('hide',tEditing || !tOpen);
  $('tEditor').classList.toggle('hide',!tEditing || !tOpen);
  $('tText').value = tOpen && edit ? tDraft : '';
  clearRewrite();
  $('tLine').textContent = '';
  tWords = [];
  tCenters = [];
  tHighlight = -1;
  if(tOpen && !edit){
    tScript.trim().split(/\\s+/u).forEach(function(word){
      var span = el('span','',word);
      $('tLine').appendChild(span);
      tWords.push(span);
    });
    measurePrompt();
    syncVoice();
  }
  boxesSoon();
}
$('pPrompt').addEventListener('click',function(){ showPrompt(!tOpen,tEditing) });
$('tEdit').addEventListener('click',function(){ tDraft = tScript; showPrompt(true,true) });
$('tCancel').addEventListener('click',function(){ $('tText').value = tScript; showPrompt(!!tScript,!tScript) });
$('tSave').addEventListener('click',function(){
  tScript = $('tText').value.trim();
  if(gReader && gIndex >= 0){
    gScripts[gIndex] = tScript;
    if(gTopic === gIndex) $('gScript').value = tScript;
  }
  tProgress = 0;
  showPrompt(!!tScript,!tScript);
});
$('tPlay').addEventListener('click',function(){
  if(tFrame || tArmed) return pausePrompt();
  if(!tOpen || tEditing || !producer()) return;
  if(tProgress >= tWords.length) tProgress = 0;
  paintPrompt();
  $('tPlay').textContent = 'Pause';
  if(tVoice){
    tArmed = true;
    return syncVoice();
  }
  tFrame = requestAnimationFrame(movePrompt);
});
$('tRestart').addEventListener('click',function(){
  stopFollowing();
  tProgress = 0;
  tLast = undefined;
  paintPrompt();
  syncVoice();
});
$('tMode').addEventListener('change',function(){
  pausePrompt();
  tVoice = $('tMode').value === 'voice';
  rememberPromptSettings();
  syncVoice();
  boxesSoon();
});
$('tSpeed').addEventListener('input',function(){
  tWpm = Number($('tSpeed').value);
  rememberPromptSettings();
  $('tRate').textContent = tWpm+' WPM';
});
function placePrompt(x){
  tAnchor = Math.max(0,Math.min(1,x/window.innerWidth));
  rememberPromptSettings();
  alignPrompt();
}
$('tRail').addEventListener('pointerdown',function(e){
  if(e.button !== 0) return;
  $('tRail').setPointerCapture(e.pointerId);
  placePrompt(e.clientX);
});
$('tRail').addEventListener('pointermove',function(e){
  if($('tRail').hasPointerCapture(e.pointerId)) placePrompt(e.clientX);
});
$('tRail').addEventListener('keydown',function(e){
  var x = $('tRail').getBoundingClientRect().left+tMarker, step = e.shiftKey ? 10 : 1;
  if(e.key === 'ArrowLeft' || e.key === 'ArrowDown') x -= step;
  else if(e.key === 'ArrowRight' || e.key === 'ArrowUp') x += step;
  else if(e.key === 'Home') x = 0;
  else if(e.key === 'End') x = window.innerWidth;
  else return;
  e.preventDefault();
  placePrompt(x);
});
document.addEventListener('visibilitychange',function(){
  if(document.hidden){ pausePrompt(); clearRewrite() }
});
window.addEventListener('resize',measurePrompt);
if(window.ResizeObserver) new ResizeObserver(measurePrompt).observe($('tTrack'));
// Read consent from the current host feed. Never check a new source by
// default or let a stale source button on a detached row approve a device.
var directorKey = '', sourceRevision = 0;
function drawSourceGroup(box, sources, kind, canAdd){
  var group = sources.filter(function(s){ return s.kind === kind });
  var full = group.filter(function(s){ return !!s.slot }).length >= 4;
  box.textContent = group.length ? '' : 'None available';
  group.forEach(function(s){
    var selected = !!s.slot, camera = kind === 'camera';
    var number = (camera ? 'Camera ' : 'Screen ')+s.slot+(camera && s.slot === 1 ? ' · Host' : '');
    var label = selected ? number : full ? 'Limit reached' : '+ Allow';
    var button = el('button',s.ready === false ? 'missing' : '');
    button.type = 'button';
    button.disabled = !selected && (full || !canAdd || s.ready === false);
    button.setAttribute('aria-pressed',String(selected));
    button.title = (selected ? 'Remove ' + number : 'Allow for this stream') + ' · ' + s.title;
    button.append(el('span','',s.title), el('b','',s.ready === false ? (selected ? 'Remove · Offline' : 'Offline') : label));
    var revision = sourceRevision;
    button.addEventListener('click',function(){
      if(button.disabled || revision !== sourceRevision || tab !== 'director') return;
      askProducer({type:'directorSource',id:s.id,on:!selected});
    });
    box.appendChild(button);
  });
}
function switchDirector(mode){
  var p = producer();
  if(!p || !p.director) return;
  if(mode !== 'off' && (tab !== 'director' || (mode === 'auto' ? $('dAuto') : $('dVoice')).disabled)) return;
  askProducer({type:'director', mode:mode});
}
$('dOff').addEventListener('click',function(){ switchDirector('off') });
$('dStop').addEventListener('click',function(){ switchDirector('off') });
$('dVoice').addEventListener('click',function(){ switchDirector('voice') });
$('dAuto').addEventListener('click',function(){ switchDirector('auto') });
function drawDirector(p){
  var d = p && p.director, armed = !!d && d.mode !== 'off';
  $('dTab').disabled = !d;
  $('dTab').classList.toggle('armed',armed);
  $('dStop').classList.toggle('hide',!armed);
  var label = armed ? 'Share on-air screen + allowed sources with GPT-Live' : 'Share on-air screen with GPT-Live (~1 fps)';
  if($('pScreenText').textContent !== label) $('pScreenText').textContent = label;
  if(!d){
    if(tab === 'director') selectTab('sound');
    directorKey = '';
    $('dVoice').disabled = $('dAuto').disabled = true;
    $('dCameras').textContent = $('dScreens').textContent = $('dStatus').textContent = '';
    return;
  }
  var canAdd = !!(p.guided || (last.live && p.ready && p.cost < ${PRODUCER_LIMIT}));
  var selected = d.sources.some(function(s){ return !!s.slot });
  var offline = d.sources.some(function(s){ return s.slot && s.ready === false });
  var connected = last.live && p.ready && p.cost < ${PRODUCER_LIMIT} && p.enabled && p.active && d.ready;
  $('dOff').setAttribute('aria-pressed',String(!armed));
  $('dVoice').setAttribute('aria-pressed',String(d.mode === 'voice'));
  $('dAuto').setAttribute('aria-pressed',String(d.mode === 'auto'));
  $('dVoice').disabled = !selected || offline || !connected;
  $('dAuto').disabled = $('dVoice').disabled || !p.screen;
  var status = !canAdd ? p.status : !selected ? 'Choose a camera or screen below.' :
    offline ? 'Remove or reconnect offline sources.' : !p.enabled ? 'Start Producer above to direct shots.' : !connected ? p.status :
    !p.screen ? 'Turn on screen sharing above for Auto + voice.' : '';
  var message = [d.status, status].filter(Boolean).join(' · ');
  if($('dStatus').textContent !== message) $('dStatus').textContent = message;
  var key = JSON.stringify([canAdd, d.sources]);
  if(key === directorKey) return;
  directorKey = key;
  sourceRevision++;
  drawSourceGroup($('dCameras'),d.sources,'camera',canAdd);
  drawSourceGroup($('dScreens'),d.sources,'screen',canAdd);
}
function drawProducer(p){
  $('pPrompt').classList.toggle('hide',!p);
  if(!p && tOpen) showPrompt(false,tEditing);
  if(last.fullscreen && tArmed) pausePrompt();
  if(last.fullscreen && (tRequest || $('tDraftPreview').value)) clearRewrite();
  if(tOpen) syncVoice();
  drawDirector(p);
  drawAgendaPage(p);
  $('aTab').disabled = !p;
  $('producer').classList.toggle('active', !!p && p.active);
  $('pToggle').classList.toggle('hide', !p);
  $('pSize').classList.toggle('hide', !p);
  $('pScreenLabel').classList.toggle('hide', !p || !p.ready);
  $('pDisclosure').classList.toggle('hide', !p || !p.ready || p.enabled);
  var status = p ? p.status : 'Producer hidden until Dynamic is private again.';
  if(p && p.active && p.screen && p.screenAvailable === false) status += ' · Screen unavailable, audio continues';
  if($('pStatus').textContent !== status) $('pStatus').textContent = status;
  $('pCost').textContent = p ? '$'+p.cost.toFixed(2)+' / $${PRODUCER_LIMIT}' : '';
  drawCues(p && p.active ? p.cues : []);
  if(!p){
    $('pCues').setAttribute('data-idle','');
    if(tab === 'agenda') selectTab('sound');
    return;
  }
  $('pToggle').textContent = p.enabled ? 'Pause' : 'Start';
  $('pToggle').disabled = !p.enabled && (!last.live || !p.ready || p.cost >= ${PRODUCER_LIMIT});
  $('pToggle').className = p.enabled ? '' : 'primary';
  $('pDisclosure').textContent = 'Start sends live PC mic audio, filtered chat, stream title and agenda topics (now and next) to OpenAI’s GPT-Live-1.2. Only you see the cues. Limit of $${PRODUCER_LIMIT} per stream.';
  $('pScreen').checked = p.screen;
  $('pScreen').disabled = !last.live && !p.screen;
  var current = p.agenda.topics[p.agenda.current];
  $('pCues').setAttribute('data-idle', current ? 'Now · '+current : 'Cues appear here when there’s something to add.');
  drawAgenda(p.agenda);
  drawGuided(p);
}
// The isolated WebView never navigates. The main process owns the private
// page, its link permissions and the file chooser for exports.
function drawAgendaPage(p){
  drawAgendaTemplates(p);
  var page = p && p.agendaPage;
  $('aPage').classList.toggle('hide',!page);
  if(!page){ $('aPageNote').textContent = ''; return }
  if($('aStyle').value !== page.style) $('aStyle').value = page.style;
  $('aStyle').disabled = !!(page.busy || pendingAgenda);
  var label = page.visible ? 'Close page' : 'Open page';
  if($('aOpen').textContent !== label) $('aOpen').textContent = label;
  $('aExport').disabled = !!(page.busy || pendingAgenda || !p.agenda.topics.length);
  $('aOpen').disabled = !page.visible && $('aExport').disabled;
  if($('aPageNote').textContent !== page.note) $('aPageNote').textContent = page.note;
}
$('aStyle').addEventListener('change',function(){
  var page = producer() && producer().agendaPage;
  if(page && !$('aStyle').disabled) askProducer({type:'agendaPage',visible:page.visible,style:$('aStyle').value});
});
$('aOpen').addEventListener('click',function(){
  var page = producer() && producer().agendaPage;
  if(page && !$('aOpen').disabled) askProducer({type:'agendaPage',visible:!page.visible,style:page.style});
});
$('aExport').addEventListener('click',function(){
  var page = producer() && producer().agendaPage;
  if(page && !$('aExport').disabled) askProducer({type:'saveAgenda',style:page.style});
});
// Only names cross the template control channel. The native host stores
// each template and applies it to the private agenda with fresh progress.
var atKey = '', atConfirming = '', atPending, atTimer, atNote = '';
function drawAgendaTemplates(p){
  var t = p && p.agendaTemplates;
  $('aTemplates').classList.toggle('hide',!t);
  if(!t){
    clearTimeout(atTimer);
    atKey = atConfirming = atNote = $('atName').value = $('atSelect').textContent = '';
    atPending = undefined;
    $('aTemplates').open = false;
    return;
  }
  var key = JSON.stringify(t.names), list = $('atSelect');
  if(key !== atKey){
    var before = list.value;
    list.textContent = '';
    var first = el('option','','Choose a template');
    first.value = '';
    list.appendChild(first);
    t.names.forEach(function(name){
      var option = el('option','',name);
      option.value = name;
      list.appendChild(option);
    });
    list.value = t.names.includes(before) ? before : '';
    $('atSummary').textContent = 'Templates'+(t.names.length ? ' · '+t.names.length : '');
    atKey = key;
  }
  if(atPending && atPending.request === t.request){
    clearTimeout(atTimer);
    if(t.ok && atPending.op === 'save'){ list.value = atPending.name; $('atName').value = '' }
    if(t.ok && atPending.op === 'delete') list.value = '';
    atNote = t.note;
    atPending = undefined;
  }
  var busy = !!(atPending || pendingAgenda), selected = list.value, canSave = !!p.agenda.topics.length;
  $('atPick').classList.toggle('hide',!t.names.length);
  $('atManage').classList.toggle('hide',!selected || !!atConfirming);
  $('atCreate').classList.toggle('hide',!!selected || !canSave);
  $('atCheck').classList.toggle('hide',!atConfirming);
  $('atQuestion').textContent = atConfirming ? (atConfirming === 'delete' ? 'Delete' : 'Replace')+' “'+selected+'”?' : '';
  list.disabled = $('atName').disabled = $('atDelete').disabled = $('atNew').disabled = busy;
  $('atUse').disabled = busy || !selected || !!atConfirming;
  $('atReplace').disabled = busy || !canSave;
  $('atSave').disabled = busy || !$('atName').value.trim();
  $('atNote').textContent = atNote || (!t.request && t.note) || (selected ? 'Use replaces the agenda and resets progress.' :
    canSave ? 'Save topics and links in this project.' : 'Save your agenda to make a template.');
}
function chooseTemplate(confirm){
  atNote = '';
  atConfirming = confirm || '';
  drawAgendaTemplates(producer());
  boxesSoon();
}
function requestTemplate(op){
  var p = producer(), name = op === 'save' ? $('atName').value.trim() : $('atSelect').value;
  if(!op || !p || !p.agendaTemplates || atPending || pendingAgenda || !name || tab !== 'agenda') return;
  var request = Math.max(Date.now(), (p.agendaTemplates.request || 0) + 1);
  atPending = {type:'agendaTemplate',op:op,name:name,request:request};
  atConfirming = '';
  atNote = 'Updating…';
  drawAgendaTemplates(p);
  atTimer = setTimeout(function(){
    atPending = undefined;
    atNote = 'Update not confirmed. Check the template list.';
    drawAgendaTemplates(producer());
  },4000);
  askProducer(atPending);
}
$('aTemplates').addEventListener('toggle',function(){ chooseTemplate() });
$('atSelect').addEventListener('change',function(){ chooseTemplate() });
$('atName').addEventListener('input',function(){ chooseTemplate() });
$('atNew').addEventListener('click',function(){ $('atSelect').value = ''; chooseTemplate() });
$('atUse').addEventListener('click',function(){ requestTemplate('use') });
$('atSave').addEventListener('click',function(){ requestTemplate('save') });
$('atDelete').addEventListener('click',function(){ chooseTemplate('delete') });
$('atReplace').addEventListener('click',function(){ chooseTemplate('replace') });
$('atConfirm').addEventListener('click',function(){ requestTemplate(atConfirming) });
$('atCancel').addEventListener('click',function(){ chooseTemplate() });
// Save edits only after the host acknowledges them. Older strip helpers drop messages over 4 KiB.
var agendaKey = '', pendingAgenda = '', agendaTimeout;
function agendaNote(text){
  $('aIssue').textContent = text;
  $('aIssue').classList.toggle('hide', !text);
}
function editor(open){
  $('aPlan').classList.toggle('hide', open);
  $('aEditor').classList.toggle('hide', !open);
  agendaNote('');
  $('p-agenda').scrollTop = 0;
  boxesSoon();
}
var parseAgendaLines = (${agendaTools.toString()})().parseAgendaLines;
function agendaId(a){ return JSON.stringify([a.topics,a.done,a.current,a.links]) }
function saveAgenda(a){
  if(!producer() || pendingAgenda || atPending) return;
  if(agendaId(a) === agendaKey){ editor(false); return }
  var action = {type:'agenda',agenda:a};
  if(new TextEncoder().encode(JSON.stringify({type:'producer',action:action})).length > 32*1024)
    return agendaNote('This agenda is too large for Dynamic. Shorten a few links or topics.');
  agendaNote('');
  pendingAgenda = agendaId(a);
  drawAgendaPage(producer());
  $('aSave').disabled = $('aCancel').disabled = $('aEdit').disabled = true;
  $('aText').readOnly = true;
  agendaTimeout = setTimeout(function(){
    finishSave(false);
    agendaNote('Agenda update not confirmed. Try again or shorten long topics if using an older display helper.');
  },2500);
  askProducer(action);
}
function finishSave(ok){
  clearTimeout(agendaTimeout);
  pendingAgenda = '';
  drawAgendaPage(producer());
  $('aSave').disabled = $('aCancel').disabled = $('aEdit').disabled = false;
  $('aText').readOnly = false;
  if(ok) editor(false);
}
function nextOpen(done, i){
  for(var j = 1; j <= done.length; j++){
    var k = (i+j) % done.length;
    if(!done[k]) return k;
  }
  return done.length;
}
function visitTopic(i, check){
  if(!producer()) return;
  var a = producer().agenda, done = a.done.slice(), current = a.current;
  if(i < 0 || i >= done.length) return;
  if(check){
    done[i] = !done[i];
    if(i === current && done[i]) current = nextOpen(done,i);
    if(current === done.length && !done[i]) current = i;
  } else {
    done[i] = false;
    current = i;
  }
  saveAgenda({topics:a.topics,links:a.links,done:done,current:current});
}
function revealCurrent(){
  if(tab !== 'agenda') return;
  var now = $('aTopics').querySelector('.now');
  if(!now) return;
  var panel = $('p-agenda'), bounds = panel.getBoundingClientRect(), row = now.getBoundingClientRect();
  var header = $('aSummary').parentElement.getBoundingClientRect();
  if(row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom + 5;
  else if(row.top < header.bottom) panel.scrollTop -= header.bottom - row.top + 5;
}
// The reader never sends a script, URL or unapproved window name in a cue
// command. Only the host owns shot assignments and advances the saved place.
var gPlan = '', gChoice = '', gPhase = '', gIndex = -1;
var gScripts = [], gReader = null, gResume = false, gTopic = 0;
function guidedAction(op,extra){
  var p = producer(), g = p && p.guided;
  if(!g || g.busy || tab !== 'agenda' || pendingAgenda || atPending) return;
  if(op === 'away' || op === 'next' || op === 'finish'){
    if(g.phase !== 'away') gResume = !!(tFrame || tArmed);
    pausePrompt();
  }
  askProducer(Object.assign({type:'guided',op:op,revision:g.revision},extra));
}
function guidedReader(g,a){
  if(g.busy || (gPhase === g.phase && gIndex === a.current)) return;
  var changed = gIndex !== a.current || !gPhase || gPhase === 'ready';
  if(g.phase === 'away'){
    if(tFrame || tArmed) gResume = true;
    pausePrompt();
  } else if(g.phase === 'running'){
    if(changed){
      var script = (gScripts[a.current] || '').trim();
      if(script){
        if(!gReader) gReader = {text:tScript,draft:tOpen && tEditing ? $('tText').value : tDraft,
          progress:tProgress,open:tOpen,editing:tEditing};
        showPrompt(false,false);
        tScript = tDraft = script;
        tProgress = 0;
        showPrompt(true,false);
        if(!document.hidden && !last.fullscreen) $('tPlay').click();
      } else if(gReader){
        showPrompt(false,true);
        tScript = tDraft = '';
        tProgress = 0;
      }
    }
    if((!changed || !gReader) && gResume && tOpen && !tEditing && !tFrame && !tArmed &&
       !document.hidden && !last.fullscreen && tProgress < tWords.length) $('tPlay').click();
    gResume = false;
  } else if(gReader){
    showPrompt(false,false);
    tScript = gReader.text;
    tDraft = gReader.draft;
    tProgress = gReader.progress;
    showPrompt(gReader.open,gReader.editing);
    gReader = null;
  }
  gIndex = a.current;
  gPhase = g.phase;
}
function gOption(list,value,label,disabled){
  var opt = el('option','',label);
  opt.value = value;
  opt.disabled = !!disabled;
  list.appendChild(opt);
}
function shotLabel(g,id){
  var found = g.sources.find(function(s){ return s.id === id });
  if(found) return (found.kind === 'camera' ? 'Camera · ' : 'Screen · ')+found.label;
  if(id === '@link') return 'Open link full screen';
  if(id === '@original') return 'Original view';
  if(id === '@keep') return 'Keep current view';
  return id === '@camera' ? 'Choose camera' : id === '@screen' ? 'Choose screen' : 'Reassign shot';
}
function guidedSetup(g,a){
  var target = g.targets[gTopic], url = a.links && a.links[gTopic];
  var key = JSON.stringify([gTopic,g.sources,g.linksReady,target,url]);
  if(gChoice === key) return;
  gChoice = key;
  var list = $('gTarget');
  list.textContent = '';
  if(target === '@missing' || target === '@camera' || target === '@screen')
    gOption(list,target,shotLabel(g,target),true);
  gOption(list,'@keep','Keep current view');
  gOption(list,'@original','Original view');
  if(url) gOption(list,'@link','Open link full screen',!g.linksReady);
  g.sources.forEach(function(s){ gOption(list,s.id,shotLabel(g,s.id)) });
  list.value = target;
  $('gHint').textContent = url ? (g.linksReady ? 'Link · '+url : 'Allow the prepared show window in Director for this link.') : '';
  $('gScript').value = gScripts[gTopic] || '';
}
function drawGuided(p){
  var g = p.guided, a = p.agenda, n = a.topics.length;
  $('gGuide').classList.toggle('hide',!g || !n);
  $('gControls').classList.toggle('hide',!g || !n || a.current === n);
  if(!g || !n){
    gPlan = gChoice = '';
    gScripts = [];
    $('gScript').value = '';
    return;
  }
  var plan = JSON.stringify([a.topics,a.links]);
  if(gPlan !== plan){
    var before = gPlan ? JSON.parse(gPlan) : [[],[]];
    var old = before[0].map(function(t,i){return [t,before[1] && before[1][i],gScripts[i]]});
    gPlan = plan;
    gChoice = gPhase = '';
    gIndex = -1;
    gScripts = a.topics.map(function(t,i){
      var index = old.findIndex(function(r){return r[0] === t && (r[1] || '') === ((a.links && a.links[i]) || '')});
      var script = index < 0 ? undefined : old.splice(index,1)[0][2];
      return script === undefined ? (g.scripts && g.scripts[i]) || '' : script;
    });
    gTopic = Math.min(n-1,a.current);
    $('gTopic').textContent = '';
    a.topics.forEach(function(t,i){ gOption($('gTopic'),String(i),(i+1)+' · '+t) });
    $('gTopic').value = String(gTopic);
  }
  guidedReader(g,a);
  var active = g.phase === 'running' || g.phase === 'away', away = g.phase === 'away';
  var blocked = !!(g.busy || pendingAgenda || atPending);
  var lastTopic = a.done.filter(function(d){return !d}).length === 1;
  $('aNext').className = active || a.current === n ? 'hide' : '';
  $('aNext').textContent = 'Mark done';
  $('aEdit').disabled = !!(active || blocked);
  $('aNext').disabled = blocked;
  $('atUse').disabled = !!(active || blocked || !$('atSelect').value);
  Array.prototype.forEach.call($('aTopics').children,function(li){
    li.children[0].disabled = li.children[1].disabled = active || blocked;
  });
  $('gNext').textContent = active ? (lastTopic ? 'Finish' : 'Next') : 'Start';
  $('gAway').textContent = away ? 'Resume' : 'Step away';
  $('gAway').classList.toggle('hide',!active);
  $('gInteract').classList.toggle('hide',!g.interactive);
  $('gNext').disabled = $('gAway').disabled = $('gInteract').disabled = !last.live || blocked;
  $('gCheck').disabled = $('gTarget').disabled = blocked;
  var upcoming = active ? nextOpen(a.done,a.current) : a.current;
  var hint = active && lastTopic ? 'Finish returns to the original view.' :
    (active ? 'Next · ' : 'Start · ')+a.topics[upcoming]+' · '+shotLabel(g,g.targets[upcoming]);
  $('gNote').textContent = g.note || (a.current === n ? 'Agenda complete.' : hint);
  guidedSetup(g,a);
}
$('gTopic').addEventListener('change',function(){
  var p = producer();
  if(!p || !p.guided) return;
  gTopic = Number($('gTopic').value);
  guidedSetup(p.guided,p.agenda);
});
$('gTarget').addEventListener('change',function(){
  gChoice = '';
  guidedAction('assign',{index:gTopic,target:$('gTarget').value});
});
$('gScript').addEventListener('input',function(){ gScripts[gTopic] = $('gScript').value });
$('gDone').addEventListener('click',function(){ $('gSetup').open = false; boxesSoon() });
$('gInteract').addEventListener('click',function(){ guidedAction('interact') });
$('gCheck').addEventListener('click',function(){ guidedAction('check') });
$('gAway').addEventListener('click',function(){
  var g = producer() && producer().guided;
  if(g) guidedAction(g.phase === 'away' ? 'resume' : 'away');
});
$('gNext').addEventListener('click',function(){
  var p = producer(), g = p && p.guided;
  if(!g) return;
  $('gSetup').open = false;
  guidedAction(g.phase === 'ready' ? 'start' : p.agenda.done.filter(function(d){return !d}).length === 1 ? 'finish' : 'next');
});
function drawAgenda(a){
  var key = agendaId(a);
  if(pendingAgenda === key) finishSave(true);
  if(agendaKey === key) return;
  agendaKey = key;
  var n = a.topics.length, done = a.done.filter(Boolean).length;
  $('aSummary').textContent = n ? done+' of '+n+' covered' : 'No topics yet';
  $('aEdit').textContent = n ? 'Edit' : 'Add topics';
  $('aNext').classList.toggle('hide', !n || done === n);
  $('aNext').textContent = done+1 === n ? 'Finish' : 'Done & next';
  var list = $('aTopics');
  list.textContent = '';
  a.topics.forEach(function(topic,i){
    var li = el('li', i === a.current ? 'now' : a.done[i] ? 'done' : '');
    var mark = el('button','',a.done[i] ? '✓' : '○');
    mark.type = 'button';
    mark.setAttribute('aria-pressed',String(a.done[i]));
    mark.setAttribute('aria-label','Covered · '+topic);
    mark.addEventListener('click',function(){ visitTopic(i,true) });
    var select = el('button','',topic);
    select.type = 'button';
    select.setAttribute('aria-current',i === a.current ? 'step' : 'false');
    select.addEventListener('click',function(){ visitTopic(i,false) });
    li.append(mark,select);
    list.appendChild(li);
  });
  revealCurrent();
}
$('aNext').addEventListener('click',function(){ if(producer()) visitTopic(producer().agenda.current,true) });
$('aEdit').addEventListener('click',function(){
  if(!producer() || atPending) return;
  $('aTemplates').open = false;
  var a = producer().agenda;
  $('aText').value = a.topics.map(function(t,i){ return a.links && a.links[i] ? t+' | '+a.links[i] : t }).join('\\n');
  editor(true);
});
$('aCancel').addEventListener('click',function(){ editor(false); revealCurrent() });
$('aSave').addEventListener('click',function(){
  if(!producer()) return;
  var parsed = parseAgendaLines($('aText').value);
  if(!parsed) return agendaNote('Use Topic | https://example.com with a valid HTTPS link up to 2,048 characters and no login details.');
  var topics = parsed.topics;
  if(topics.length > ${TOPIC_LIMIT}) return agendaNote('Use at most ${TOPIC_LIMIT} topics.');
  var long = topics.findIndex(function(t){return t.length > ${TOPIC_LENGTH}});
  if(long >= 0) return agendaNote('Shorten topic '+(long+1)+' to ${TOPIC_LENGTH} characters.');
  var old = producer().agenda, remaining = old.topics.slice(), current = -1;
  var done = topics.map(function(t,i){
    var match = remaining.indexOf(t);
    if(match < 0) return false;
    remaining[match] = null;
    if(match === old.current) current = i;
    return old.done[match];
  });
  saveAgenda({topics:topics,links:parsed.links.some(Boolean) ? parsed.links : undefined,done:done,current:current < 0 ? nextOpen(done,-1) : current});
});
// a value that follows the feed unless the owner is using it right now
function follow(input, v){ if(document.activeElement !== input && input.__drag !== true) input.value = String(v) }
function slider(input, onMove){ var t = 0; input.addEventListener('pointerdown', function(){ input.__drag = true }); input.addEventListener('pointerup', function(){ input.__drag = false }); input.addEventListener('input', function(){ var now = Date.now(); if(now - t > 120){ t = now; onMove(Number(input.value)) } }); input.addEventListener('change', function(){ input.__drag = false; onMove(Number(input.value)) }) }
function sw(btn, on){ btn.className = 'sw' + (on ? ' on' : ''); btn.setAttribute('aria-pressed', on ? 'true' : 'false') }
$('camSw').addEventListener('click', function(){ if(last && last.tools && !$('camSw').disabled) send({type:'switch', what:'camera', on:!last.tools.camera.on}) });
slider($('duckAmt'), function(v){ $('duckPc').textContent = v + ' dB'; send({type:'duckAmount', value:v}) });

// Keep the editor mounted while chat, meters and previews update. A different
// scene invalidates the draft and any pending confirmation for the old one.
var sceneEdit = '', sceneKey = '', backgroundKey = '', targetKey = '', deleteTarget = null;
function currentScene(){ return last && last.live && last.tools && last.tools.scene }
function removable(s, row){
  return row.canRemove === true && (row.id !== s.id || (s.canRemove && !s.paired));
}
function sceneAllowed(s, op){
  if(!s) return false;
  if(op === 'add') return s.canAdd && !s.paired;
  if(op === 'rename') return s.canRename;
  return op === 'remove' && Number.isSafeInteger(s.revision) && s.revision > 0 &&
    Array.isArray(s.targets) && s.targets.some(function(row){ return removable(s, row) });
}
function sceneHelp(s){
  $('scHelp').textContent = sceneEdit === 'remove' ? 'Choosing a scene here keeps the current picture on air.' :
    s && s.paired ? 'Choose another scene on the deck to change cameras or layout.' : 'Use the deck above to switch scenes or layouts. Add scene copies this setup.';
}
function clearTarget(){
  deleteTarget = null;
  $('scTarget').value = '';
  $('scQuestion').textContent = '';
  $('scConfirm').classList.toggle('hide', true);
  $('scDelete').disabled = true;
  boxesSoon();
}
// This list is independent of the program deck. Each choice belongs to
// one server revision, even if a later scene reuses the same ID and name.
function drawTargets(s){
  var key = s ? JSON.stringify([s.id, s.paired, s.canRemove, s.revision, s.targets]) : '';
  if(targetKey === key) return;
  targetKey = key;
  var select = $('scTarget');
  select.textContent = '';
  var prompt = el('option', '', 'Choose a scene to delete');
  prompt.value = ''; prompt.disabled = true; select.appendChild(prompt);
  if(s && s.targets) s.targets.forEach(function(row,i){
    var option = el('option','', (i+1) + ' · ' + row.name + (row.id === s.id ? ' · On air' : ''));
    option.value = s.revision + ':' + row.id;
    option.disabled = !removable(s, row);
    select.appendChild(option);
  });
  clearTarget();
}
function editScene(op){
  var s = currentScene();
  if(op && !sceneAllowed(s, op)) return;
  sceneEdit = op;
  var naming = op === 'add' || op === 'rename', input = $('scName');
  $('scForm').classList.toggle('hide', !naming);
  $('scCleanup').classList.toggle('hide', op !== 'remove');
  $('scRemove').setAttribute('aria-expanded', String(op === 'remove'));
  input.value = op === 'rename' ? s.name : '';
  $('scSave').textContent = op === 'add' ? 'Create and use' : 'Save name';
  clearTarget();
  sceneHelp(s);
  if(naming){ input.focus(); input.select() }
  boxesSoon();
}
$('scAdd').addEventListener('click', function(){ editScene('add') });
$('scRename').addEventListener('click', function(){ editScene('rename') });
$('scRemove').addEventListener('click', function(){ editScene('remove') });
$('scCancel').addEventListener('click', function(){ editScene('') });
$('scKeep').addEventListener('click', clearTarget);
$('scDone').addEventListener('click', function(){ editScene('') });
$('scTarget').addEventListener('change', function(){
  var s = currentScene(), value = $('scTarget').value;
  if(sceneEdit !== 'remove' || !sceneAllowed(s, 'remove')) return clearTarget();
  var target = s.targets.find(function(row){ return value === s.revision + ':' + row.id && removable(s,row) });
  if(!target) return clearTarget();
  deleteTarget = { id:target.id, revision:s.revision };
  var active = target.id === s.id;
  $('scConfirm').classList.toggle('active', active);
  $('scConfirm').classList.toggle('hide', false);
  $('scQuestion').textContent = 'Delete “' + target.name + '”?' +
    (active ? ' This scene is on air. Deleting it will switch the live stream to another scene.' : ' The live picture will stay the same.');
  $('scDelete').disabled = false;
  boxesSoon();
});
$('scName').addEventListener('keydown', function(e){ if(e.key === 'Escape' && !e.isComposing){ e.preventDefault(); editScene('') } });
$('scForm').addEventListener('submit', function(e){
  e.preventDefault();
  var s = currentScene(), name = $('scName').value.trim();
  if(!name || (sceneEdit !== 'add' && sceneEdit !== 'rename') || !sceneAllowed(s, sceneEdit)) return;
  send({type:'scene', op:sceneEdit, id:s.id, name:name});
  editScene('');
});
$('scDelete').addEventListener('click', function(){
  var s = currentScene();
  if(sceneEdit !== 'remove' || !sceneAllowed(s, 'remove') || !deleteTarget || deleteTarget.revision !== s.revision ||
    !s.targets.some(function(row){return row.id === deleteTarget.id && removable(s,row)})) return clearTarget();
  send({type:'scene', op:'remove', id:deleteTarget.id, confirmed:true, revision:deleteTarget.revision});
  clearTarget();
});
function drawScenes(t){
  var s = t && t.scene;
  $('scTab').disabled = !s;
  var key = s ? JSON.stringify([s.id, s.name]) : '';
  if((key !== sceneKey && sceneEdit !== 'remove') || (sceneEdit && !sceneAllowed(s, sceneEdit))) editScene('');
  sceneKey = key;
  drawTargets(s);
  if(!s){
    if(tab === 'scenes') selectTab('sound');
    return;
  }
  $('scCurrent').textContent = s.name;
  $('scAdd').disabled = !sceneAllowed(s, 'add');
  $('scRename').disabled = !sceneAllowed(s, 'rename');
  $('scRemove').disabled = !sceneAllowed(s, 'remove');
  sceneHelp(s);
  var cameras = (t.backgrounds || []).slice(0, s.paired ? 2 : 1);
  var templates = t.templates || [];
  var list = $('scCameras');
  // Rebuild only for a different source or list of options. A stale
  // selection may never apply to a new camera in the same position.
  var next = JSON.stringify([s.id, cameras.map(function(c){return [c.id,c.name]}), templates]);
  if(next !== backgroundKey){
    backgroundKey = next;
    list.textContent = '';
    cameras.forEach(function(c){
      var label = el('label', '', c.name + ' · Background'), pick = el('select');
      function option(value, text){
        var o = el('option','',text); o.value = value; pick.appendChild(o); return o;
      }
      option('off', 'Off'); option('blur', 'Blur');
      var custom = option('replace','Custom background'); custom.disabled = true; custom.hidden = true;
      templates.forEach(function(name){ option('template:' + name, 'Template · ' + name) });
      pick.addEventListener('change', function(){
        var now = currentScene(), value = pick.value;
        if(!now || now.id !== s.id || next !== backgroundKey) return;
        if(value === 'off' || value === 'blur') send({type:'background', sceneId:s.id, id:c.id, mode:value});
        else if(value.indexOf('template:') === 0 && templates.indexOf(value.slice(9)) >= 0)
          send({type:'background', sceneId:s.id, id:c.id, mode:'template', name:value.slice(9)});
      });
      label.appendChild(pick);
      list.appendChild(label);
    });
  }
  cameras.forEach(function(c,i){
    var pick = list.children[i].children[0];
    follow(pick, c.template && templates.indexOf(c.template) >= 0 ? 'template:' + c.template : c.mode);
  });
  $('scBackgroundNote').textContent = cameras.length ? 'Background changes apply immediately and are saved for each camera.' : 'Choose a camera to set its background.';
}
// sounds: rows built when the set of sounds changes, values followed after
function buildSounds(list){
  var box = $('sounds'); box.textContent = '';
  list.forEach(function(s){
    var r = el('div','row'); r.setAttribute('data-sound', s.id);
    var t = el('button','sw'); t.type='button'; t.setAttribute('aria-label', s.label + ' on or off');
    t.addEventListener('click', function(){ var cur = find(s.id); if(cur) send({type:'switch', what:s.id, on:!cur.on}) });
    var n = el('span','name', s.label); var sub = el('small'); n.appendChild(sub);
    var v = el('input'); v.type='range'; v.min='0'; v.max='200'; v.step='1'; v.setAttribute('aria-label', s.label + ' volume');
    var pc = el('span','pc');
    slider(v, function(x){ pc.textContent = x + '%'; send({type:'volume', id:s.id, value:x/100}) });
    var extra = el('span');
    if(s.duck !== null){ var d = el('button','chip','Dip when I talk'); d.type='button'; d.title='Goes quieter while you talk'; d.addEventListener('click', function(){ var cur = find(s.id); if(cur) send({type:'duck', id:s.id, on:!cur.duck}) }); extra.appendChild(d) }
    else if(s.id === 'mic'){ var mu = el('button','chip','Mute'); mu.type='button'; mu.addEventListener('click', function(){ var cur = find(s.id); if(cur) send({type:'mute', id:'mic', on:!cur.muted}) }); extra.appendChild(mu) }
    r.appendChild(t); r.appendChild(n); r.appendChild(v); r.appendChild(pc); r.appendChild(extra);
    box.appendChild(r);
  });
}
function find(id){ var l = last && last.tools ? last.tools.sounds : []; for(var i=0;i<l.length;i++) if(l[i].id===id) return l[i]; return null }
function drawTools(t){
  $('tools').classList.toggle('hide',false);
  $('introNote').className = 'intro' + (t.intro ? '' : ' hide');
  sw($('camSw'), t.camera.on); $('camSw').disabled = !t.camera.canSwitch || !!(t.scene && t.scene.paired);
  $('camName').textContent = t.camera.on ? (t.camera.name || 'On') : 'Off';
  var key = t.sounds.map(function(s){ return s.id + (s.duck === null ? '' : 'd') }).join(',');
  if(key !== soundsKey){ soundsKey = key; buildSounds(t.sounds) }
  t.sounds.forEach(function(s){
    var r = document.querySelector('[data-sound="'+s.id+'"]'); if(!r) return;
    var b = r.children[0], v = r.children[2], pc = r.children[3], chip = r.children[4].firstChild, sub = r.children[1].lastChild;
    sw(b, s.on); b.disabled = !s.canSwitch;
    follow(v, Math.round(s.volume*100)); if(v.__drag !== true) pc.textContent = Math.round(s.volume*100) + '%';
    sub.textContent = s.hushed ? 'Silent while the intro plays' : s.muted ? 'Muted' : s.on ? (s.id === 'intro' ? 'Playing' : s.id === 'music' ? 'Playing' : 'On') : (s.id === 'music' ? 'Paused' : 'Off');
    if(chip){ if(s.duck !== null){ chip.className = 'chip' + (s.duck ? ' on' : ''); chip.setAttribute('aria-pressed', s.duck ? 'true':'false') } else if(s.id==='mic'){ chip.className = 'chip' + (s.muted ? ' on' : ''); chip.textContent = s.muted ? 'Muted' : 'Mute' } }
  });
  var duckable = t.sounds.some(function(s){ return s.duck !== null });
  $('duckLine').className = 'line' + (duckable ? '' : ' hide');
  follow($('duckAmt'), t.duckAmount); if($('duckAmt').__drag !== true) $('duckPc').textContent = t.duckAmount + ' dB';
  var q = t.quality;
  var qs = $('qH'); var qkey = q.choices.map(function(c){ return c.id + (c.enabled ? '' : '!') }).join(',');
  if(qs.__key !== qkey){ qs.__key = qkey; qs.textContent = ''; q.choices.forEach(function(c){ var o = document.createElement('option'); o.value = c.id; o.textContent = c.label + (c.enabled ? '' : ' (not available)'); o.disabled = !c.enabled; if(c.why) o.title = c.why; qs.appendChild(o) }) }
  follow(qs, q.preset); $('qBit').textContent = 'Video bitrate follows the size: ' + q.kbps.toLocaleString('en-GB') + ' kbps';
  $('qStat').textContent = (q.encoder ? q.encoder + ' encoder' : 'Encoder: checked when you go live') + (q.nowFps ? ' · now ' + Math.round(q.nowFps) + ' fps, ' + Math.round(q.nowKbps) + ' kbps' + (q.dropped ? ', ' + q.dropped + ' dropped' : '') : '');
  $('qNote').textContent = q.note; $('qNote').className = 'note' + (q.note ? '' : ' hide');
  var b = t.banner;
  $('bNow').textContent = b.on ? 'On the stream: ' + (b.name || 'a banner') + '. Ask for a change and it shows straight away; Undo puts it back.' : 'No banner on the stream yet. Ask for one and it shows straight away.';
  var bl = $('bLines'); bl.textContent = '';
  b.lines.forEach(function(x){ bl.appendChild(el('div', x.who, x.text)) });
  $('bWords').textContent = b.words; $('bSend').disabled = b.busy;
  $('bStop').className = 'act' + (b.busy ? '' : ' hide'); $('bUndo').className = 'act' + (b.canUndo && !b.busy ? '' : ' hide');
  $('cSend').disabled = !t.reply.open; $('cText').disabled = !t.reply.open; $('cNote').textContent = t.reply.note;
}
$('qH').addEventListener('change', function(){ send({type:'quality', preset:$('qH').value}) });
function submitOn(form, area, go){ form.addEventListener('submit', function(e){ e.preventDefault(); var v = area.value.trim(); if(!v) return; go(v); area.value = '' }); area.addEventListener('keydown', function(e){ if(e.key === 'Enter' && !e.shiftKey && !e.isComposing){ e.preventDefault(); form.requestSubmit() } }) }
submitOn($('bForm'), $('bText'), function(v){ send({type:'banner', text:v}) });
$('bStop').addEventListener('click', function(){ send({type:'bannerStop'}) });
$('bUndo').addEventListener('click', function(){ send({type:'bannerUndo'}) });
function reply(author){ replyTo = author; $('toName').textContent = '@' + author; $('to').className = 'to'; var a = $('cText'); var pre = '@' + author.replace(/^@+/,'').replace(/\\s+/g,'') + ' '; if(a.value.indexOf(pre) !== 0) a.value = pre + a.value.replace(/^@\\S+\\s*/, ''); a.focus(); a.setSelectionRange(a.value.length, a.value.length) }
$('toX').addEventListener('click', function(){ replyTo = ''; $('to').className = 'to hide'; var a = $('cText'); a.value = a.value.replace(/^@\\S+\\s*/, '') });
submitOn($('cForm'), $('cText'), function(v){ send({type:'chat', text:v}); replyTo = ''; $('to').className = 'to hide' });
var deckKey = '';
function drawDeck(s){
  var paired = !!(s.tools && s.tools.scene && s.tools.scene.paired);
  var key = JSON.stringify([paired, s.deck]);
  if(key === deckKey) return;
  deckKey = key;
  var dg = $('dg'); dg.textContent='';
  var kinds = {scene:'Scenes', layout:'Layouts', camera:'Cameras', mic:'Sound'}, seen = {};
  s.deck.forEach(function(b){
    if(!seen[b.kind]){seen[b.kind]=1;dg.appendChild(el('div','sep',kinds[b.kind]||''))}
    var x = el('button', b.kind + (b.active ? ' on' : '')); x.type = 'button';
    x.disabled = !!b.disabled || (paired && (b.kind === 'camera' || b.kind === 'layout'));
    x.title = b.label; x.appendChild(el('span','l',b.label)); x.appendChild(el('span','k', b.key || (b.active && b.kind!=='mic' ? 'On now' : ' ')));
    x.addEventListener('click', function(){ if(!x.disabled && key === deckKey) send({type:'deck', id:b.id}) });
    x.setAttribute('data-id', b.id);
    x.setAttribute('aria-pressed', String(b.active));
    dg.appendChild(x);
  });
}
function draw(s){
  last = s;
  drawProducer(s.producer);
  $('dh').className = s.live ? 'live' : '';
  $('status').textContent = s.status || 'Stream deck';
  var ml = $('ml'); ml.textContent='';
  $('mn').textContent = s.mentions.length;
  if(!s.mentions.length) ml.appendChild(el('div','empty', s.names.length ? 'Messages that say @' + s.names[0] + ' show here. Click one to answer it.' : 'Set your chat name in the Live tab to see mentions here.'));
  s.mentions.forEach(function(m){var d=el('div','m'+(seenM[m.id]?'':' new'));seenM[m.id]=1;d.title='Answer '+m.author;d.appendChild(el('span','w',ago(m.at)));d.appendChild(el('span','a',m.author));d.appendChild(el('span','t',m.text));d.addEventListener('click',function(){reply(m.author)});ml.appendChild(d)});
  drawDeck(s);
  drawScenes(s.live ? s.tools : undefined);
  if(s.tools) drawTools(s.tools); else $('tools').className = 'hide';
  var fs = $('fs');
  fs.className = s.fullscreen ? 'warn' : 'warn hide';
  fs.textContent = s.fullscreen ? 'A full-screen app is covering the screen. Play it in a window to keep these panels beside it.' : '';
  cl.textContent='';
  $('cn').textContent = s.chat.length;
  if(!s.chat.length) cl.appendChild(el('div','empty', s.chatNote));
  s.chat.forEach(function(m){var d=el('div','c'+(m.mention?' mention':'')+(m.mine?' mine':''));d.appendChild(el('span','a',m.author));d.appendChild(el('span','t',m.text));if(!m.mine){d.title='Answer '+m.author;d.addEventListener('click',function(){reply(m.author)})}cl.appendChild(d)});
  if(stick) cl.scrollTop = cl.scrollHeight;
  boxesSoon();
}
// where the typing boxes are, for the window's click rule (see the top of this page)
var boxesKey = '', boxesDue = false;
function clipTo(r, e){ if(!e) return r; var c = e.getBoundingClientRect(); return { left: Math.max(r.left, c.left), top: Math.max(r.top, c.top), right: Math.min(r.right, c.right), bottom: Math.min(r.bottom, c.bottom) } }
function reportBoxes(){
  boxesDue = false;
  var dpr = window.devicePixelRatio || 1, list = [];
  var replyOpen = !$('cText').disabled;
  Array.prototype.forEach.call(document.querySelectorAll('textarea, input[type=number], input[type=text], #scAdd, #scRename, #scTarget, #scCameras select, #tRail, #tMode, #gTopic, #gTarget, #ml, #cl'), function(e){
    if(e.disabled || ((e.id === 'ml' || e.id === 'cl') && !replyOpen)) return;
    var r = e.getBoundingClientRect(); if(!r.width || !r.height) return;
    r = clipTo(clipTo(clipTo({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, e.closest('.pane')), e.closest('section')), document.documentElement);
    if(r.right - r.left < 2 || r.bottom - r.top < 2) return;
    list.push([Math.floor(r.left*dpr), Math.floor(r.top*dpr), Math.ceil(r.right*dpr), Math.ceil(r.bottom*dpr)]);
  });
  var key = JSON.stringify(list);
  if(key !== boxesKey){ boxesKey = key; send({type:'typingBoxes', boxes:list}) }
}
function boxesSoon(){ if(!boxesDue){ boxesDue = true; requestAnimationFrame(reportBoxes) } }
window.__boxes = function(){ reportBoxes(); return JSON.parse(boxesKey || '[]') };
if(window.ResizeObserver){ var ro = new ResizeObserver(boxesSoon); ['app','producer','top','tools','chat','p-scenes','p-banner','p-quality','p-agenda','p-director','aText','teleprompter','tText','cl','ml'].forEach(function(id){ ro.observe($(id)) }) }
window.addEventListener('resize', boxesSoon);
document.addEventListener('scroll', boxesSoon, true);
document.addEventListener('click', boxesSoon, true);
boxesSoon();
setInterval(function(){ if(last) { var w = document.querySelectorAll('.m .w'); last.mentions.forEach(function(m,i){ if(w[i]) w[i].textContent = ago(m.at) }) } }, 15000);
if(wv){
  wv.addEventListener('message', function(e){
    var s = e.data;
    if(s && s.type === 'state') draw(s);
    if(s && s.type === 'hostSpeech') followSpeech(s);
    if(s && s.type === 'readerSettings') restorePromptSettings(s.settings);
    if(s && s.type === 'readerRewrite') showRewrite(s);
  });
  wv.postMessage({type:'ready'});
}
window.__draw = draw;
})();
</script></body></html>`
