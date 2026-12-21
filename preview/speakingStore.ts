import { createHash, randomUUID } from 'node:crypto'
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
  type Stats,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cleanSpeakingProfile, type SpeakingProfile } from '../src/shared/speakingProfile'

// Local guide format for a channel owner or Codex after installation:
// ~/Library/Application Support/Evani Live/Speaking profiles/<sha256(channelId)>.json
// Hash the exact case-sensitive channel ID as UTF-8, no newline. Directory
// 0700, file 0600. A minimal guide is {"notes":"Use short, direct sentences."}
// Use the same plain JSON as the editor. Never store transcripts here.
const maxBytes = 16 * 1024
function check(info: Stats, directory = false) {
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw Error()
  if (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)) throw Error()
}

export function speakingStore(channelId: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(channelId)) throw Error()
  const dir = join(homedir(), 'Library', 'Application Support', 'Evani Live', 'Speaking profiles')
  const file = join(dir, createHash('sha256').update(channelId).digest('hex') + '.json')

  function exists() {
    const folder = lstatSync(dir, { throwIfNoEntry: false })
    if (!folder) return false
    check(folder, true)
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (!info) return false
    check(info)
    return true
  }

  function read(): SpeakingProfile | undefined {
    if (!exists()) return
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      check(fstatSync(fd))
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)))
      const profile = cleanSpeakingProfile(value)
      if (!profile) throw Error()
      return profile
    } finally {
      closeSync(fd)
    }
  }

  // Keep the ownership check and the atomic local commit in the same
  // event-loop turn. An old tab cannot publish after another tab takes over.
  function save(data: SpeakingProfile, current: () => boolean) {
    const profile = cleanSpeakingProfile(data)
    if (!profile) throw Error()
    const json = JSON.stringify(profile) + '\n'
    if (Buffer.byteLength(json) > maxBytes) throw Error()
    if (!current()) return false
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    exists()
    const temp = file + '.' + randomUUID() + '.tmp'
    const fd = openSync(temp, 'wx', 0o600)
    let committed = false
    try {
      try {
        writeFileSync(fd, json)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      if (!current()) return false
      renameSync(temp, file)
      committed = true
      return true
    } finally {
      if (!committed) unlinkSync(temp)
    }
  }

  function remove(current: () => boolean) {
    if (!exists()) return current()
    if (!current()) return false
    unlinkSync(file)
    return true
  }
  return { read, save, remove }
}
