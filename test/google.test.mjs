import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

fs.mkdirSync('.tmp', { recursive: true })
const dir = fs.mkdtempSync(path.resolve('.tmp/google-'))
const outfile = path.join(dir, 'test.cjs')
buildSync({
  stdin: {
    contents:
      "export * from './src/main/googleConnect';export { createLiveSecrets } from './src/main/liveStudioCore';export {YtError} from './src/main/youtubeLiveCore'",
    resolveDir: process.cwd(),
  },
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
})
const { createGoogleConnection, desktopClient, createLiveSecrets, YtError } = createRequire(import.meta.url)(outfile)
const key = { clientId: 'example.apps.googleusercontent.com', clientSecret: 'fixture_client_secret' }
const channel = { id: 'UCabc12345', title: 'Test channel' }
const tokens = { access_token: 'fixture_access', refresh_token: 'fixture_refresh', expires_in: 3600 }
const json = (body) => new Response(JSON.stringify(body))
const safe = (data) =>
  assert.doesNotMatch(JSON.stringify(data), /fixture_|client_secret|accounts\.google|access_token|code_verifier/)
function harness(overrides = {}) {
  const events = [],
    commits = [],
    urls = []
  const connection = createGoogleConnection({
    saved: () => ({ hasClient: true, signedIn: false, expired: false }),
    blocked: () => null,
    existing: {
      token: async () => {
        throw Error('no existing token expected')
      },
    },
    client: () => key,
    choose: async () => {
      throw Error('no file picker expected')
    },
    open: async (url) => {
      urls.push(new URL(url))
    },
    changed: (s) => {
      safe(s)
      events.push(s)
    },
    commit: (...a) => commits.push(a),
    timeoutMs: 5000,
    fetch: async (url, options) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        const data = new URLSearchParams(options.body)
        assert.equal(data.get('client_secret'), key.clientSecret)
        assert.equal(data.get('code'), 'fixture_code')
        assert.equal(data.get('redirect_uri'), urls[0].searchParams.get('redirect_uri'))
        assert.equal(
          createHash('sha256').update(data.get('code_verifier')).digest('base64url'),
          urls[0].searchParams.get('code_challenge'),
        )
        return json(tokens)
      }
      assert.equal(new URL(url).pathname, '/youtube/v3/channels')
      assert.equal(new URL(url).searchParams.get('mine'), 'true')
      assert.equal(options.headers.Authorization, 'Bearer fixture_access')
      return json({ items: [{ id: channel.id, snippet: { title: channel.title } }] })
    },
    ...overrides,
  })
  return { connection, events, commits, urls }
}
async function until(c, state) {
  for (let n = 0; n < 10; n++) {
    const current = c.status()
    if (current.state === state || !current.pending) return current
    await c.wait(1)
  }
  throw Error('Timed out waiting for ' + state)
}
async function respond(url, params) {
  const u = new URL(url.searchParams.get('redirect_uri'))
  assert.equal(u.hostname, '127.0.0.1')
  u.search = new URLSearchParams({ state: url.searchParams.get('state'), ...params }).toString()
  const response = await fetch(u, { headers: { Connection: 'close' } })
  const html = await response.text()
  safe(html)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return { html, status: response.status }
}

test('first connection selects a desktop client once, checks state and PKCE, and waits for a verified channel', async () => {
  let selected = 0
  const {
    connection: c,
    urls,
    commits,
    events,
  } = harness({
    saved: () => ({ hasClient: false, signedIn: false, expired: false }),
    client: () => null,
    choose: async () => {
      selected++
      return key
    },
  })
  assert.equal(c.status().state, 'needs_client')
  assert.equal(c.start().state, 'select_client')
  c.start()
  assert.equal((await until(c, 'waiting_for_google')).state, 'waiting_for_google')
  assert.equal(selected, 1)
  assert.equal(urls.length, 1)
  const [url] = urls
  assert.equal(url.origin, 'https://accounts.google.com')
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.ok(!url.href.includes('client_secret'))
  assert.equal((await respond(url, { code: 'fixture_code', state: 'wrong' })).status, 400)
  assert.equal(commits.length, 0)
  assert.equal(c.status().state, 'waiting_for_google')
  const done = c.wait(3)
  const { status, html } = await respond(url, { code: 'fixture_code' })
  assert.equal(status, 200)
  assert.doesNotMatch(html, /signed in/i)
  assert.equal((await done).state, 'checking')
  const final = await until(c, 'connected')
  assert.equal(final.state, 'connected')
  assert.equal(final.channel, channel.title)
  assert.equal(commits.length, 1)
  assert.equal(commits[0][1].refreshToken, tokens.refresh_token)
  safe(events)
})

test('verified saved grant skips browser and file picker', async () => {
  const {
    connection: c,
    urls,
    commits,
  } = harness({
    saved: () => ({ signedIn: true, hasClient: true, expired: false }),
    existing: {
      token: async () => 'saved',
      fetch: async () => json({ items: [{ id: channel.id, snippet: { title: channel.title } }] }),
    },
  })
  assert.equal(c.status().state, 'saved')
  c.start()
  assert.equal((await until(c, 'connected')).channel, channel.title)
  assert.equal(urls.length, 0)
  assert.equal(commits[0][1], undefined)
})

test('expired refresh opens new consent, denial does not commit credentials', async () => {
  let expired = false
  const {
    connection: c,
    urls,
    commits,
  } = harness({
    saved: () => ({ signedIn: true, hasClient: true, expired }),
    existing: {
      token: async () => {
        expired = true
        throw new YtError('fixture_token', 401, 'authError')
      },
    },
  })
  c.start()
  assert.equal((await until(c, 'waiting_for_google')).state, 'waiting_for_google')
  await respond(urls[0], { error: 'access_denied' })
  assert.equal((await until(c, 'cancelled')).state, 'cancelled')
  assert.equal(commits.length, 0)
})

test('failed or missing channel never becomes connected', async () => {
  for (const body of [{ items: [] }, { error: { message: 'fixture_access' } }]) {
    const {
      connection: c,
      urls,
      commits,
    } = harness({ fetch: async (url) => (url.endsWith('token') ? json(tokens) : json(body)) })
    c.start()
    await until(c, 'waiting_for_google')
    await respond(urls[0], { code: 'fixture_code' })
    const s = await until(c, 'failed')
    assert.equal(s.state, 'failed')
    assert.equal(s.channel, null)
    assert.equal(commits.length, 0)
  }
})

test('busy, cancelled, timed out and failed flows never leak a secret or make a second request', async () => {
  const blocked = harness({ blocked: () => 'A stream is running.' })
  assert.equal(blocked.connection.start().state, 'blocked')
  assert.equal(blocked.urls.length, 0)
  const cancelled = harness({ client: () => null, choose: async () => null })
  cancelled.connection.start()
  assert.equal((await cancelled.connection.wait(1)).state, 'cancelled')
  const slow = harness({ timeoutMs: 100 })
  slow.connection.start()
  assert.equal((await until(slow.connection, 'failed')).state, 'failed')
  const broken = harness({
    open: async () => {
      throw Error('fixture_access')
    },
  })
  broken.connection.start()
  assert.equal((await until(broken.connection, 'failed')).state, 'failed')
  const x = harness()
  x.connection.start()
  await until(x.connection, 'waiting_for_google')
  x.connection.cancel()
  assert.equal(x.connection.status().state, 'cancelled')
  assert.equal(x.commits.length, 0)
})

test('desktop credentials are distinct from web and API keys, and a new connection clears the old stream key', () => {
  const data = { client_id: key.clientId, client_secret: key.clientSecret }
  assert.deepEqual(desktopClient(JSON.stringify({ installed: data })), key)
  for (const invalid of [
    'api-key',
    JSON.stringify({ web: data }),
    JSON.stringify({ installed: { client_id: key.clientId } }),
  ]) {
    assert.throws(() => desktopClient(invalid), /Desktop app/)
  }
  const store = createLiveSecrets({
    file: path.join(dir, 'sample.bin'),
    canEncrypt: () => true,
    encrypt: (x) => Buffer.from(x),
    decrypt: (b) => b.toString(),
  })
  store.set('apiKey', 'fixture_public')
  store.set('stream', 'fixture_old_stream')
  store.connectChannel('fixture_refresh')
  assert.equal(store.get('token'), 'fixture_refresh')
  assert.equal(store.get('stream'), null)
  assert.equal(store.get('apiKey'), 'fixture_public')
})
