import { cameraFrameOf, type CameraFrame } from '../src/shared/cameraFrame'
import { cleanBox, type LayoutBox } from '../src/shared/liveLayout'
import { unsafeScript } from '../src/shared/speakingProfile'
import { cleanPortrait, type PortraitLayout } from './portrait'
import { studioScenes } from './scenes'

export type SceneKind = 'full' | 'cameraCorner' | 'cameraOnly' | 'twoCameras' | 'break'
export type SceneSetup = {
  kind: SceneKind
  source: 'sample' | 'image' | 'mac' | 'link' | null
  screenBox: LayoutBox | null
  frame: CameraFrame
  portrait: PortraitLayout
}
export type SavedScene = SceneSetup & { id: string; name: string }

const key = 'evani-scenes-v1'
const hiddenKey = 'evani-hidden-scenes-v1'
const maxScenes = 24
const sceneId = /^scene-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const taken = (entries: SavedScene[], name: string, except?: string) =>
  studioScenes.some((s) => s.name.toLowerCase() === name.toLowerCase()) ||
  entries.some((s) => s.id !== except && s.name.toLowerCase() === name.toLowerCase())

function sceneName(raw: string) {
  if (typeof raw !== 'string' || /[\p{Cc}\u2028\u2029]|:\/\//u.test(raw) || unsafeScript(raw)) return ''
  const name = raw.normalize('NFC').trim().replace(/\s+/g, ' ')
  return name.length <= 48 && /[^\p{Cf}\s]/u.test(name) ? name : ''
}

function object(value: unknown) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Save the composition and source category only. A capture, camera identity,
// screen label or approved URL belongs to the current session.
function setup(value: SceneSetup): SceneSetup {
  if (!value || !studioScenes.some((s) => s.id === value.kind)) throw Error('Choose a valid scene layout.')
  const { kind, screenBox, frame, portrait } = value
  const showsScreen = kind === 'full' || kind === 'cameraCorner'
  const source = showsScreen ? value.source : null
  if (showsScreen && source !== 'sample' && source !== 'image' && source !== 'mac' && source !== 'link')
    throw Error('Choose a screen or picture for this scene.')
  if (
    !object(frame?.box) ||
    !object(frame.crop) ||
    !object(portrait?.camera) ||
    (screenBox !== null && !object(screenBox))
  )
    throw Error('Check the scene framing and try again.')
  return {
    kind,
    source,
    screenBox: screenBox === null ? null : cleanBox(screenBox, { x: 0, y: 0, w: 1, h: 1 }),
    frame: cameraFrameOf(frame),
    portrait: cleanPortrait(portrait),
  }
}

function load(): SavedScene[] {
  const raw = localStorage.getItem(key)
  if (raw === null) return []
  const rows = JSON.parse(raw)
  if (!Array.isArray(rows) || rows.length > maxScenes) throw Error()
  const entries: SavedScene[] = []
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !sceneId.test(row.id) || entries.some((s) => s.id === row.id)) continue
    const name = sceneName(row.name)
    if (!name || taken(entries, name)) continue
    try {
      entries.push({ id: row.id, name, ...setup(row) })
    } catch {
      // A damaged entry must never resolve to a different source or hide other scenes.
    }
  }
  return entries
}

export function readScenes(): SavedScene[] {
  try {
    return load()
  } catch {
    return []
  }
}

// Hiding a shortcut must never alter a saved layout or the active video sources.
export function readHiddenScenes(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(hiddenKey) ?? '[]')
    return Array.isArray(stored) ? studioScenes.map((s) => s.id).filter((id) => stored.includes(id)) : []
  } catch {
    return []
  }
}

export function toggleBuiltIn(hidden: string[], id: string): string[] {
  if (!studioScenes.some((s) => s.id === id)) throw Error('Choose a built-in scene.')
  const saved = new Set(readHiddenScenes())
  if (saved.has(id) !== hidden.includes(id)) throw Error('The scene list changed. Reopen the studio to refresh it.')
  if (saved.has(id)) saved.delete(id)
  else saved.add(id)
  const next = [...saved]
  try {
    localStorage.setItem(hiddenKey, JSON.stringify(next))
  } catch {
    throw Error('Could not update the scene list. Check local storage.')
  }
  return next
}

function current(entries: SavedScene[]) {
  let saved: SavedScene[]
  try {
    saved = load()
  } catch {
    throw Error('Could not read the scenes on this Mac. Check local storage before editing.')
  }
  if (JSON.stringify(saved) !== JSON.stringify(entries))
    throw Error('The saved scenes changed. Reopen the studio before editing.')
  return saved
}

function write(next: SavedScene[]) {
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    throw Error('Could not save scenes on this Mac. Check available browser storage.')
  }
  return next
}

export function saveScene(entries: SavedScene[], name: string, value: SceneSetup, replace?: string): SavedScene[] {
  const next = current(entries)
  const index = replace === undefined ? next.length : next.findIndex((s) => s.id === replace)
  if (index < 0) throw Error('Choose a saved scene to edit.')
  if (index >= maxScenes) throw Error('Delete a scene to make room for a new one.')
  const label = sceneName(name)
  if (!label) throw Error('Use a scene name of 1–48 characters without links, keys or control characters.')
  if (taken(next, label, replace)) throw Error('That scene name is taken. Choose another name.')
  const id = replace ?? 'scene-' + crypto.randomUUID()
  if (replace === undefined && next.some((s) => s.id === id)) throw Error('Could not create a unique scene. Try again.')
  next[index] = { id, name: label, ...setup(value) }
  return write(next)
}

export function deleteScene(entries: SavedScene[], id: string): SavedScene[] {
  const saved = current(entries)
  const next = saved.filter((s) => s.id !== id)
  if (next.length === saved.length) throw Error('Choose a saved scene to delete.')
  return write(next)
}
