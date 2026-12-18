import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const mocks = new Map([
  [
    'node:child_process',
    `
    import { EventEmitter } from 'node:events'
    import { PassThrough } from 'node:stream'
    export const fake = { procs: [] }
    export function spawn(_,args) {
      if (fake.fail && fake.procs.length) throw Error(args.at(-1))
      const proc = Object.assign(new EventEmitter(), { args, stdin:new PassThrough(), stderr:new PassThrough(), exitCode:0 })
      fake.procs.push(proc)
      return proc
    }
  `,
  ],
  ['node:fs', 'export const accessSync=()=>{}, constants={X_OK:1}'],
  ['./youtubeKeychain', 'export const macYouTubeStore = () => null'],
  ['./calendarBridge', 'export const startCalendarBridge = async () => {}'],
  ['./youtubeConnection', 'export const createYouTubeConnection = () => ({view:()=>({accountRevision:"rev"})})'],
  ['./replayQueue', 'export const createReplayQueue = () => ({})'],
])
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    loader: 'ts',
    contents:
      readFileSync('preview/youtube.ts', 'utf8') +
      '\nexport { changeAccount }; export {fake} from "node:child_process"; export function check(now:number){vertical?.check(now)}',
  },
  bundle: true,
  platform: 'node',
  write: false,
  format: 'cjs',
  plugins: [
    {
      name: 'isolate',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => {
          if (a.path === 'node:fs' && a.importer !== '<stdin>') return
          if (mocks.has(a.path)) return { path: a.path, namespace: 'mock' }
        })
        b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ contents: mocks.get(a.path) }))
      },
    },
  ],
})
function feed(id) {
  return {
    id,
    snippet: { title: id, channelId: 'owner' },
    contentDetails: { isReusable: true },
    cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.youtube.com/live2', streamName: 'SECRET_' + id } },
    status: { streamStatus: 'ready', healthStatus: { status: 'noData' } },
  }
}
async function setup(bound = true) {
  const api = {}
  new Function('module', 'require', '__dirname', 'setInterval', outputFiles[0].text)(
    api,
    createRequire(import.meta.url),
    resolve('preview'),
    () => ({ unref() {} }),
  )
  const { fake, youtube, changeAccount, check } = api.exports
  const portrait = feed('portrait')
  const feeds = [feed('wide'), portrait]
  const event = {
    id: 'event',
    snippet: {
      title: 'Game',
      description: 'Dev diary',
      channelId: 'owner',
      scheduledStartTime: '2040-01-01T10:00:00Z',
    },
    contentDetails: { enableAutoStart: true, ...(bound && { boundStreamId: 'wide' }) },
    status: { privacyStatus: 'private', lifeCycleStatus: bound ? 'ready' : 'created', selfDeclaredMadeForKids: false },
  }
  const events = [event],
    writes = []
  const client = {
    token: async () => 'test',
    async fetch(url, init) {
      const u = new URL(url)
      const id = u.searchParams.get('id')
      const route = u.pathname.split('/').pop()
      if (init.method !== 'GET') {
        writes.push(route)
        if (route === 'liveStreams') return Response.json(feed(fake.newId ?? 'newWide'))
        if (route === 'bind') {
          event.contentDetails.boundStreamId = u.searchParams.get('streamId')
          return Response.json(event)
        }
        throw Error('unexpected write')
      }
      if (route === 'liveBroadcasts') {
        const active = u.searchParams.get('broadcastStatus') === 'active'
        return Response.json({
          items: events.filter((item) => (id ? item.id === id : active === (item.status.lifeCycleStatus === 'live'))),
        })
      }
      if (route === 'liveStreams') {
        if (id) {
          fake.beforeRead?.(id)
          return Response.json({ items: feeds.filter((item) => item.id === id) })
        }
        assert.equal(u.searchParams.get('mine'), 'true')
        assert.equal(init.headers.Authorization, 'Bearer test')
        return Response.json(
          u.searchParams.has('pageToken')
            ? { items: feeds.slice(1) }
            : { items: feeds.slice(0, 1), nextPageToken: 'next' },
        )
      }
      throw Error('unexpected request')
    },
  }
  changeAccount(client, { id: 'owner', title: 'Channel' })
  const call = (path, data = {}) => youtube(path, Buffer.from(JSON.stringify(data)))
  const { snapshot } = await call('calendar', { action: 'list' })
  const start = {
    accountRevision: 'rev',
    confirm: 'GO LIVE',
    scheduled: { id: event.id, version: snapshot.events[0].version },
    title: event.snippet.title,
    description: event.snippet.description,
    privacy: 'private',
    madeForKids: false,
    useAssignedStream: bound,
    verticalStreamId: 'portrait',
    confirmVertical: 'USE VERTICAL ENCODER',
    height: 1080,
    rate: 'standard',
    mp4: true,
  }
  return { start, call, events, writes, feeds, portrait, fake, check }
}

test('Review lists only owned idle reusable options, paginates and never returns keys', async () => {
  const { call, feeds } = await setup()
  const wrong = feed('other'),
    busy = feed('busy'),
    single = feed('single'),
    unsafe = feed('unsafe')
  wrong.snippet.channelId = 'another'
  busy.status.streamStatus = 'active'
  single.contentDetails.isReusable = false
  unsafe.cdn.ingestionInfo.rtmpsIngestionAddress = 'rtmps://untrusted.invalid/live2'
  feeds.push(wrong, busy, single, unsafe)
  await assert.rejects(call('verticalOptions', { accountRevision: 'old' }))
  assert.deepEqual(await call('verticalOptions', { accountRevision: 'rev' }), {
    options: [{ id: 'portrait', title: 'portrait' }],
  })
})

test('dual starts require explicit consent, a reviewed event and distinct unchanged destinations', async () => {
  const { call, start, events, fake, writes, portrait } = await setup(false)
  for (const override of [
    { scheduled: undefined },
    { confirmVertical: undefined },
    { verticalStreamId: 'rtmps://unsafe.invalid/live2' },
    { verticalStreamId: 'unknown' },
  ]) {
    await assert.rejects(call('start', { ...start, ...override }))
  }
  for (const lifeCycleStatus of ['ready', 'live']) {
    events.push({
      ...events[0],
      id: 'other',
      status: { ...events[0].status, lifeCycleStatus },
      contentDetails: { boundStreamId: 'portrait' },
    })
    await assert.rejects(call('start', start))
    events.pop()
  }
  portrait.snippet.channelId = 'another'
  await assert.rejects(call('start', start))
  portrait.snippet.channelId = 'owner'
  fake.beforeRead = () => {
    portrait.cdn.ingestionInfo.streamName = 'CHANGED'
  }
  await assert.rejects(call('start', start))
  assert.deepEqual(writes, [])
  assert.deepEqual(fake.procs, [])
})

test('separate audio/video pipes share settings, respect sender identity and stop independently', async () => {
  const { call, start, fake, writes } = await setup()
  await assert.rejects(call('start', { ...start, verticalStreamId: 'wide' }))
  const { id, vertical } = await call('start', start)
  assert.equal(vertical, true)
  const [wide, portrait] = fake.procs
  assert.deepEqual(wide.args.slice(0, -1), portrait.args.slice(0, -1))
  assert.match(wide.args.at(-1), /SECRET_wide$/)
  assert.match(portrait.args.at(-1), /SECRET_portrait$/)
  await assert.rejects(call('verticalChunk/stale', 'bad'))
  await assert.rejects(call('verticalStop', { id: 'stale' }))
  await call('verticalChunk/' + id, 'portrait')
  await call('chunk/' + id, 'wide')
  assert.equal(portrait.stdin.read().toString(), '"portrait"')
  assert.equal(wide.stdin.read().toString(), '"wide"')
  await call('verticalStop', { id })
  assert.equal(portrait.stdin.writableEnded, true)
  await assert.rejects(call('verticalChunk/' + id))
  await call('chunk/' + id)
  assert.equal(wide.stdin.writableEnded, false)
  await call('stop', { id })
  assert.equal(wide.stdin.writableEnded, true)
  assert.deepEqual(writes, [])
})

test('portrait spawn failure, abnormal exit or stalled progress cannot end wide streaming or leak secrets', async () => {
  for (const reason of ['spawn', 'exit', 'stall', 'normal']) {
    const { call, start, fake, check } = await setup()
    fake.fail = reason === 'spawn'
    const { id, vertical } = await call('start', start)
    assert.equal(!!vertical, !fake.fail)
    const portrait = fake.procs[1]
    if (reason === 'exit') {
      portrait.stderr.write('error opening output ' + portrait.args.at(-1))
      portrait.emit('close')
    }
    if (reason === 'stall') check(Date.now() + 16000)
    const state = await call('state')
    assert.equal(state.phase, 'Starting')
    assert.equal(!!state.verticalIssue, reason !== 'normal')
    assert.doesNotMatch(JSON.stringify(state), /SECRET|rtmps:/)
    await call('chunk/' + id)
    await call('stop', { id })
    if (portrait) assert.equal(portrait.stdin.writableEnded, true)
    assert.equal((await call('state')).verticalIssue, '')
  }
})

test('an unassigned event binds only one new wide stream and never the portrait stream', async () => {
  const { call, start, events, writes } = await setup(false)
  const { id, vertical } = await call('start', start)
  assert.equal(vertical, true)
  assert.deepEqual(writes, ['liveStreams', 'bind'])
  assert.equal(events[0].contentDetails.boundStreamId, 'newWide')
  await call('stop', { id })
})

test('a late primary binding to the portrait stream prevents both encoders from starting', async () => {
  const { call, start, events, fake, writes } = await setup()
  fake.beforeRead = () => {
    events.push({ ...events[0], id: 'late', contentDetails: { boundStreamId: 'portrait' } })
    fake.beforeRead = undefined
  }
  await assert.rejects(call('start', start))
  assert.deepEqual(fake.procs, [])
  assert.deepEqual(writes, [])
})

test('a cached wide stream chosen for portrait is replaced before the next binding', async () => {
  const { call, start, events, feeds, fake } = await setup(false)
  const { id: first } = await call('start', start)
  await call('stop', { id: first })
  delete events[0].contentDetails.boundStreamId
  feeds.push(feed('newWide'))
  fake.newId = 'replacement'
  const { id: second } = await call('start', { ...start, verticalStreamId: 'newWide' })
  assert.equal(events[0].contentDetails.boundStreamId, 'replacement')
  assert.match(fake.procs[2].args.at(-1), /SECRET_replacement$/)
  assert.match(fake.procs[3].args.at(-1), /SECRET_newWide$/)
  await call('stop', { id: second })
})
