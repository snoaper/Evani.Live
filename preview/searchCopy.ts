import { execFile } from 'node:child_process'
import { constants, accessSync } from 'node:fs'
import { join } from 'node:path'
import { hasSubject, modelInput, streamBrief } from '../src/shared/liveSeo'

const helper = join(__dirname, 'evani-seo')
export function hasLocalWriter() {
  try {
    if (process.platform !== 'darwin') return false
    accessSync(helper, constants.X_OK)
    return true
  } catch {
    return false
  }
}

let writing = false

// One short-lived, local, text-only request. The caller has already checked
// the studio's Origin. No CLI arguments, files, raw logs or network provider.
export async function searchCopy(body: Buffer, signal?: AbortSignal) {
  if (writing || signal?.aborted || body.length > 32_768 || !hasLocalWriter()) return null
  const data = JSON.parse(body.toString())
  if (
    !data ||
    typeof data.title !== 'string' ||
    typeof data.description !== 'string' ||
    !Array.isArray(data.tags) ||
    !data.tags.every((t: unknown) => typeof t === 'string')
  )
    return null
  const brief = streamBrief(data)
  if (!hasSubject(brief)) return null
  writing = true
  try {
    const input = JSON.stringify(modelInput(brief))
    return await new Promise<unknown>((resolve) => {
      const job = execFile(
        helper,
        [],
        { encoding: 'utf8', signal, timeout: 12_000, maxBuffer: 16_384, env: {} },
        (error, output) => {
          if (error || !output) return resolve(null)
          try {
            const { title, opening, keywords } = JSON.parse(output)
            if (typeof title === 'string' && typeof opening === 'string' && Array.isArray(keywords))
              return resolve({ title, opening, keywords })
          } catch {
            /* fall back to the local formatter */
          }
          resolve(null)
        },
      )
      job.stdin?.on('error', () => {}) // A system with the model disabled exits immediately.
      job.stdin?.end(input)
    })
  } finally {
    writing = false
  }
}
