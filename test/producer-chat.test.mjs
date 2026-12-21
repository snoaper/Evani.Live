import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { build } from 'esbuild'

// Only inject the current bridge state. The stream parser, polling fallback,
// moderation, cancellations and producer projection below are production code.
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    loader: 'ts',
    contents:
      readFileSync('preview/youtube.ts', 'utf8') +
      `
      export function fixture(fetch) {
        client = { token: async () => 'fixture', fetch }
        session = 'sender-private'
        processOut = { exitCode: 0 }
        broadcast = { id: 'public-id', title: 'The Loop', life: 'live', liveChatId: 'chat-one' }
        state.phase = 'Live'
        lastChunk = lastOutput = Date.now()
        nextStats = nextSubs = Infinity
      }
      export function progress(age = 0) { state.encoderLastProgressAt = lastOutput = Date.now() - age }
      export function changeChat(id) { refreshBroadcast({...broadcast, liveChatId:id}) }
      export function retry() { nextChat = 0 }
      export function disconnect() { changeAccount() }
      export function shutdown() { return stop('', true) }
      export { update }
    `,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
})

function studio(fetch) {
  const mod = {}
  new Function('module', 'require', '__dirname', 'setInterval', outputFiles[0].text)(
    mod,
    createRequire(import.meta.url),
    resolve('preview'),
    () => ({ unref() {} }),
  )
  const bridge = mod.exports
  assert.equal(bridge.producerBroadcast(), null)
  bridge.fixture(fetch)
  return bridge
}
const at = Date.parse('2026-03-08T02:03:04Z')
const message = (id, owner = false) => ({
  id,
  authorDetails: { displayName: 'Alex', channelId: 'user-' + id, isChatOwner: owner },
  snippet: { type: 'TEXT_MESSAGE_EVENT', displayMessage: 'Again? 🎸', publishedAt: new Date(at).toISOString() },
})
function openStream() {
  let controller
  const body = new ReadableStream({
    start(c) {
      controller = c
    },
  })
  let first = true
  return {
    response: new Response(body),
    push(page) {
      controller.enqueue(new TextEncoder().encode((first ? '[' : ',') + JSON.stringify(page)))
      first = false
    },
    end() {
      controller.enqueue(new TextEncoder().encode(']'))
      controller.close()
    },
  }
}

test('streamed messages arrive before disconnect, respect moderation, and omit private identifiers', async () => {
  const feed = openStream()
  const urls = []
  const bridge = studio(async (url) => {
    urls.push(url)
    return feed.response
  })
  await bridge.update()
  await bridge.update()
  assert.equal(urls.length, 1)
  assert.match(urls[0], /liveChat\/messages\/stream\?/)
  feed.push({ items: [message('first'), message('host', true)] })
  await flush()
  assert.deepEqual(bridge.producerBroadcast(), { id: 'public-id', title: 'The Loop', live: false, chat: [] })
  bridge.progress()
  assert.deepEqual(bridge.producerBroadcast(), {
    id: 'public-id',
    title: 'The Loop',
    live: true,
    chat: [{ id: 'first', author: 'Alex', text: 'Again? 🎸', at }],
  })
  feed.push({
    items: [
      message('first'),
      message('second'),
      message('third'),
      {
        id: 'removal',
        snippet: { type: 'MESSAGE_DELETED_EVENT', messageDeletedDetails: { deletedMessageId: 'first' } },
      },
      {
        id: 'ban',
        snippet: { type: 'USER_BANNED_EVENT', userBannedDetails: { bannedUserDetails: { channelId: 'user-second' } } },
      },
    ],
  })
  await flush()
  assert.deepEqual(
    bridge.producerBroadcast().chat.map((m) => m.id),
    ['third'],
  )
  bridge.progress(6000)
  assert.equal(bridge.producerBroadcast().live, false)
  assert.deepEqual(bridge.producerBroadcast().chat, [])
  feed.end()
  await bridge.shutdown()
  assert.equal(bridge.producerBroadcast(), null)
})

test('normal close resumes from the latest token, then polling takes over without duplicating chat', async () => {
  const feed = openStream()
  const requests = []
  const bridge = studio(async (url) => {
    const u = new URL(url)
    requests.push([u.pathname.endsWith('/stream'), u.searchParams.get('pageToken')])
    if (requests.length === 1) return feed.response
    if (requests.length === 2) throw Error('Streaming connection unavailable')
    return Response.json({ items: [message('first'), message('second')], nextPageToken: 'poll-cursor' })
  })
  bridge.progress()
  await bridge.update()
  feed.push({ items: [message('first')], nextPageToken: 'resume-here' })
  feed.end()
  await flush()
  await bridge.update()
  assert.equal(requests.length, 1)
  bridge.retry()
  await bridge.update()
  await flush()
  assert.deepEqual(requests, [
    [true, null],
    [true, 'resume-here'],
    [false, 'resume-here'],
  ])
  assert.deepEqual(
    bridge.producerBroadcast().chat.map((m) => m.id),
    ['first', 'second'],
  )
  bridge.retry()
  await bridge.update()
  await flush()
  assert.deepEqual(requests.at(-1), [false, 'poll-cursor'])
  await bridge.shutdown()
})

test('a late page from an old chat or lost account cannot update the producer', async () => {
  const feeds = [openStream(), openStream()]
  const signals = []
  const bridge = studio(async (_, init) => {
    signals.push(init.signal)
    return feeds[signals.length - 1].response
  })
  bridge.progress()
  await bridge.update()
  await flush()
  bridge.changeChat('chat-two')
  assert.equal(signals[0].aborted, true)
  await bridge.update()
  feeds[1].push({ items: [message('current')] })
  // Simulate a buffered chunk reaching the parser after cancellation.
  feeds[0].push({ items: [message('old')] })
  feeds[0].end()
  await flush()
  assert.deepEqual(
    bridge.producerBroadcast().chat.map((m) => m.id),
    ['current'],
  )
  bridge.disconnect()
  assert.equal(signals[1].aborted, true)
  feeds[1].push({ items: [message('later')] })
  feeds[1].end()
  await flush()
  assert.deepEqual(bridge.producerBroadcast().chat, [])
  await bridge.shutdown()
})

test('an ended chat stops immediately without falling back or reopening', async () => {
  const feed = openStream()
  const requests = []
  const bridge = studio(async (_, init) => {
    requests.push(init.signal)
    return feed.response
  })
  bridge.progress()
  await bridge.update()
  feed.push({ items: [message('last')], offlineAt: 'now' })
  await flush()
  assert.equal(requests[0].aborted, true)
  assert.deepEqual(bridge.producerBroadcast().chat, [])
  bridge.retry()
  await bridge.update()
  await flush()
  assert.equal(requests.length, 1)
  feed.end()
  await bridge.shutdown()
})

test('stopping an event cancels a pending polling fallback and ignores its late response', async () => {
  let unblock, signal
  const bridge = studio(async (url, init) => {
    if (new URL(url).pathname.endsWith('/stream')) return Response.json([], { status: 501 })
    signal = init.signal
    return new Promise((resolve) => {
      unblock = resolve
    })
  })
  bridge.progress()
  await bridge.update()
  await flush()
  assert.equal(signal.aborted, false)
  await bridge.shutdown()
  assert.equal(signal.aborted, true)
  unblock(Response.json({ items: [message('too-late')] }))
  await flush()
  assert.equal(bridge.producerBroadcast(), null)
  const state = await bridge.youtube('state', Buffer.from('{}'))
  assert.deepEqual(state.messages, [])
  assert.equal(state.chat, false)
})
