import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { cleanSpeakingProfile, type ProfileRequest, type SpeakingProfile } from '../shared/speakingProfile'
import { speakingStyle } from '../shared/speakingStyle'
import { atomicRenameSync } from './atomicRenameCore'

const MiB = 1024 * 1024
const profileLimit = 16 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
const badGuide = 'Use up to 1,600 characters for your speaking guide and leave out keys and passwords.'
const local = (file: string) => path.isAbsolute(file) && !/^[/\\]{2}/.test(file)
const sameFile = (entry: fs.Stats, current: fs.Stats) =>
  current.isFile() &&
  current.nlink === 1 &&
  current.ino === entry.ino &&
  current.dev === entry.dev &&
  current.size === entry.size

// The private strip reads only the saved profile, including any edits made
// locally with Codex. The preview and source transcripts are never saved.
type Host = {
  read: () => SpeakingProfile | undefined
  busy: () => boolean
  request: ProfileRequest
}
let host: Host | undefined
export function windowsSpeakingProfile(): SpeakingProfile | undefined {
  try {
    return host?.read()
  } catch {
    return undefined
  }
}

// Bind a proposed change to the interactive store and its current contents.
// The studio tool can offer new notes, never read old ones or select files.
export function windowsSpeakingGuide() {
  const source = host
  if (!source) return
  try {
    const previous = source.read()
    const current = () => {
      try {
        return host === source && !source.busy() && JSON.stringify(source.read()) === JSON.stringify(previous)
      } catch {
        return false
      }
    }
    return {
      configured: !!previous,
      available: !source.busy(),
      current,
      async save(notes: string) {
        if (!current()) return false
        const result = await source.request({ action: 'save', notes, style: previous?.style })
        return !!result.profile
      },
    }
  } catch {
    return undefined
  }
}

// Read only the files chosen in the native dialog. Limit the allocation even
// if a transcript grows after the picker closes.
async function analyze(files: string[]) {
  if (files.length > 16) return { error: 'Choose up to 16 past streams at a time.' }
  const selected: { file: string; info: fs.Stats }[] = []
  let total = 0
  for (const file of new Set(files)) {
    if (!local(file) || file.slice(path.parse(file).root.length).includes(':') || !/\.(txt|srt|vtt)$/i.test(file))
      return { error: 'Choose local .txt, .srt or .vtt transcripts.' }
    const info = await fs.promises.lstat(file)
    if (!info.isFile() || info.nlink !== 1) return { error: 'Choose regular transcript files, without shortcuts.' }
    total += info.size
    if (info.size > 2 * MiB || total > 8 * MiB)
      return { error: 'Choose transcripts up to 2 MB each and 8 MB in total.' }
    selected.push({ file, info })
  }
  const transcripts: string[] = []
  for (const { file, info } of selected) {
    const handle = await fs.promises.open(file, 'r')
    try {
      if (!sameFile(info, await handle.stat())) throw Error()
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset)
        if (!bytesRead) throw Error()
        offset += bytesRead
      }
      if (bytes.includes(0)) throw Error()
      transcripts.push(utf8.decode(bytes))
    } finally {
      await handle.close()
    }
  }
  const style = speakingStyle(transcripts)
  return style ? { style } : { error: 'Choose a transcript with at least 50 words of English speech.' }
}

// Configure only from the interactive studio. No caller-supplied path, MCP
// action, account access, network call or project storage is needed.
export function configureWindowsSpeakingProfile(
  root: string | undefined,
  pick: () => Promise<string[] | undefined>,
): ProfileRequest {
  function location(create = false) {
    if (!root || !local(root) || !fs.lstatSync(root).isDirectory()) throw Error()
    const dir = path.join(root, 'Evani Live')
    const folder = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (folder && !folder.isDirectory()) throw Error()
    if (create && !folder) fs.mkdirSync(dir, { mode: 0o700 })
    const file = path.join(dir, 'speaking-profile.json')
    const entry = fs.lstatSync(file, { throwIfNoEntry: false })
    if (entry && (!entry.isFile() || entry.nlink !== 1)) throw Error()
    return { file, entry }
  }
  function read() {
    const { file, entry } = location()
    if (!entry) return
    if (entry.size > profileLimit) throw Error()
    const fd = fs.openSync(file, 'r')
    try {
      if (!sameFile(entry, fs.fstatSync(fd))) throw Error()
      const bytes = Buffer.alloc(entry.size)
      if (fs.readSync(fd, bytes) !== bytes.length) throw Error()
      const profile = cleanSpeakingProfile(JSON.parse(utf8.decode(bytes)))
      if (!profile) throw Error()
      return profile
    } finally {
      fs.closeSync(fd)
    }
  }
  function readIfValid() {
    try {
      return read()
    } catch {
      return undefined
    }
  }
  let picking = false
  const receive: ProfileRequest = async (request) => {
    try {
      if (request?.action === 'status') {
        const profile = read()
        return profile ? { profile } : {}
      }
      if (picking) return { error: 'Finish choosing transcripts first.' }
      if (request?.action === 'build') {
        picking = true
        try {
          const files = await pick()
          if (!files?.length) return { cancelled: true }
          const result = await analyze(files)
          if (!result.style) return { error: result.error }
          const notes = request.notes === undefined ? read()?.notes : request.notes
          const profile = cleanSpeakingProfile({ notes, style: result.style })
          return profile ? { profile } : { error: badGuide }
        } catch {
          return { error: 'Could not read the transcripts. Choose UTF-8 text files on this computer.' }
        } finally {
          picking = false
        }
      }
      if (request?.action === 'remove') {
        const { file, entry } = location()
        if (entry) fs.unlinkSync(file)
        return {}
      }
      if (request?.action !== 'save') return { error: 'Unknown speaking profile action.' }
      // An explicit Save can also repair a malformed, manually edited guide.
      const style = request.style === undefined ? readIfValid()?.style : request.style
      const profile = cleanSpeakingProfile({ notes: request.notes, style })
      if (!profile) return { error: badGuide }
      const json = JSON.stringify(profile, null, 2) + '\n'
      if (Buffer.byteLength(json) > profileLimit) return { error: badGuide }
      const { file } = location(true)
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        fs.writeFileSync(temp, json, { flag: 'wx', mode: 0o600, flush: true })
        atomicRenameSync(temp, file)
      } finally {
        try {
          fs.rmSync(temp, { force: true })
        } catch {}
      }
      return { profile }
    } catch {
      return { error: 'Could not access the speaking profile on this computer. Check the local profile file.' }
    }
  }
  host = { read, busy: () => picking, request: receive }
  return receive
}
