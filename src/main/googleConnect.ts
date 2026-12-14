import { OAuthError, oauthEndpoints, signInWithBrowser, type TokenSet } from './mailOAuthCore'
import { parseGoogleClient, type GoogleClient } from './liveStudioCore'
import { myChannel, YT_SCOPE, YtError, type YtChannel, type YtClient } from './youtubeLiveCore'

type State =
  | 'needs_client'
  | 'signed_out'
  | 'expired'
  | 'saved'
  | 'select_client'
  | 'opening'
  | 'waiting_for_google'
  | 'checking'
  | 'connected'
  | 'cancelled'
  | 'failed'
  | 'blocked'
export interface GoogleStatus {
  state: State
  pending: boolean
  channel: string | null
  message: string
}

type Saved = { hasClient: boolean; signedIn: boolean; expired: boolean }
interface Dependencies {
  saved: () => Saved
  blocked: () => string | null
  existing: YtClient
  client: () => GoogleClient | null
  choose: (signal: AbortSignal) => Promise<GoogleClient | null>
  open: (url: string) => Promise<void>
  commit: (channel: YtChannel, tokens?: TokenSet) => void
  changed: (status: GoogleStatus) => void
  fetch?: typeof fetch
  timeoutMs?: number
}

const state = (state: State, message: string, pending = false, channel: string | null = null): GoogleStatus => ({
  state,
  pending,
  channel,
  message,
})

export function desktopClient(source: string): GoogleClient {
  const clean = source.replace(/^\uFEFF/, '')
  let installed = false
  try {
    installed = !!JSON.parse(clean)?.installed
  } catch {}
  const client = installed && parseGoogleClient(clean)
  if (!client || !client.clientSecret) throw new OAuthError('config', 'Choose the downloaded Desktop app JSON file.')
  return client
}

// Only fixed messages and the verified channel name may cross the MCP boundary.
// Provider errors can contain account details, paths, codes or other private fields.
function problem(error: unknown): GoogleStatus {
  if (error instanceof OAuthError) {
    if (error.kind === 'denied') return state('cancelled', 'Google sign-in was cancelled or declined.')
    if (error.kind === 'timeout') return state('failed', 'The sign-in timed out. Ask Codex to connect Google again.')
    if (error.kind === 'config')
      return state(
        'failed',
        'Check the Desktop app OAuth client in Google Cloud. Choose its downloaded JSON in Computer Setup and try again.',
      )
    if (error.kind === 'expired') return state('expired', 'Google needs a new sign-in. Please reconnect.')
  }
  if (error instanceof YtError) {
    if (['accessNotConfigured', 'SERVICE_DISABLED'].includes(error.reason))
      return state('failed', 'Enable YouTube Data API v3 for this Google Cloud project, then retry.')
    if (['quotaExceeded', 'rateLimitExceeded', 'dailyLimitExceeded'].includes(error.reason))
      return state('failed', 'The YouTube API quota is exhausted. Try again later.')
    if (error.status === 403)
      return state(
        'failed',
        'YouTube denied access. Check that YouTube Data API v3 is enabled and grant YouTube access in Google.',
      )
    if (error.status === 401) return state('expired', 'The saved Google connection needs to be renewed.')
  }
  return state('failed', 'Could not finish connecting to YouTube. Check the browser and your connection, then try again.')
}

export function createGoogleConnection(d: Dependencies) {
  let latest: GoogleStatus | undefined
  let active: AbortController | undefined
  const watchers = new Set<() => void>()
  function status(): GoogleStatus {
    if (latest?.pending) return latest
    const saved = d.saved()
    if (saved.expired && (!latest || latest.state === 'connected'))
      return state('expired', 'Google sign-in has expired. Reconnect to YouTube.')
    if (latest) return latest
    if (saved.signedIn) return state('saved', 'A sign-in is saved. Connect to verify the YouTube channel.')
    return saved.hasClient
      ? state('signed_out', 'Ready for Google sign-in.')
      : state('needs_client', 'Select a Desktop OAuth client in Evani Live on first use.')
  }
  function update(s: GoogleStatus) {
    latest = s
    d.changed(s)
    for (const notify of [...watchers]) notify()
    return s
  }
  function wait(seconds = 0): Promise<GoogleStatus> {
    const current = status()
    if (!current.pending || !seconds) return Promise.resolve(current)
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        watchers.delete(finish)
        resolve(status())
      }
      const timer = setTimeout(finish, Math.min(seconds, 20) * 1000)
      watchers.add(finish)
    })
  }
  async function run(controller: AbortController, replace: boolean) {
    const { signal } = controller
    const saved = d.saved()
    let me: YtChannel | null = null
    let tokens: TokenSet | undefined
    if (saved.signedIn && !saved.expired) {
      // Verify a saved grant with the authenticated channel API. An API key or
      // cached channel name alone does not establish an active connection.
      update(state('checking', 'Checking your saved YouTube connection…', true))
      try {
        me = await myChannel(d.existing)
        if (!me) return state('failed', 'Google did not return a YouTube channel. Choose an account with a channel.')
      } catch (error) {
        if (!d.saved().expired && !(error instanceof YtError && error.status === 401)) throw error
      }
    }
    signal.throwIfAborted()
    if (!me) {
      let key = replace ? null : d.client()
      if (!key) {
        update(
          state(
            'select_client',
            'Choose your Google Desktop OAuth JSON in the Evani Live file picker. If you need a client, cancel to see setup instructions.',
            true,
          ),
        )
        key = await d.choose(signal)
        signal.throwIfAborted()
        if (!key) return state('cancelled', 'No client selected. Computer Setup in Evani Live shows how to create one.')
      }
      update(state('opening', 'Opening Google in your default browser…', true))
      tokens = await signInWithBrowser({
        provider: 'google',
        ep: oauthEndpoints('google'),
        key,
        scopes: [YT_SCOPE],
        signal,
        timeoutMs: d.timeoutMs,
        fetch: d.fetch ?? fetch,
        openBrowser: async (url) => {
          signal.throwIfAborted()
          await d.open(url)
          signal.throwIfAborted()
          update(
            state(
              'waiting_for_google',
              'Choose your account and approve YouTube access on Google’s page in your browser.',
              true,
            ),
          )
        },
      })
      signal.throwIfAborted()
      update(state('checking', 'Confirming your YouTube channel…', true))
      const token = tokens.accessToken
      me = await myChannel({ token: async () => token, fetch: d.fetch })
      signal.throwIfAborted()
      if (!me) return state('failed', 'Google did not return a YouTube channel. Choose an account with a channel.')
    }
    const blocked = d.blocked()
    if (blocked) return state('blocked', blocked)
    try {
      d.commit(me, tokens)
    } catch {
      return state('failed', 'Evani Live could not save the connection securely. Check Windows storage and try again.')
    }
    return state(
      'connected',
      'YouTube channel verified. No stream was started.',
      false,
      me.title.replace(/[\u0000-\u001f]/g, ' ').slice(0, 120),
    )
  }
  function start(replace = false): GoogleStatus {
    if (active) return status()
    const blocked = d.blocked()
    if (blocked) return state('blocked', blocked)
    const controller = new AbortController()
    active = controller
    void run(controller, replace)
      .catch(problem)
      .then((s) => {
        if (active !== controller) return
        active = undefined
        update(s)
      })
    return status()
  }
  function cancel() {
    if (!active) return
    active.abort()
    active = undefined
    update(state('cancelled', 'Google sign-in cancelled.'))
  }
  return {
    start,
    status,
    wait,
    cancel,
    reset() {
      cancel()
      latest = undefined
    },
  }
}
