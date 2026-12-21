import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { LIVE_PRIVACIES, THUMBNAIL_MAX_BYTES } from '../src/shared/liveStream'
import type { CalendarDraft, CalendarFields } from './calendarTypes'

export class CalendarStoreError extends Error {}

const maxDrafts = 200
const maxBytes = 8 * 1024 * 1024
const stale = 'This draft changed or was removed. Refresh the calendar and try again.'
const damaged = 'The saved calendar is damaged or incompatible. Your drafts were left unchanged.'
const validId = (id: unknown) =>
  typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)

function validFields(value: CalendarFields) {
  return (
    !!value &&
    typeof value.title === 'string' &&
    typeof value.description === 'string' &&
    typeof value.start === 'string' &&
    LIVE_PRIVACIES.includes(value.privacy) &&
    (typeof value.madeForKids === 'boolean' || value.madeForKids === null)
  )
}

function parse(raw: string | null): CalendarDraft[] {
  if (raw === null) return []
  try {
    const data = JSON.parse(raw)
    if (
      data?.v !== 1 ||
      Object.keys(data).length !== 2 ||
      !Array.isArray(data.drafts) ||
      data.drafts.length > maxDrafts
    )
      throw Error()
    const ids = new Set<string>()
    for (const draft of data.drafts) {
      if (
        !validFields(draft) ||
        Object.keys(draft).length !== 7 ||
        !validId(draft.id) ||
        !validId(draft.version) ||
        ids.has(draft.id)
      )
        throw Error()
      ids.add(draft.id)
    }
    return data.drafts
  } catch {
    // Invalid data must never become an empty calendar on the next save.
    throw new CalendarStoreError(damaged)
  }
}

function indexOf(drafts: CalendarDraft[], id: unknown, version: unknown) {
  if (!validId(id) || !validId(version)) throw new CalendarStoreError('Select the draft again in the calendar.')
  const index = drafts.findIndex((draft) => draft.id === id && draft.version === version)
  if (index < 0) throw new CalendarStoreError(stale)
  return index
}

export function createCalendarStore(
  root = join(homedir(), 'Library', 'Application Support', 'Evani Live', 'Calendar'),
) {
  const path = join(root, 'drafts.json')

  function readFile(filePath: string, limit: number) {
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      const directory = lstatSync(root)
      if (
        !directory.isDirectory() ||
        (process.getuid && (directory.uid !== process.getuid() || directory.mode & 0o077))
      )
        throw Error()
      if (!lstatSync(filePath, { throwIfNoEntry: false })) return null
      const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const file = fstatSync(fd)
        if (
          !file.isFile() ||
          file.nlink !== 1 ||
          file.size > limit ||
          (process.getuid && file.uid !== process.getuid())
        )
          throw Error()
        return readFileSync(fd)
      } finally {
        closeSync(fd)
      }
    } catch {
      throw new CalendarStoreError('Cannot read local drafts. Check the calendar folder on this Mac.')
    }
  }

  // All windows use the same local bridge. Read fresh for each operation and
  // keep the compare-and-save synchronous so an older window cannot win.
  function read() {
    const data = readFile(path, maxBytes)
    if (!data) return null
    try {
      // A lossy UTF-8 conversion would silently change a title on the next save.
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      throw new CalendarStoreError(damaged)
    }
  }

  // Only validated drafts supply filenames. The calendar and the CLI stay
  // small even with many pictures. Only the selected draft reads its JPEG.
  const imagePath = (draft: CalendarDraft) => join(root, draft.id + '-' + draft.version + '.jpg')
  const image = (draft: CalendarDraft) => readFile(imagePath(draft), THUMBNAIL_MAX_BYTES)
  function forgetImage(draft: CalendarDraft) {
    try {
      unlinkSync(imagePath(draft))
    } catch {
      // The version is no longer reachable. Most drafts have no picture.
    }
  }

  function flush(fd: number, data: Buffer | string) {
    try {
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  function commit(before: string | null, drafts: CalendarDraft[]) {
    const data = JSON.stringify({ v: 1, drafts })
    if (Buffer.byteLength(data) > maxBytes)
      throw new CalendarStoreError('The local calendar is full. Shorten a description or remove a draft.')
    const temp = join(root, '.drafts-' + randomUUID() + '.tmp')
    let staged = false
    try {
      const fd = openSync(temp, 'wx', 0o600)
      staged = true
      flush(fd, data)
      if (read() !== before) throw new CalendarStoreError(stale)
      renameSync(temp, path)
    } catch (error) {
      if (staged) {
        try {
          unlinkSync(temp)
        } catch {}
      }
      if (error instanceof CalendarStoreError) throw error
      throw new CalendarStoreError('Could not save your calendar. Check disk space and try again.')
    }
  }

  function list() {
    return parse(read()).map((d) =>
      lstatSync(imagePath(d), { throwIfNoEntry: false }) ? { ...d, hasThumbnail: true as const } : d,
    )
  }

  function get(id: string, version: string) {
    const drafts = list()
    return drafts[indexOf(drafts, id, version)]
  }

  function save(fields: CalendarFields, id?: string, version?: string, thumbnail?: Buffer) {
    if (!validFields(fields)) throw new CalendarStoreError('Check the stream draft fields and try again.')
    if (
      thumbnail !== undefined &&
      (!Buffer.isBuffer(thumbnail) || !thumbnail.length || thumbnail.length > THUMBNAIL_MAX_BYTES)
    )
      throw new CalendarStoreError('Choose a JPEG thumbnail up to 2 MB.')
    const raw = read()
    const drafts = parse(raw)
    const create = id === undefined && version === undefined
    const index = create ? drafts.length : indexOf(drafts, id, version)
    if (create && drafts.length >= maxDrafts)
      throw new CalendarStoreError('The calendar holds 200 drafts. Remove a draft before adding another.')
    // Explicitly copy only the draft fields. No account data, event IDs or
    // extra fields from a caller belong in this local file.
    const { title, description, start, privacy, madeForKids } = fields
    const draft: CalendarDraft = {
      id: create ? randomUUID() : drafts[index].id,
      version: randomUUID(),
      title,
      description,
      start,
      privacy,
      madeForKids,
    }
    // Stage under a fresh version before committing the text. A stale write
    // or disk error must leave the previous version and picture untouched.
    const previous = drafts[index]
    const picture = thumbnail ?? (previous && image(previous))
    drafts[index] = draft
    let staged = false
    try {
      if (picture) {
        const fd = openSync(imagePath(draft), 'wx', 0o600)
        staged = true
        flush(fd, picture)
      }
      commit(raw, drafts)
    } catch (error) {
      if (staged) forgetImage(draft)
      if (error instanceof CalendarStoreError) throw error
      throw new CalendarStoreError('Could not save your thumbnail. Check disk space and try again.')
    }
    if (previous) forgetImage(previous)
    return picture ? { ...draft, hasThumbnail: true as const } : draft
  }

  function remove(id: string, version: string) {
    const raw = read()
    const drafts = parse(raw)
    const [removed] = drafts.splice(indexOf(drafts, id, version), 1)
    commit(raw, drafts)
    forgetImage(removed)
  }

  // Keep the approved JPEG separate from schedulable drafts after YouTube
  // creates an event but does not confirm the picture. Never overwrite a copy.
  function recoverThumbnail(eventId: string, data: Buffer) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(eventId)) throw new CalendarStoreError(stale)
    read() // Validate the private calendar directory before opening a file.
    const name = 'thumbnail-' + eventId + '-' + randomUUID().slice(0, 8) + '.jpg'
    const file = join(root, name)
    const fd = openSync(file, 'wx', 0o600)
    try {
      flush(fd, data)
      return name
    } catch (error) {
      try {
        unlinkSync(file)
      } catch {}
      throw error
    }
  }
  return {
    list,
    get,
    save,
    remove,
    recoverThumbnail,
    thumbnail: (id: string, version: string) => image(get(id, version)),
  }
}
