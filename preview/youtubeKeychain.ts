import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { desktopClient } from '../src/main/googleConnect'
import type { GoogleClient } from '../src/main/liveStudioCore'

// A client without a grant lets an interrupted first approval resume without
// retrieving the Desktop secret again. Only verified channels get a grant.
export interface SavedYouTube {
  v: 1
  key: GoogleClient
  grant?: { refreshToken: string; channelId: string; captions?: true }
}

export interface YouTubeStore {
  read(): Promise<SavedYouTube | null>
  write(value: SavedYouTube): Promise<void>
  delete(): Promise<void>
}

const limit = 32 * 1024
export class InvalidYouTubeRecord extends Error {}

export function validRefreshToken(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,16384}$/.test(value)
}

export function parseSavedYouTube(text: string): SavedYouTube {
  if (Buffer.byteLength(text) > limit) throw Error()
  const data = JSON.parse(text)
  if (data?.v !== 1) throw Error()
  const key = desktopClient(JSON.stringify({ installed: data.key }))
  if (!Object.hasOwn(data, 'grant')) return { v: 1, key }
  const { refreshToken, channelId } = data.grant
  if (typeof channelId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(channelId) || !validRefreshToken(refreshToken))
    throw Error()
  // Older records lack this flag. Only the exact boolean may enable captions.
  return { v: 1, key, grant: { refreshToken, channelId, ...(data.grant.captions === true && { captions: true }) } }
}

// Keep credentials out of argv, the environment, browser storage and files.
// The helper owns one item in this user's local (non-iCloud) Keychain.
const helper = join(__dirname, 'evani-youtube-keychain')
function checkHelper(path = helper) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o022 || !(stat.mode & 0o100)) throw Error()
}

export function runKeychain(path: string, op: 'read' | 'write' | 'delete', input?: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    checkHelper(path)
    const job = execFile(
      path,
      [op],
      { encoding: 'utf8', env: {}, timeout: 8000, maxBuffer: limit },
      (err, output) => {
        if (!err) resolve(output)
        else if (op === 'read' && err.code === 2) resolve(null)
        else if (op === 'read' && err.code === 3) reject(new InvalidYouTubeRecord())
        else reject(Error('Keychain unavailable'))
      },
    )
    // An early helper exit can close its input. Handle the exit above.
    job.stdin?.on('error', () => {})
    job.stdin?.end(input)
  })
}
const run = runKeychain.bind(null, helper)

export function macYouTubeStore(): YouTubeStore | undefined {
  if (process.platform !== 'darwin') return
  try {
    checkHelper()
  } catch {
    return
  }
  return {
    async read() {
      const result = await run('read')
      if (result === null) return null
      try {
        return parseSavedYouTube(result)
      } catch {
        throw new InvalidYouTubeRecord()
      }
    },
    async write(value) {
      const text = JSON.stringify(parseSavedYouTube(JSON.stringify(value)))
      await run('write', text)
      // Only display "Saved on this Mac" if this installation can read it.
      if ((await run('read')) !== text) throw Error()
    },
    async delete() {
      await run('delete')
    },
  }
}
