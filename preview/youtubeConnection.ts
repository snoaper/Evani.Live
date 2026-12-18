import { randomUUID } from 'node:crypto'
import { desktopClient } from '../src/main/googleConnect'
import { OAuthError, oauthEndpoints, signInWithBrowser, type TokenSet } from '../src/main/mailOAuthCore'
import { myChannel, YT_SCOPE, YtError, type YtChannel, type YtClient } from '../src/main/youtubeLiveCore'
import { InvalidYouTubeRecord, validRefreshToken, type SavedYouTube, type YouTubeStore } from './youtubeKeychain'
import { youtubeSession } from './youtubeSession'

const captionsScope = 'https://www.googleapis.com/auth/youtube.force-ssl'
function hasCaptionScopes(tokens: TokenSet) {
  return !!tokens.scopes?.includes(YT_SCOPE) && tokens.scopes.includes(captionsScope)
}

export interface ConnectionView {
  connection:
    | 'checking'
    | 'signed_out'
    | 'authorizing'
    | 'connected'
    | 'retrying'
    | 'reauthorize'
    | 'client_error'
    | 'blocked'
    | 'forgetting'
  pending: boolean
  upgradingCaptions: boolean
  captionsGranted: boolean
  captionApprovalFailed: boolean
  accountRevision: string
  canReset: boolean
  authorize: string
  remembered: boolean
  keychainAvailable: boolean
  canReconnect: boolean
  connectionNotice: string
}

type Options = {
  changed: (client?: YtClient, channel?: YtChannel) => void
  fetch?: typeof fetch
  now?: () => number
  signIn?: typeof signInWithBrowser
}

// One connection per studio process. Startup is explicit so importing this
// module never reads the Keychain or starts a Google login.
export function createYouTubeConnection(options: Options) {
  const request = options.fetch ?? fetch
  const now = options.now ?? Date.now
  let store: YouTubeStore | undefined
  let current: SavedYouTube | undefined
  let saved: SavedYouTube | undefined
  let status: ConnectionView['connection'] = 'signed_out'
  let accountRevision = randomUUID()
  let corrupt = false
  let notice = ''
  let authorize = ''
  let controller = new AbortController()
  let active: ReturnType<typeof youtubeSession> | undefined
  let approval: AbortController | undefined
  let captionNotice = ''
  let retryTimer: NodeJS.Timeout | undefined
  let saveTimer: NodeJS.Timeout | undefined
  let retryCount = 0
  let pendingTokens: TokenSet | undefined
  let changes = Promise.resolve()

  function view(): ConnectionView {
    return {
      connection: status,
      accountRevision,
      canReset: corrupt,
      pending: status === 'authorizing' || !!approval,
      upgradingCaptions: !!approval,
      captionsGranted: status === 'connected' && current?.grant?.captions === true,
      captionApprovalFailed: !!captionNotice,
      authorize,
      remembered: !!current?.grant && saved === current,
      keychainAvailable: !!store,
      canReconnect: !!current && status !== 'client_error',
      connectionNotice: notice || captionNotice,
    }
  }

  function finishApproval(message = '') {
    approval?.abort()
    approval = undefined
    authorize = ''
    captionNotice = message
  }
  function reset() {
    finishApproval()
    active = undefined
    controller.abort()
    controller = new AbortController()
    clearTimeout(retryTimer)
    return controller.signal
  }

  // Never allow late writes from a previous login to undo Disconnect.
  function enqueue(change: () => Promise<void>) {
    const task = changes.then(change)
    changes = task.catch(() => {})
    return task
  }
  function save() {
    const record = current
    const vault = store
    if (!vault || !record || saved === record) return Promise.resolve()
    clearTimeout(saveTimer)
    return enqueue(async () => {
      if (current !== record || saved === record || status === 'forgetting') return
      try {
        await vault.write(record)
        saved = record
        if (status === 'connected' && record === current) notice = ''
      } catch {
        if (current !== record || view().connection === 'forgetting') return
        if (status === 'connected') notice = 'Keychain save failed. Retrying automatically.'
        saveTimer = setTimeout(() => void save(), 30_000).unref()
      }
    })
  }
  function retryLater() {
    const delay = [5000, 15_000, 30_000, 60_000, 300_000][Math.min(4, retryCount++)]
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => void retry(), delay).unref()
  }
  function failed(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return
    reset()
    options.changed()
    if (error instanceof OAuthError && error.kind === 'config') {
      status = 'client_error'
      notice = 'Check the Desktop OAuth client and its secret.'
    } else if (
      (error instanceof OAuthError && error.kind === 'expired') ||
      (error instanceof YtError && (error.status === 401 || error.reason === 'insufficientPermissions'))
    ) {
      status = 'reauthorize'
      notice = 'Google needs your approval again.'
    } else {
      status = 'retrying'
      notice = 'YouTube is unavailable. Reconnecting automatically…'
      if (error instanceof YtError && error.status === 403)
        notice = ['accessNotConfigured', 'SERVICE_DISABLED'].includes(error.reason)
          ? 'Enable YouTube Data API v3 in Google Cloud. Retrying automatically.'
          : 'Check YouTube API access and quota. Retrying automatically.'
      retryLater()
      return
    }
    pendingTokens = undefined
  }

  async function verify(signal: AbortSignal) {
    if (signal.aborted || !current) return
    const { key, grant } = current
    status = 'checking'
    authorize = ''
    const tokens = pendingTokens ?? { accessToken: '', expiresAt: 0, refreshToken: grant!.refreshToken }
    const session = youtubeSession(tokens, {
      key,
      signal,
      now,
      fetch: request,
      async refreshed(updated) {
        if (signal.aborted) return
        if (!current?.grant) {
          if (pendingTokens) pendingTokens = updated
          return
        }
        const { channelId, refreshToken, captions } = current.grant
        // A background refresh can reduce access, but can't opt a user into
        // captions. Google may omit the unchanged scope list.
        const permitted = !!captions && (!updated.scopes || hasCaptionScopes(updated))
        if (refreshToken === updated.refreshToken && permitted === !!captions) return
        current = {
          v: 1,
          key,
          grant: { channelId, refreshToken: updated.refreshToken, ...(permitted && { captions: true }) },
        }
        await save()
      },
      failed: (error) => failed(error, signal),
    })
    try {
      const me = await myChannel(session.client)
      if (signal.aborted) return
      if (!me || (grant && me.id !== grant.channelId)) {
        reset()
        pendingTokens = undefined
        status = 'reauthorize'
        notice = me ? 'Google returned a different YouTube channel.' : 'Choose an account with a YouTube channel.'
        return
      }
      pendingTokens = undefined
      if (!grant) {
        const verified = session.tokens()
        current = {
          v: 1,
          key,
          grant: {
            channelId: me.id,
            refreshToken: verified.refreshToken,
            ...(hasCaptionScopes(verified) && { captions: true }),
          },
        }
        await save()
        if (signal.aborted) return
      }
      active = session
      status = 'connected'
      retryCount = 0
      notice = store && saved !== current ? 'Keychain save failed. Retrying automatically.' : ''
      options.changed(session.client, me)
    } catch (error) {
      failed(error, signal)
    }
  }

  async function restore() {
    if (!store) return
    const signal = reset()
    status = 'checking'
    notice = ''
    try {
      const entry = await store.read()
      if (signal.aborted) return
      corrupt = false
      saved = current = entry ?? undefined
      if (entry?.grant) return verify(signal)
      status = 'signed_out'
      if (entry) notice = 'Approve with Google to finish connecting.'
    } catch (error) {
      if (signal.aborted) return
      status = 'blocked'
      corrupt = error instanceof InvalidYouTubeRecord
      if (corrupt) {
        notice = 'The saved YouTube connection is damaged. Disconnect to reset it.'
        return
      }
      notice = 'Cannot read the saved YouTube connection. Check Keychain. Retrying automatically.'
      retryLater()
    }
  }

  function forApproval(signal: AbortSignal): typeof fetch {
    return (url, init) =>
      request(url, {
        ...init,
        redirect: 'error',
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      })
  }
  async function signIn(key: SavedYouTube['key'], signal: AbortSignal, scopes: string[]) {
    const login = options.signIn ?? signInWithBrowser
    return login({
      provider: 'google',
      ep: oauthEndpoints('google'),
      key,
      fetch: forApproval(signal),
      signal,
      scopes,
      now,
      returnToStudio: true,
      timeoutMs: 15 * 60_000,
      openBrowser(url) {
        if (!signal.aborted) authorize = url
      },
    })
  }

  function connect(source?: string) {
    if (!['signed_out', 'reauthorize', 'client_error'].includes(status)) throw Error()
    const key = source !== undefined ? desktopClient(source) : current?.key
    if (!key || (source === undefined && status === 'client_error')) throw Error()
    const signal = reset()
    accountRevision = randomUUID()
    retryCount = 0
    status = 'authorizing'
    notice = ''
    pendingTokens = undefined
    // Save the client before consent so an interruption or a timeout doesn't
    // force another download. Never replace a verified grant with a bare key.
    const rememberClient = !saved?.grant
    if (key !== current?.key || current?.grant) current = { v: 1, key }
    if (rememberClient) void save()
    void signIn(key, signal, [YT_SCOPE])
      .then(async (tokens) => {
        if (signal.aborted) return
        pendingTokens = tokens
        await verify(signal)
      })
      .catch((error) => {
        if (signal.aborted) return
        if (error instanceof OAuthError && error.kind === 'config') return failed(error, signal)
        reset()
        status = 'signed_out'
        notice = 'Google approval did not finish. Try again.'
      })
  }

  // Stage a separate Google approval while the existing client keeps working.
  // No candidate credentials reach that client or Keychain before verification.
  function upgradeCaptions() {
    if (status !== 'connected' || !active || !current?.grant || current.grant.captions || approval) throw Error()
    const session = active
    const { key, grant } = current
    captionNotice = ''
    approval = new AbortController()
    const { signal } = approval
    void signIn(key, signal, [YT_SCOPE, captionsScope])
      .then(async (tokens) => {
        if (signal.aborted) return
        authorize = ''
        if (!validRefreshToken(tokens.refreshToken))
          return finishApproval('Google did not provide lasting caption access. Please try again.')
        if (!hasCaptionScopes(tokens)) return finishApproval('Approve both YouTube permissions to use replay captions.')
        const me = await myChannel({ token: async () => tokens.accessToken, fetch: forApproval(signal) })
        if (signal.aborted) return
        if (!me || me.id !== grant.channelId)
          return finishApproval('Choose the currently connected YouTube channel to approve replay captions.')
        session.replaceGrant(tokens)
        current = { v: 1, key, grant: { channelId: me.id, refreshToken: tokens.refreshToken, captions: true } }
        finishApproval()
        await save()
      })
      .catch(() => {
        if (!signal.aborted) finishApproval('Replay caption approval did not finish. YouTube is still connected.')
      })
  }

  function cancel() {
    if (approval) return finishApproval('Replay caption approval cancelled. YouTube is still connected.')
    if (status !== 'authorizing') throw Error()
    reset()
    accountRevision = randomUUID()
    status = 'signed_out'
    notice = 'Google approval cancelled.'
  }
  async function retry() {
    if (status === 'blocked') return restore()
    if (status === 'retrying') return verify(reset())
    if (status === 'connected') return save()
  }
  async function disconnect() {
    if (status === 'forgetting' || (status === 'blocked' && !corrupt)) throw Error()
    status = 'forgetting'
    accountRevision = randomUUID()
    reset()
    clearTimeout(saveTimer)
    pendingTokens = undefined
    retryCount = 0
    options.changed()
    try {
      if (store) await enqueue(() => store!.delete())
      saved = current = undefined
      corrupt = false
      status = 'signed_out'
      notice = ''
    } catch {
      // Do not announce a successful sign-out while a restart could restore it.
      status = corrupt ? 'blocked' : 'signed_out'
      notice = 'Could not remove the saved connection. Unlock Keychain and disconnect again.'
      throw Error()
    }
  }
  return {
    startup(vault?: YouTubeStore) {
      store = vault
      return restore()
    },
    view,
    connect,
    upgradeCaptions,
    cancel,
    retry,
    disconnect,
  }
}
