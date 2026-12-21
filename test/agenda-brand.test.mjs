import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'

// Exercise the shared Windows/Mac reader and the private Mac route without
// startup, a keychain, real tokens, background polling, or network access.
const script = buildSync({
  stdin: {
    loader: 'ts',
    resolveDir: resolve('preview'),
    contents: readFileSync('preview/youtube.ts', 'utf8') + '\nexport { changeAccount, agendaBrand }',
  },
  platform: 'node',
  bundle: true,
  format: 'cjs',
  write: false,
}).outputFiles[0].text
const banner = 'https://yt3.googleusercontent.com/banner'
const logo = 'https://yt3.ggpht.com/logo'
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const jpeg = Buffer.from('ffd8ffdb0004ffd9', 'hex')
const image = (data, type, headers) => new Response(data, { headers: { 'Content-Type': type, ...headers } })

function fixture() {
  const mod = { exports: {} }
  const state = {
    api: [],
    images: [],
    item: {
      id: 'my-channel',
      snippet: { title: 'Reviewed', thumbnails: { high: { url: logo } } },
      brandingSettings: { image: { bannerExternalUrl: banner } },
    },
    media: (url) => (url === logo ? image(png, 'image/png') : image(jpeg, 'image/jpeg')),
  }
  const cdn = async (url, init) => {
    state.images.push({ url, ...init })
    return state.media(url)
  }
  new Function('module', 'require', '__dirname', 'setInterval', 'fetch', script)(
    mod,
    createRequire(import.meta.url),
    resolve('preview'),
    () => ({ unref() {} }),
    cdn,
  )
  const { youtube, changeAccount, youtubeConnectionView, agendaBrand, StaleAccount } = mod.exports
  const client = {
    token: async () => 'fixture',
    fetch: async (url, init) => {
      state.api.push({ url: new URL(url), ...init })
      return Response.json({ items: [state.item] })
    },
  }
  const revision = youtubeConnectionView().accountRevision
  return Object.assign(state, {
    client,
    StaleAccount,
    connect: () => changeAccount(client, { id: 'my-channel', title: 'Previous' }),
    disconnect: () => changeAccount(),
    route: (accountRevision = revision) =>
      youtube(
        'agendaBrand',
        Buffer.from(JSON.stringify({ accountRevision, id: 'other', banner: 'https://example.com' })),
      ),
    read: (current = () => true) => agendaBrand(client, 'my-channel', 'Previous', current),
  })
}

test('only the current channel is read and CDN images never receive YouTube credentials', async () => {
  const f = fixture()
  assert.deepEqual(await f.route(), { channel: '' })
  f.connect()
  await assert.rejects(f.route('stale'), f.StaleAccount)
  assert.equal(f.api.length, 0)
  assert.deepEqual(await f.route(), {
    channel: 'Reviewed',
    banner: 'data:image/jpeg;base64,' + jpeg.toString('base64'),
    logo: 'data:image/png;base64,' + png.toString('base64'),
  })
  assert.equal(f.api.length, 1)
  const [request] = f.api
  assert.equal(request.url.origin + request.url.pathname, 'https://www.googleapis.com/youtube/v3/channels')
  assert.equal(request.url.searchParams.get('mine'), 'true')
  assert.equal(request.url.searchParams.has('id'), false)
  assert.equal(request.url.searchParams.get('part'), 'snippet,brandingSettings')
  assert.equal(request.headers.Authorization, 'Bearer fixture')
  assert.deepEqual(f.images.map((r) => r.url).sort(), [banner, logo].sort())
  for (const r of f.images) {
    assert.equal(r.credentials, 'omit')
    assert.equal(r.headers, undefined)
  }
  for (const r of [request, ...f.images]) {
    assert.equal(r.method, 'GET')
    assert.equal(r.redirect, 'error')
    assert.equal(r.body, undefined)
    assert.ok(r.signal instanceof AbortSignal)
  }
})

test('sign-out or a different channel discards pending artwork at every stage', async () => {
  const f = fixture()
  assert.deepEqual(await f.read(() => false), { channel: '' })
  assert.equal(f.api.length, 0)
  f.item.id = 'other'
  assert.deepEqual(await f.read(), { channel: '' })
  assert.equal(f.images.length, 0)
  f.item.id = 'my-channel'
  f.connect()
  f.media = () => {
    f.disconnect()
    return image(jpeg, 'image/jpeg')
  }
  await assert.rejects(f.route(), f.StaleAccount)
  f.client.token = async () => {
    throw Error('private')
  }
  assert.deepEqual(await f.read(), { channel: 'Previous' })
})

test('unapproved hosts, redirects, SVG and mismatched raster types are rejected', async () => {
  const f = fixture()
  for (const url of [
    'http://yt3.ggpht.com/logo',
    'https://yt3.ggpht.com.example.com/a',
    'https://yt3.ggpht.com@other.test/x',
    'https://user@yt3.ggpht.com/a',
    'https://yt3.ggpht.com:4443/a',
    'file:///image.png',
    'data:image/png;base64,abc',
  ]) {
    f.item.snippet.thumbnails.high.url = f.item.brandingSettings.image.bannerExternalUrl = url
    assert.deepEqual(await f.read(), { channel: 'Reviewed' })
  }
  assert.equal(f.images.length, 0)
  f.item.snippet.thumbnails.medium = { url: logo }
  for (const bad of [Response.redirect(banner), image('<svg></svg>', 'image/svg+xml'), image(png, 'image/jpeg')]) {
    f.media = () => bad
    assert.deepEqual(await f.read(), { channel: 'Reviewed' })
  }
  const webp = Buffer.from('RIFF0000WEBPVP8 ')
  f.media = () => image(webp, 'image/webp')
  assert.deepEqual(await f.read(), { channel: 'Reviewed', logo: 'data:image/webp;base64,' + webp.toString('base64') })
})

test('each image is bounded to 2 MiB even with missing or inaccurate Content-Length', async () => {
  const f = fixture()
  const limit = 2 * 1024 * 1024
  const full = Buffer.alloc(limit)
  png.copy(full)
  f.media = (url) =>
    url === logo ? image(full, 'image/png') : image(jpeg, 'image/jpeg', { 'Content-Length': String(limit + 1) })
  const exact = await f.read()
  assert.equal(exact.banner, undefined)
  assert.equal(exact.logo.length, 'data:image/png;base64,'.length + 4 * Math.ceil(limit / 3))
  const oversized = Buffer.concat([full, Buffer.alloc(1)])
  f.media = (url) => image(oversized, 'image/png', url === logo ? { 'Content-Length': '8' } : {})
  assert.deepEqual(await f.read(), { channel: 'Reviewed' })
})
