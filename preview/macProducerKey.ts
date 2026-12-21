import { join } from 'node:path'
import { runKeychain } from './youtubeKeychain'

const valid = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 20 && value.length <= 512 && /^sk-[A-Za-z0-9_-]+$/.test(value)

// The helper owns a separate, non-synchronizing Keychain item. Never copy
// the existing environment value or return either credential to a window.
export function createMacProducerKey(
  fallback: () => string,
  run = runKeychain.bind(null, join(__dirname, 'evani-openai-keychain')),
) {
  let saved = ''
  let busy = false
  let unavailable = false
  async function load() {
    const raw = await run('read')
    if (raw === null) return ''
    const value = JSON.parse(raw)?.value
    if (!valid(value)) throw Error()
    return value as string
  }
  const ready = load()
    .then((value) => {
      saved = value
    })
    .catch(() => {
      unavailable = true
    })
  // Don't silently bill a fallback project if a protected item cannot be read.
  const current = () => (unavailable ? '' : saved || fallback())
  const status = (error?: string) => ({
    configured: !!current(),
    saved: !!saved,
    ...(error && { error }),
  })
  async function request(data: unknown, editable: () => boolean) {
    await ready
    const input = data as { action?: unknown; value?: unknown } | null
    if (input?.action === 'status') {
      if (unavailable && !busy) {
        try {
          saved = await load()
          unavailable = false
        } catch {
          /* Retry when the host reopens Settings. */
        }
      }
      return status(unavailable ? 'Mac Keychain unavailable. Check that it is unlocked.' : undefined)
    }
    if (busy || !editable()) return status('Finish the stream, voice conversation or previous edit first.')
    if (input?.action !== 'save' && input?.action !== 'remove') return status('Unknown settings action.')
    const value = typeof input.value === 'string' ? input.value.trim() : ''
    if (input.action === 'save' && !valid(value)) return status('Enter an OpenAI API key starting with sk-.')
    busy = true
    try {
      // Avoid replacing an item we could not read or a newer edit.
      const before = await load()
      unavailable = false
      if (before !== saved) {
        saved = before
        return status('Settings changed. Review the current setting and try again.')
      }
      if (!editable()) return status('Finish the stream or voice conversation first.')
      if (input.action === 'save') await run('write', JSON.stringify({ value }))
      else if (saved) await run('delete')
      saved = await load()
      if (saved !== (input.action === 'save' ? value : '')) throw Error()
      return status()
    } catch {
      unavailable = true
      return status('Could not confirm the change. Check that your Mac Keychain is unlocked.')
    } finally {
      busy = false
    }
  }
  return { ready, current, request }
}
