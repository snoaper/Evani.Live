import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { createHash } from 'node:crypto'

// The manager is pure until startup(). Only inject synthetic storage and
// Google responses, never the production helper or a signed-in browser.
const dir = mkdtempSync(join(tmpdir(), 'evani-youtube-test-'))
const outfile = join(dir, 'connection.cjs')
await build({
  stdin: {
    resolveDir: resolve('preview'),
    contents:
      'export * from "./youtubeConnection"; export * from "./youtubeReturn"; export { parseSavedYouTube, InvalidYouTubeRecord } from "./youtubeKeychain"',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  outfile,
})
const { createYouTubeConnection, parseSavedYouTube, InvalidYouTubeRecord, youtubeReturnPage } = createRequire(
  import.meta.url,
)(outfile)
rmSync(dir, { recursive: true, force: true })

const key = { clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'fake-client-secret' }
const desktop = JSON.stringify({ installed: key })
const verified = { v: 1, key, grant: { refreshToken: 'fake-refresh', channelId: 'UC_test' } }
const credentials = { accessToken: 'fake-access', expiresAt: 3_600_000, refreshToken: 'fake-refresh' }
const scopes = ['https://www.googleapis.com/auth/youtube', 'https://www.googleapis.com/auth/youtube.force-ssl']
const upgraded = { ...credentials, scopes, accessToken: 'fake-access-new', refreshToken: 'fake-refresh-new' }
const withCaptions = { ...verified, grant: { ...verified.grant, refreshToken: upgraded.refreshToken, captions: true } }
const defer = () => Promise.withResolvers()
const privateFields = /fake-(client|access|refresh|rotated)|not-for-display|code_verifier|client_secret|refreshToken/
function vault(value = null) {
  return {
    value,
    reads: 0,
    writes: 0,
    async read() {
      this.reads++
      return structuredClone(this.value)
    },
    async write(data) {
      this.writes++
      this.value = parseSavedYouTube(JSON.stringify(data))
    },
    async delete() {
      this.value = null
    },
  }
}
function harness(extra = {}) {
  const h = {
    now: 0,
    logins: 0,
    tokens: 0,
    checks: 0,
    requests: [],
    channel: undefined,
    client: undefined,
    timestamp: () => h.now,
    async fetch(input, options) {
      const url = new URL(input)
      const auth = new Headers(options.headers).get('authorization')
      if (url.hostname === 'oauth2.googleapis.com') {
        h.tokens++
        const fields = new URLSearchParams(options.body)
        assert.equal(fields.get('client_secret'), key.clientSecret)
        h.requests.push(fields.get('refresh_token'))
        if (h.onToken) return h.onToken(fields)
        return Response.json({ access_token: 'fake-access-' + h.tokens, expires_in: 3600 })
      }
      assert.equal(url.hostname, 'www.googleapis.com')
      assert.equal(options.method, 'GET')
      assert.equal(url.pathname, '/youtube/v3/channels')
      assert.match(auth, /^Bearer fake-access/)
      h.checks++
      if (h.onChannel) return h.onChannel(auth)
      return Response.json({ items: [{ id: 'UC_test', snippet: { title: 'Rehearsal' } }] })
    },
  }
  h.account = createYouTubeConnection({
    fetch: h.fetch,
    now: h.timestamp,
    async signIn(params) {
      h.logins++
      assert.equal(params.key.clientId, key.clientId)
      assert.deepEqual(params.scopes, ['https://www.googleapis.com/auth/youtube'])
      assert.equal(params.returnToStudio, true)
      params.openBrowser('https://accounts.google.com/authorize')
      return { ...credentials }
    },
    changed(client, channel) {
      h.channel = channel?.title
      h.client = client
    },
    ...extra,
  })
  h.view = () => {
    const s = h.account.view()
    assert.doesNotMatch(JSON.stringify(s), privateFields)
    return s
  }
  return h
}

test('real loopback approval uses PKCE and offline access, then verifies before publishing account status', async (t) => {
  const store = vault()
  const a = harness({ signIn: undefined })
  await a.account.startup(store)
  t.after(() => a.account.disconnect())
  a.account.connect(desktop)
  while (!a.view().authorize && a.view().pending) await flush()
  const auth = new URL(a.view().authorize)
  assert.equal(auth.origin, 'https://accounts.google.com')
  assert.equal(auth.searchParams.get('access_type'), 'offline')
  assert.equal(auth.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  const callback = new URL(auth.searchParams.get('redirect_uri'))
  assert.equal(callback.hostname, '127.0.0.1')
  callback.searchParams.set('code', 'fake-not-for-display')
  callback.searchParams.set('state', auth.searchParams.get('state'))
  a.onToken = (body) => {
    assert.equal(body.get('grant_type'), 'authorization_code')
    assert.equal(body.get('code'), 'fake-not-for-display')
    const challenge = createHash('sha256').update(body.get('code_verifier')).digest('base64url')
    assert.equal(challenge, auth.searchParams.get('code_challenge'))
    return Response.json({ access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600 })
  }
  const response = await fetch(callback, { redirect: 'manual' })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), 'http://127.0.0.1:41783/google-return')
  await flush()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().authorize, '')
  assert.deepEqual(store.value, verified)
})

test('Google return tab shows verified status only and never becomes a second studio', () => {
  for (const connection of [
    'checking',
    'authorizing',
    'connected',
    'signed_out',
    'blocked',
    'client_error',
    'retrying',
    'reauthorize',
  ]) {
    for (const remembered of [true, false]) {
      const page = youtubeReturnPage({
        connection,
        remembered,
        authorize: 'not-for-display',
        channel: '<script>not-for-display</script>',
      })
      assert.doesNotMatch(page, /not-for-display|<script|client_secret|refreshToken/)
      assert.equal(page.includes('http-equiv="refresh"'), ['checking', 'authorizing'].includes(connection))
      assert.equal(page.includes('YouTube connected'), connection === 'connected')
      assert.equal(page.includes('Saved on this Mac'), connection === 'connected' && remembered)
    }
  }
})

test('optional caption consent keeps the same client and checks both actual scopes and channel before saving', async (t) => {
  const store = vault(verified)
  const a = harness({ signIn: undefined })
  assert.throws(() => a.account.upgradeCaptions())
  await a.account.startup(store)
  t.after(() => a.account.disconnect())
  const original = a.client
  const revision = a.view().accountRevision
  assert.equal(a.view().captionsGranted, false)
  a.account.upgradeCaptions()
  assert.throws(() => a.account.upgradeCaptions())
  while (!a.view().authorize && a.view().pending) await flush()
  const auth = new URL(a.view().authorize)
  assert.equal(auth.origin, 'https://accounts.google.com')
  assert.equal(auth.searchParams.get('access_type'), 'offline')
  assert.equal(auth.searchParams.get('prompt'), 'consent')
  assert.deepEqual(auth.searchParams.get('scope').split(' '), scopes)
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().pending, true)
  assert.equal(a.view().upgradingCaptions, true)
  assert.match(youtubeReturnPage(a.view()), /Checking replay caption access/)
  assert.match(youtubeReturnPage(a.view()), /http-equiv="refresh"/)
  const callback = new URL(auth.searchParams.get('redirect_uri'))
  assert.equal(callback.hostname, '127.0.0.1')
  callback.searchParams.set('code', 'fake-not-for-display')
  callback.searchParams.set('state', auth.searchParams.get('state'))
  a.onToken = (body) => {
    assert.equal(body.get('grant_type'), 'authorization_code')
    return Response.json({
      access_token: upgraded.accessToken,
      refresh_token: upgraded.refreshToken,
      scope: [...scopes].reverse().join(' '),
    })
  }
  const check = defer()
  a.onChannel = (auth) => {
    assert.equal(auth, 'Bearer ' + upgraded.accessToken)
    return check.promise
  }
  const response = await fetch(callback, { redirect: 'manual' })
  assert.equal(response.status, 303)
  await flush()
  assert.equal(a.checks, 2)
  assert.equal(a.view().authorize, '')
  assert.equal(a.view().pending, true)
  assert.equal(a.view().captionsGranted, false)
  assert.equal(await original.token(), 'fake-access-1')
  assert.deepEqual(store.value, verified)
  check.resolve(Response.json({ items: [{ id: 'UC_test', snippet: { title: 'Rehearsal' } }] }))
  await flush()
  assert.equal(a.client, original)
  assert.equal(a.view().accountRevision, revision)
  assert.equal(a.view().pending, false)
  assert.equal(a.view().captionsGranted, true)
  assert.equal(a.view().remembered, true)
  assert.match(youtubeReturnPage(a.view()), /Replay caption access approved/)
  assert.equal(await original.token(), upgraded.accessToken)
  assert.throws(() => a.account.upgradeCaptions())
  assert.deepEqual(store.value, withCaptions)
  const b = harness()
  await b.account.startup(store)
  assert.deepEqual(b.requests, [upgraded.refreshToken])
  assert.equal(b.view().captionsGranted, true)
  assert.equal(b.logins, 0)
  assert.equal(b.view().remembered, true)
})

test('partial, denied, unavailable or different-channel caption approvals leave the valid sign-in untouched', async () => {
  for (const reason of ['missing', 'partial', 'no-base', 'malformed', 'denied', 'network', 'empty', 'wrong']) {
    const store = vault(verified)
    const a = harness({
      async signIn(params) {
        assert.deepEqual(params.scopes, scopes)
        if (reason === 'denied') throw Error('not-for-display')
        if (reason === 'missing') return credentials
        if (reason === 'malformed') return { ...upgraded, refreshToken: 'bad value' }
        if (reason === 'partial') return { ...upgraded, scopes: [scopes[0]] }
        if (reason === 'no-base') return { ...upgraded, scopes: [scopes[1]] }
        return upgraded
      },
    })
    await a.account.startup(store)
    const original = a.client
    a.onChannel = () => {
      if (reason === 'network') throw Error('not-for-display')
      return Response.json({ items: reason === 'empty' ? [] : [{ id: 'UC_other', snippet: { title: 'Rehearsal' } }] })
    }
    a.account.upgradeCaptions()
    await flush()
    assert.equal(a.view().pending, false)
    assert.equal(a.view().captionsGranted, false)
    assert.equal(a.view().connection, 'connected')
    assert.equal(a.view().remembered, true)
    assert.ok(a.view().connectionNotice)
    assert.match(youtubeReturnPage(a.view()), /Replay caption approval didn’t finish/)
    assert.equal(a.client, original)
    assert.equal(await original.token(), 'fake-access-1')
    assert.equal(a.checks, ['network', 'empty', 'wrong'].includes(reason) ? 2 : 1)
    assert.equal(store.writes, 0)
    assert.deepEqual(store.value, verified)
  }
})

test('late caption approval or verification cannot undo cancel or disconnect', async () => {
  for (const during of ['consent', 'verification', 'disconnect']) {
    const store = vault(verified)
    const wait = defer()
    const a = harness({ signIn: async () => (during === 'consent' ? wait.promise : upgraded) })
    await a.account.startup(store)
    a.onChannel = () => wait.promise
    a.account.upgradeCaptions()
    await flush()
    if (during === 'disconnect') await a.account.disconnect()
    else a.account.cancel()
    wait.resolve(during === 'consent' ? upgraded : Response.json({ items: [{ id: 'UC_test' }] }))
    await flush()
    assert.equal(a.view().captionsGranted, false)
    assert.equal(a.view().pending, false)
    assert.equal(store.writes, 0)
    if (during === 'disconnect') {
      assert.equal(a.view().connection, 'signed_out')
      assert.equal(store.value, null)
    } else {
      assert.equal(a.view().connection, 'connected')
      assert.match(a.view().connectionNotice, /cancelled/)
      assert.deepEqual(store.value, verified)
      assert.equal(await a.client.token(), 'fake-access-1')
    }
  }
})

test('a late refresh or invalid_grant for the old grant cannot replace or disconnect the upgraded channel', async () => {
  for (const status of [200, 400]) {
    const store = vault(verified)
    const a = harness({ signIn: async () => ({ ...upgraded, expiresAt: a.now + 3_600_000 }) })
    await a.account.startup(store)
    a.now += 3_500_000
    const old = defer()
    a.onToken = () => old.promise
    const request = a.client.token()
    a.account.upgradeCaptions()
    await flush()
    assert.equal(a.view().captionsGranted, true)
    assert.equal(await a.client.token(), upgraded.accessToken)
    old.resolve(
      status === 200
        ? Response.json({ access_token: 'fake-access-old', refresh_token: 'fake-rotated' })
        : Response.json({ error: 'invalid_grant' }, { status }),
    )
    assert.equal(await request, upgraded.accessToken)
    assert.equal(a.view().connection, 'connected')
    assert.deepEqual(store.value, withCaptions)
  }
})

test('caption access follows explicit refreshed scopes and survives rotation when Google omits unchanged scopes', async () => {
  const store = vault(withCaptions)
  const a = harness()
  await a.account.startup(store)
  a.onToken = () => Response.json({ access_token: 'fake-access-2', refresh_token: 'fake-rotated' })
  a.now += 3_500_000
  await a.client.token()
  assert.equal(a.view().captionsGranted, true)
  assert.equal(store.value.grant.captions, true)
  assert.equal(store.value.grant.refreshToken, 'fake-rotated')
  a.onToken = () => Response.json({ access_token: 'fake-access-3', scope: scopes[0] })
  a.now += 3_500_000
  await a.client.token()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().captionsGranted, false)
  assert.equal(store.value.grant.captions, undefined)
  assert.equal(a.logins, 0)
  for (const captions of ['true', 1, {}, false, null]) {
    const data = { ...verified, grant: { ...verified.grant, captions } }
    assert.deepEqual(parseSavedYouTube(JSON.stringify(data)), verified)
  }
})

test('successful approval with locked storage stays active and retries saving without another login', async () => {
  const store = vault(verified)
  const write = store.write
  const a = harness({ signIn: async () => upgraded })
  await a.account.startup(store)
  store.write = async () => {
    throw Error('not-for-display')
  }
  a.account.upgradeCaptions()
  await flush()
  assert.equal(a.view().captionsGranted, true)
  assert.equal(a.view().remembered, false)
  assert.match(a.view().connectionNotice, /Retrying/)
  assert.deepEqual(store.value, verified)
  store.write = write
  await a.account.retry()
  assert.equal(a.view().remembered, true)
  assert.deepEqual(store.value, withCaptions)
})

test('only explicit reset can remove a damaged entry', async () => {
  const store = vault(verified)
  store.read = async () => {
    throw new InvalidYouTubeRecord()
  }
  const a = harness()
  await a.account.startup(store)
  assert.equal(a.view().connection, 'blocked')
  assert.equal(a.view().canReset, true)
  assert.throws(() => a.account.connect(desktop))
  assert.deepEqual(store.value, verified)
  await a.account.disconnect()
  assert.equal(store.value, null)
  assert.equal(a.view().canReset, false)
})

test('first approval persists only the verified refresh grant, then a new manager restores without a browser', async () => {
  const store = vault()
  const a = harness()
  await a.account.startup(store)
  assert.equal(a.view().connection, 'signed_out')
  assert.throws(() => a.account.connect('{}'))
  assert.throws(() => a.account.connect(JSON.stringify({ web: key })))
  assert.equal(a.logins, 0)
  a.account.connect(desktop)
  assert.equal(a.view().pending, true)
  assert.throws(() => a.account.connect(desktop))
  await flush()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().remembered, true)
  assert.equal(a.view().authorize, '')
  assert.equal(a.channel, 'Rehearsal')
  assert.deepEqual(store.value, verified)
  assert.equal(a.logins, 1)
  assert.equal(a.tokens, 0)
  assert.throws(() => a.account.connect())
  const b = harness()
  const checking = b.account.startup(store)
  assert.equal(b.view().connection, 'checking')
  assert.equal(b.channel, undefined)
  await checking
  assert.equal(b.channel, 'Rehearsal')
  assert.equal(b.view().remembered, true)
  assert.equal(b.tokens, 1)
  assert.equal(b.checks, 1)
  assert.equal(b.logins, 0)
  assert.equal(store.reads, 2)
  await b.account.disconnect()
  assert.equal(b.channel, undefined)
  const c = harness()
  await c.account.startup(store)
  assert.equal(c.view().connection, 'signed_out')
  assert.equal(c.view().canReconnect, false)
  assert.equal(c.tokens, 0)
})

test('interrupted approval keeps just the Desktop client and ignores a late callback', async () => {
  const store = vault()
  const pending = defer()
  const a = harness({
    signIn(params) {
      params.openBrowser('https://accounts.google.com/authorize')
      return pending.promise
    },
  })
  await a.account.startup(store)
  a.account.connect(desktop)
  await flush()
  assert.deepEqual(store.value, { v: 1, key })
  a.account.cancel()
  pending.resolve(credentials)
  await flush()
  assert.equal(a.view().authorize, '')
  assert.equal(a.view().remembered, false)
  assert.equal(a.checks, 0)
  const b = harness()
  await b.account.startup(store)
  assert.equal(b.view().canReconnect, true)
  assert.equal(b.view().pending, false)
  b.account.connect()
  await flush()
  assert.equal(b.view().remembered, true)
})

test('simultaneous activity shares a refresh, persists rotation and keeps it when Google omits refresh_token', async () => {
  const store = vault(verified)
  const a = harness()
  await a.account.startup(store)
  const wait = defer()
  a.onToken = () => wait.promise
  a.now = 3_400_000
  const requests = Array.from({ length: 20 }, () => a.client.token())
  assert.equal(a.tokens, 2)
  wait.resolve(Response.json({ access_token: 'fake-access-2', refresh_token: 'fake-rotated', expires_in: 3600 }))
  assert.deepEqual(await Promise.all(requests), Array(20).fill('fake-access-2'))
  assert.equal(store.value.grant.refreshToken, 'fake-rotated')
  assert.equal(store.writes, 1)
  a.onToken = undefined
  a.now += 3_500_000
  await a.client.token()
  assert.equal(a.requests.at(-1), 'fake-rotated')
  assert.equal(store.writes, 1)
  assert.equal(a.view().remembered, true)
})

test('Keychain and network failures recover automatically and never trigger a sign-in or erase data', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = vault(verified)
  const read = store.read
  store.read = async () => {
    throw Error('not-for-display')
  }
  const a = harness()
  await a.account.startup(store)
  assert.equal(a.view().connection, 'blocked')
  assert.throws(() => a.account.connect(desktop))
  await assert.rejects(a.account.disconnect())
  store.read = read
  a.onToken = () => {
    throw Error('not-for-display')
  }
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(a.view().connection, 'retrying')
  assert.equal(a.view().remembered, true)
  a.onToken = undefined
  t.mock.timers.tick(15000)
  await flush()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.logins, 0)
  assert.equal(store.writes, 0)
  assert.deepEqual(store.value, verified)
})

test('an offline channel lookup after approval reuses the pending token without showing an unverified channel', async () => {
  const store = vault()
  const a = harness()
  a.onChannel = () => Response.json({ error: { message: 'not-for-display' } }, { status: 503 })
  await a.account.startup(store)
  a.account.connect(desktop)
  await flush()
  assert.equal(a.view().connection, 'retrying')
  assert.equal(a.view().remembered, false)
  assert.equal(a.channel, undefined)
  assert.equal(store.value.grant, undefined)
  a.onChannel = undefined
  await a.account.retry()
  assert.equal(a.view().remembered, true)
  assert.equal(a.logins, 1)
  assert.equal(a.tokens, 0)
})

test('invalid_grant requests reapproval with saved client, invalid_client requires correction', async () => {
  for (const reason of ['invalid_grant', 'invalid_client']) {
    const store = vault(verified)
    const a = harness()
    a.onToken = () => Response.json({ error: reason, error_description: 'not-for-display' }, { status: 400 })
    await a.account.startup(store)
    assert.equal(a.channel, undefined)
    assert.equal(a.logins, 0)
    if (reason === 'invalid_grant') {
      assert.equal(a.view().connection, 'reauthorize')
      assert.equal(a.view().canReconnect, true)
      a.account.connect()
      await flush()
      assert.equal(a.logins, 1)
      assert.equal(a.view().remembered, true)
    } else {
      assert.equal(a.view().connection, 'client_error')
      assert.equal(a.view().canReconnect, false)
      assert.throws(() => a.account.connect())
      a.account.connect(desktop)
      await flush()
      assert.equal(a.view().remembered, true)
    }
  }
})

test('never silently switches channels or trusts an empty API response after restart', async () => {
  for (const items of [[], [{ id: 'UC_unexpected', snippet: { title: 'Other' } }]]) {
    const store = vault(verified)
    const a = harness()
    a.onChannel = () => Response.json({ items })
    await a.account.startup(store)
    assert.equal(a.view().connection, 'reauthorize')
    assert.equal(a.client, undefined)
    assert.equal(store.writes, 0)
  }
})

test('save failures recover in the background. Failed deletion is visible until explicitly retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = vault()
  const write = store.write
  store.write = async () => {
    throw Error('not-for-display')
  }
  const a = harness()
  await a.account.startup(store)
  a.account.connect(desktop)
  await flush()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().remembered, false)
  assert.match(a.view().connectionNotice, /Retrying/)
  store.write = write
  t.mock.timers.tick(30000)
  await flush()
  assert.equal(a.view().remembered, true)
  assert.equal(a.view().connectionNotice, '')
  const remove = store.delete
  store.delete = async () => {
    throw Error('not-for-display')
  }
  await assert.rejects(a.account.disconnect())
  assert.match(a.view().connectionNotice, /Could not remove/)
  store.delete = remove
  await a.account.disconnect()
  assert.equal(store.value, null)
  assert.equal(a.view().canReconnect, false)
})

test('a late write or delayed refresh can never resurrect a disconnected session', async () => {
  for (const during of ['write', 'refresh']) {
    const store = vault(verified)
    const a = harness()
    await a.account.startup(store)
    const wait = defer()
    store.write = async (data) => {
      if (during === 'write') await wait.promise
      store.value = data
    }
    a.onToken = async () => {
      if (during === 'refresh') await wait.promise
      return Response.json({ access_token: 'fake-access', refresh_token: 'fake-rotated' })
    }
    a.now += 3_500_000
    const refresh = a.client.token()
    await flush()
    const done = a.account.disconnect()
    assert.throws(() => a.account.connect())
    wait.resolve()
    await done
    await assert.rejects(refresh)
    await flush()
    assert.equal(a.view().connection, 'signed_out')
    assert.equal(a.view().remembered, false)
    assert.equal(a.channel, undefined)
    assert.equal(store.value, null)
  }
})

test('401s renew and retry one read at most, never duplicate a write', async () => {
  const a = harness()
  a.onChannel = (auth) =>
    auth.endsWith('1') ? new Response('', { status: 401 }) : Response.json({ items: [{ id: 'UC_test' }] })
  await a.account.startup(vault(verified))
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.tokens, 2)
  assert.equal(a.checks, 2)
  const b = harness()
  b.onChannel = () => new Response('', { status: 401 })
  await b.account.startup(vault(verified))
  assert.equal(b.view().connection, 'reauthorize')
  assert.equal(b.checks, 2)
  const c = harness({
    fetch: async (url, opts) => {
      if (opts.method === 'POST' && url.endsWith('/event')) {
        c.writes = (c.writes ?? 0) + 1
        return new Response('', { status: 401 })
      }
      return c.fetch(url, opts)
    },
  })
  await c.account.startup(vault(verified))
  const result = await c.client.fetch('https://www.googleapis.com/event', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await c.client.token()) },
  })
  assert.equal(result.status, 401)
  assert.equal(c.writes, 1)
  await c.client.token()
  assert.equal(c.tokens, 2)
})

test('unsupported platforms are honest about session-only sign-in and malformed saves fail closed', async () => {
  const a = harness()
  await a.account.startup()
  a.account.connect(desktop)
  await flush()
  assert.equal(a.view().connection, 'connected')
  assert.equal(a.view().keychainAvailable, false)
  assert.equal(a.view().remembered, false)
  for (const entry of [
    { v: 2, key },
    { v: 1, key: {} },
    { v: 1, key, grant: null },
    { v: 1, key, grant: { refreshToken: 'bad value', channelId: 'a' } },
    { v: 1, key, grant: { refreshToken: 'test', channelId: 'bad id' } },
  ]) {
    assert.throws(() => parseSavedYouTube(JSON.stringify(entry)))
  }
  assert.throws(() => parseSavedYouTube(' '.repeat(40000)))
  assert.deepEqual(parseSavedYouTube(JSON.stringify({ ...verified, accessToken: 'forbidden' })), verified)
})
