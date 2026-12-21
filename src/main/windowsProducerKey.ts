import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { atomicRenameSync } from './atomicRenameCore'

type Protection = Pick<
  typeof import('electron').safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
>
type Status = { configured: boolean; saved: boolean; error?: string }
const validKey = /^sk-[A-Za-z0-9_-]{17,509}$/
const maxBytes = 16 * 1024
const environmentKey = () => (process.env.EVANI_OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim()
let current = environmentKey

// Main process only. Live Producer polls readiness frequently, so decrypt once
// at startup and refresh on explicit settings requests, never on a frame tick.
export function windowsProducerKey() {
  return current()
}

// Called only in the interactive Windows studio after app.whenReady(). Keep
// this separate from roaming project data, templates and the YouTube store.
export function configureWindowsProducerKey(root: string | undefined, storage: Protection, fallback = environmentKey) {
  let saved = false
  // Only an absent entry (undefined) permits an environment fallback. An
  // unreadable store ('') must not silently charge another project.
  let key: string | undefined
  const activeKey = () => key ?? fallback()
  current = activeKey
  function status(error?: string): Status {
    return { configured: !!activeKey(), saved, ...(error ? { error } : {}) }
  }
  function location(create: boolean) {
    if (!root || !path.isAbsolute(root) || /^[/\\]{2}/.test(root)) throw Error()
    if (!fs.lstatSync(root).isDirectory()) throw Error()
    let dir = root
    for (const part of ['Evani Live', 'Producer']) {
      dir = path.join(dir, part)
      const entry = fs.lstatSync(dir, { throwIfNoEntry: false })
      if (entry && !entry.isDirectory()) throw Error()
      if (!entry && create) fs.mkdirSync(dir, { mode: 0o700 })
    }
    const file = path.join(dir, 'openai.bin')
    const entry = fs.lstatSync(file, { throwIfNoEntry: false })
    if (entry && (!entry.isFile() || entry.nlink !== 1)) throw Error()
    return { file, entry }
  }
  function refresh() {
    saved = false
    key = ''
    try {
      const { file, entry } = location(false)
      saved = !!entry
      if (!entry) {
        key = undefined
        return status()
      }
      if (!storage.isEncryptionAvailable() || !entry.size || entry.size > maxBytes) throw Error()
      const value = storage.decryptString(fs.readFileSync(file))
      if (!validKey.test(value)) throw Error()
      key = value
      return status()
    } catch {
      return status('Windows could not read the protected Producer key. Replace or forget it in Settings.')
    }
  }
  refresh()
  return (action: unknown, value?: unknown): Status => {
    if (action === 'status') return refresh()
    if (action === 'remove') {
      try {
        const { file, entry } = location(false)
        if (entry) fs.unlinkSync(file)
        key = undefined
        saved = false
        return status()
      } catch {
        return status('Windows could not remove the protected Producer key.')
      }
    }
    if (action !== 'save') return status('Unknown Producer key action.')
    const next = typeof value === 'string' ? value.trim() : ''
    if (!validKey.test(next)) return status('Enter a valid OpenAI API key starting with sk-.')
    try {
      if (!storage.isEncryptionAvailable()) throw Error()
      const sealed = storage.encryptString(next)
      if (!sealed.length || sealed.length > maxBytes || sealed.includes(next) || storage.decryptString(sealed) !== next)
        throw Error()
      const { file } = location(true)
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        fs.writeFileSync(temp, sealed, { mode: 0o600, flag: 'wx', flush: true })
        atomicRenameSync(temp, file)
      } finally {
        try {
          fs.rmSync(temp, { force: true })
        } catch {}
      }
      key = next
      saved = true
      return status()
    } catch {
      // Never pass storage exceptions or user input back over IPC.
      return status('Windows could not protect and save the Producer key.')
    }
  }
}
