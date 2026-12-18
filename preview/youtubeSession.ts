import type { GoogleClient } from '../src/main/liveStudioCore'
import { needsRefresh, oauthEndpoints, refreshTokens, type TokenSet } from '../src/main/mailOAuthCore'
import { YtError, type YtClient } from '../src/main/youtubeLiveCore'

interface SessionOptions {
  key: GoogleClient
  signal: AbortSignal
  fetch: typeof fetch
  now: () => number
  refreshed: (tokens: TokenSet) => Promise<void>
  failed: (error: unknown) => void
}

// All studio windows, chat, counters and broadcast operations share one
// in-flight refresh. Only reads may be replayed after an HTTP 401.
export function youtubeSession(initial: TokenSet, options: SessionOptions) {
  let tokens = initial
  let version = 0
  let refreshing: Promise<string> | undefined
  const { signal, now } = options
  const send: typeof fetch = (url, init) => {
    signal.throwIfAborted()
    return options.fetch(url, {
      ...init,
      redirect: 'error',
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    })
  }
  async function renew() {
    const started = version
    try {
      const updated = await refreshTokens({
        provider: 'google',
        ep: oauthEndpoints('google'),
        key: options.key,
        refreshToken: tokens.refreshToken,
        fetch: send,
        now,
      })
      signal.throwIfAborted()
      if (started === version) {
        tokens = updated
        await options.refreshed(updated)
      }
      signal.throwIfAborted()
      return tokens.accessToken
    } catch (error) {
      // An older request must never replace a verified upgrade or sign it out.
      if (!signal.aborted && started !== version) return tokens.accessToken
      if (!signal.aborted) options.failed(error)
      throw error
    } finally {
      if (started === version) refreshing = undefined
    }
  }
  async function token() {
    signal.throwIfAborted()
    if (refreshing) return refreshing
    if (needsRefresh(tokens, now())) return (refreshing = renew())
    return tokens.accessToken
  }
  const client: YtClient = {
    token,
    async fetch(url, init) {
      const response = await send(url, init)
      if (response.status !== 401 || signal.aborted) return response
      const headers = new Headers(init?.headers)
      // Another request may already have replaced this access token.
      if (headers.get('Authorization') === 'Bearer ' + tokens.accessToken) tokens.expiresAt = 0
      if (init?.method !== 'GET') {
        // Refresh in the background, but never replay e.g. a chat or event.
        void token().catch(() => {})
        return response
      }
      await response.body?.cancel().catch(() => {})
      const fresh = await token()
      headers.set('Authorization', 'Bearer ' + fresh)
      const retried = await send(url, { ...init, headers })
      if (retried.status === 401 && tokens.accessToken === fresh && !signal.aborted)
        options.failed(new YtError('Google approval required.', 401, 'authError'))
      return retried
    },
  }
  // Keep the client and any in-flight operations intact when this same
  // channel grants more access. New requests use only the verified token.
  function replaceGrant(next: TokenSet) {
    signal.throwIfAborted()
    ++version
    tokens = next
    refreshing = undefined
  }
  return { client, tokens: () => tokens, replaceGrant }
}
