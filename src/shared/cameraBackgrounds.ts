import { isCameraVideo } from './cameraVideo'

export interface CameraStyle {
  background?: 'off' | 'blur' | 'replace'
  backgroundImage?: string
  backgroundVideo?: string // opaque id of a local silent clip
}

// Assignments and named templates can share a single resized photo. Changing
// one camera never mutates a template or another camera's assigned style.
export interface CameraLibrary {
  styles: CameraStyle[]
  cameras: Record<string, number>
  templates: { name: string; index: number }[]
}

const MAX_CAMERAS = 64
const MAX_TEMPLATES = 24
const MAX_PHOTO_BYTES = 4_000_000
const validPhoto = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 1_000_000 &&
  /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)

export function cleanCameraStyle(raw: unknown, base: CameraStyle = {}): CameraStyle {
  const item = (raw && typeof raw === 'object' ? raw : {}) as CameraStyle
  const out = { ...base }
  const { background, backgroundImage, backgroundVideo } = item
  if (background === 'off' || background === 'blur' || background === 'replace') out.background = background
  if (backgroundImage === '' || backgroundImage === null) delete out.backgroundImage
  if (backgroundVideo === '' || backgroundVideo === null) delete out.backgroundVideo
  if (validPhoto(backgroundImage)) {
    out.backgroundImage = backgroundImage
    delete out.backgroundVideo
  }
  if (isCameraVideo(backgroundVideo)) {
    out.backgroundVideo = backgroundVideo
    delete out.backgroundImage
  }
  // An unusable background must never expose the room.
  if (out.background === 'replace' && !out.backgroundImage && !out.backgroundVideo) out.background = 'blur'
  return out
}

export function assignedStyle(library: CameraLibrary, id?: string | null): CameraStyle {
  if (!id || !Object.hasOwn(library.cameras, id)) return { background: 'off' }
  return library.styles[library.cameras[id]] ?? { background: 'blur' }
}

export function assignedTemplate(library: CameraLibrary | undefined, id: string): string | undefined {
  return library?.templates.find(item => item.index === library.cameras[id])?.name
}

const nameOf = (name: unknown) =>
  typeof name === 'string'
    ? name
        .replace(/[\x00-\x1f\x7f]+/g, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 40)
    : ''

export function cleanCameraLibrary(raw: unknown, validId: (id: string) => boolean): CameraLibrary | undefined {
  const x = raw as CameraLibrary
  if (!x || !Array.isArray(x.styles) || !Array.isArray(x.templates) || !x.cameras || typeof x.cameras !== 'object')
    return
  const entries = Object.entries(x.cameras)
  if (entries.length > MAX_CAMERAS || x.styles.length > MAX_TEMPLATES + MAX_CAMERAS) return
  const out: CameraLibrary = { styles: [], cameras: {}, templates: [] }
  const seen = new Map<number, number>()
  let bytes = 0
  function retain(index: number) {
    const saved = seen.get(index)
    if (saved !== undefined) return saved
    const style = Number.isInteger(index) && index >= 0 ? cleanCameraStyle(x.styles[index]) : {}
    const size = style.backgroundImage?.length ?? 0
    const valid = style.background && bytes + size <= MAX_PHOTO_BYTES
    if (valid) bytes += size
    const slot = out.styles.push(valid ? style : { background: 'blur' }) - 1
    seen.set(index, slot)
    return slot
  }
  for (const [id, index] of entries) if (validId(id)) out.cameras[id] = retain(index)
  for (const item of x.templates.slice(0, MAX_TEMPLATES)) {
    const name = nameOf(item?.name)
    if (!name || out.templates.some((t) => t.name.toLowerCase() === name.toLowerCase())) continue
    out.templates.push({ name, index: retain(item.index) })
  }
  return out
}

type Edit = { set: CameraStyle } | { save: string } | { apply: string } | { remove: string }

export function editCameraLibrary(library: CameraLibrary | undefined, id: string, edit: Edit): CameraLibrary {
  const cameras = { ...library?.cameras }
  const styles = [...(library?.styles ?? [])]
  let templates = [...(library?.templates ?? [])]
  if ('set' in edit) {
    const style = cleanCameraStyle(edit.set, library ? assignedStyle(library, id) : { background: 'off' })
    if (style.background === 'off' && !style.backgroundImage && !style.backgroundVideo) delete cameras[id]
    else {
      const match = styles.findIndex(
        (s) =>
          s.background === style.background &&
          s.backgroundImage === style.backgroundImage &&
          s.backgroundVideo === style.backgroundVideo,
      )
      cameras[id] = match < 0 ? styles.push(style) - 1 : match
    }
  } else if ('save' in edit) {
    const name = nameOf(edit.save)
    let index = cameras[id]
    if (!name) throw Error('Name this template first.')
    if (!styles[index] || styles[index].background === 'off') throw Error('Choose a background first.')
    if (templates.some((t) => t.name.toLowerCase() === name.toLowerCase()))
      throw Error('Choose a different template name.')
    if (templates.length >= MAX_TEMPLATES) throw Error('Remove a template to save another.')
    // Saving a blur never carries a previously selected file to another camera.
    if (styles[index].background === 'blur') {
      index = styles.findIndex((s) => s.background === 'blur' && !s.backgroundImage && !s.backgroundVideo)
      if (index < 0) index = styles.push({ background: 'blur' }) - 1
    }
    templates.push({ name, index })
  } else if ('apply' in edit) {
    const template = templates.find((t) => t.name === edit.apply)
    if (!template) throw Error('Choose an existing template.')
    cameras[id] = template.index
  } else {
    templates = templates.filter((t) => t.name !== edit.remove)
  }

  // Compact after deletion/replacement and enforce the aggregate photo limit
  // before making a change. Removing a template keeps active assignments.
  const used = new Set([...Object.values(cameras), ...templates.map((t) => t.index)])
  if (Object.keys(cameras).length > MAX_CAMERAS) throw Error('Too many saved cameras.')
  if ([...used].reduce((n, i) => n + (styles[i].backgroundImage?.length ?? 0), 0) > MAX_PHOTO_BYTES)
    throw Error('Choose a smaller image or remove an unused background.')
  const indices = new Map([...used].map((i, n) => [i, n]))
  return {
    styles: [...used].map((i) => styles[i]),
    cameras: Object.fromEntries(Object.entries(cameras).map(([id, i]) => [id, indices.get(i)!])),
    templates: templates.map(({ name, index }) => ({ name, index: indices.get(index)! })),
  }
}
