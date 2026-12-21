import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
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
  ['./replayQueue', 'export const createReplayQueue = () => ({note(){},tick:async()=>{}})'],
])
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    loader: 'ts',
    contents:
      readFileSync('preview/youtube.ts', 'utf8') +
      '\nexport { changeAccount, update }; export {fake} from "node:child_process"; export function check(now:number){vertical?.check(now)}',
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
  let now = Date.now()
  new Function('module', 'require', '__dirname', 'setInterval', 'Date', outputFiles[0].text)(
    api,
    createRequire(import.meta.url),
    resolve('preview'),
    () => ({ unref() {} }),
    class extends Date {
      static now() {
        return now
      }
    },
  )
  const advance = (ms) => {
    now += ms
  }
  const tick = async () => {
    await api.exports.update()
    await flush()
  }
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
        if (route === 'liveStreams') return Response.json(fake.newStream ?? feed(fake.newId ?? 'newWide'))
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
          return Response.json({ items: feeds.filter((item) => id.split(',').includes(item.id)).reverse() })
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
  return { start, call, events, writes, feeds, portrait, fake, check, tick, advance, client }
}

// Simulate a Studio event returned by ID while YouTube's upcoming index
// lags. All requests, including both encoder launches, stay in the fixture.
async function directEvent() {
  const f = await setup()
  const event = f.events[0]
  event.id = 'Studio-ID_1'
  event.snippet.scheduledStartTime = '1970-01-01T00:00:00Z'
  const fetch = f.client.fetch
  const queries = []
  const listed = { upcoming: [], active: [] }
  f.client.fetch = async (url, init) => {
    const u = new URL(url)
    if (u.pathname.endsWith('/channels')) return Response.json({ items: [{ id: 'owner' }] })
    if (u.pathname.endsWith('/liveBroadcasts')) {
      const status = u.searchParams.get('broadcastStatus')
      queries.push(status ?? u.searchParams.get('id'))
      if (status) return Response.json({ items: listed[status] })
    }
    return fetch(url, init)
  }
  const accountRevision = 'rev'
  const { snapshot } = await f.call('calendar', { action: 'findEvents', accountRevision })
  assert.deepEqual(snapshot.instant, [])
  const result = await f.call('calendar', { action: 'findEvent', accountRevision, id: event.id })
  assert.equal(result.event.instant, true)
  f.start.scheduled = { id: event.id, version: result.event.version }
  queries.length = 0
  return { ...f, event, listed, queries }
}

test('a direct Studio event missing from the list requires two matching ID reads around the key checks', async () => {
  const { call, start, event, queries, fake, writes } = await directEvent()
  const { id, vertical } = await call('start', start)
  assert.equal(vertical, true)
  assert.equal(fake.procs.length, 2)
  assert.equal(queries[0], event.id)
  assert.equal(queries.at(-1), event.id)
  assert.ok(queries.includes('active') && queries.includes('upcoming'))
  await call('stop', { id })
  assert.deepEqual(writes, [])
})

test('a calendar selection missing from the list still fails without an exact direct lookup', async () => {
  const { call, start, client, fake, writes } = await setup()
  const fetch = client.fetch
  client.fetch = (url, init) =>
    new URL(url).searchParams.has('broadcastStatus') ? Response.json({ items: [] }) : fetch(url, init)
  await assert.rejects(call('start', start))
  assert.deepEqual(fake.procs, [])
  assert.deepEqual(writes, [])
})

test('the portrait picker excludes a missing Studio event’s primary key and rejects stale versions', async () => {
  const { call, start, event } = await directEvent()
  const options = { accountRevision: 'rev', scheduled: start.scheduled }
  assert.deepEqual(await call('verticalOptions', options), { options: [{ id: 'portrait', title: 'portrait' }] })
  event.contentDetails.boundStreamId = 'newWide'
  await assert.rejects(call('verticalOptions', options))
})

test('a portrait key sharing a hidden wide key’s title cannot be picked or used', async () => {
  const { call, start, feeds, fake, writes } = await directEvent()
  feeds[0].snippet.title = feeds[1].snippet.title
  feeds.push(feed('unique'))
  const options = { accountRevision: 'rev', scheduled: start.scheduled }
  assert.deepEqual(await call('verticalOptions', options), { options: [{ id: 'unique', title: 'unique' }] })
  await assert.rejects(call('start', start))
  assert.deepEqual(fake.procs, [])
  assert.deepEqual(writes, [])
})

test('missing event listing cannot hide a late conflict on either encoder or an inconsistent target', async () => {
  for (const [status, key, sameEvent] of [
    ['active', 'wide', false],
    ['upcoming', 'wide', false],
    ['active', 'portrait', false],
    ['upcoming', 'portrait', false],
    ['active', 'unrelated', true],
    ['upcoming', 'replaced', true],
  ]) {
    const { call, start, fake, writes, listed, event } = await directEvent()
    fake.beforeRead = () => {
      fake.beforeRead = undefined
      listed[status].push({
        ...event,
        id: sameEvent ? event.id : 'other',
        contentDetails: { boundStreamId: key },
        status: { ...event.status, lifeCycleStatus: status === 'active' ? 'live' : 'ready' },
      })
    }
    await assert.rejects(call('start', start))
    assert.deepEqual(fake.procs, [])
    assert.deepEqual(writes, [])
  }
})

test('a direct event changed during key checks cannot start even when both lists are empty', async () => {
  for (const change of [
    (event) => {
      event.contentDetails.boundStreamId = 'new'
    },
    (event) => {
      event.status.lifeCycleStatus = 'live'
    },
    (event) => {
      event.status.privacyStatus = 'public'
    },
    (event) => {
      event.snippet.channelId = 'other'
    },
  ]) {
    const { call, start, fake, writes, event } = await directEvent()
    fake.beforeRead = () => change(event)
    await assert.rejects(call('start', start))
    assert.deepEqual(fake.procs, [])
    assert.deepEqual(writes, [])
  }
})

test('direct lookup cannot bypass incomplete lists or a visibility conflict in Studio', async () => {
  for (const reason of ['active', 'upcoming', 'visibility']) {
    const { call, start, event, fake, writes, listed, client } = await directEvent()
    const fetch = client.fetch
    if (reason === 'visibility') {
      listed.upcoming.push({ ...event, status: { ...event.status, privacyStatus: 'public' } })
    } else {
      client.fetch = (url, init) =>
        new URL(url).searchParams.get('broadcastStatus') === reason
          ? Response.json({ items: [], pageInfo: { totalResults: 1 } })
          : fetch(url, init)
    }
    await assert.rejects(call('start', start))
    assert.deepEqual(fake.procs, [])
    assert.deepEqual(writes, [])
  }
})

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

// Fit, Crop and single-format events all send one feed to the bridge.
function oneFeed(start) {
  return { ...start, verticalStreamId: undefined, confirmVertical: undefined }
}

test('freshly issued keys may still be created for one or two feeds, but a busy or unhealthy key is blocked', async () => {
  for (const dual of [false, true]) {
    for (const situation of ['created', 'active', 'error']) {
      const { call, start, fake, writes } = await setup(false)
      fake.newStream = feed('fresh')
      fake.newStream.status.streamStatus = situation === 'active' ? 'active' : 'created'
      if (situation === 'error') fake.newStream.status.healthStatus.configurationIssues = [{ severity: 'error' }]
      const request = call('start', dual ? start : oneFeed(start))
      if (situation === 'created') {
        const { id } = await request
        assert.deepEqual(writes, ['liveStreams', 'bind'])
        assert.equal(fake.procs.length, dual ? 2 : 1)
        await call('stop', { id })
      } else {
        await assert.rejects(request)
        assert.deepEqual(writes, ['liveStreams'])
        assert.deepEqual(fake.procs, [])
      }
    }
  }
})

test('unbound single-feed events recheck the cached destination and every owner before binding', async () => {
  for (const problem of ['changed', 'busy', 'created', 'upcoming', 'active', 'late', 'none']) {
    const { call, start, feeds, events, fake, writes } = await setup(false)
    const request = oneFeed(start)
    const { id } = await call('start', request)
    await call('stop', { id })
    delete events[0].contentDetails.boundStreamId
    const previous = feed('newWide')
    feeds.push(previous)
    if (problem === 'changed') previous.cdn.ingestionInfo.streamName = 'CHANGED_SECRET'
    if (problem === 'busy') previous.status.streamStatus = 'active'
    if (problem === 'created') previous.status.streamStatus = 'created'
    if (problem === 'active' || problem === 'upcoming') {
      events.push({
        ...events[0],
        id: 'other',
        status: { ...events[0].status, lifeCycleStatus: problem === 'active' ? 'live' : 'ready' },
        contentDetails: { boundStreamId: previous.id },
      })
    }
    let reads = 0
    fake.beforeRead = () => {
      if (++reads === 2 && problem === 'late') previous.status.streamStatus = 'active'
    }
    writes.length = 0
    if (problem === 'none') {
      const next = await call('start', request)
      assert.deepEqual(writes, ['bind'])
      assert.equal(reads, 2)
      await call('stop', { id: next.id })
    } else {
      await assert.rejects(call('start', request))
      assert.deepEqual(writes, [])
      assert.equal(fake.procs.length, 1)
      assert.doesNotMatch(JSON.stringify(await call('state')), /SECRET|rtmps:/)
    }
  }
})

test('unbound single-feed events reject changes during pagination and inconsistent bind replies', async () => {
  for (const problem of ['event', 'owner', 'alreadyLive']) {
    const { call, start, events, client, fake, writes } = await setup(false)
    const fetch = client.fetch
    client.fetch = async (url, init) => {
      const u = new URL(url)
      const reply = await fetch(url, init)
      if (problem === 'event' && u.searchParams.get('broadcastStatus') === 'active')
        events[0].snippet.title = 'Changed during checks'
      if (u.pathname.endsWith('/bind') && u.searchParams.has('streamId')) {
        const event = await reply.json()
        if (problem === 'owner') event.snippet.channelId = 'wrong'
        if (problem === 'alreadyLive') event.status.lifeCycleStatus = 'live'
        return Response.json(event)
      }
      return reply
    }
    await assert.rejects(call('start', oneFeed(start)))
    assert.deepEqual(fake.procs, [])
    if (problem === 'event') assert.deepEqual(writes, ['liveStreams'])
  }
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

test('a cached wide key that became active or changed between dual shows is never bound again', async () => {
  for (const problem of ['busy', 'changed']) {
    const { call, start, events, feeds, writes, fake } = await setup(false)
    const { id } = await call('start', start)
    await call('stop', { id })
    delete events[0].contentDetails.boundStreamId
    const previous = feed('newWide')
    if (problem === 'busy') previous.status.streamStatus = 'active'
    else previous.cdn.ingestionInfo.streamName = 'CHANGED_SECRET'
    feeds.push(previous)
    const initialWrites = writes.length
    await assert.rejects(call('start', start))
    assert.equal(writes.length, initialWrites)
    assert.equal(fake.procs.length, 2)
    assert.doesNotMatch(JSON.stringify(await call('state')), /SECRET|rtmps:/)
  }
})

test('idle keys with noData informational warnings remain usable, while blocking errors stay excluded', async () => {
  const { call, portrait, start, feeds } = await setup()
  const options = async () => (await call('verticalOptions', { accountRevision: 'rev' })).options
  for (const severity of ['error', 'unexpected']) {
    portrait.status.healthStatus.configurationIssues = [{ type: 'videoIngestionStarved', severity }]
    assert.deepEqual(await options(), [])
    await assert.rejects(call('start', start))
  }
  for (const [i, severity] of ['warning', 'info'].entries()) {
    feeds[i].status.healthStatus.configurationIssues = [{ type: 'videoBitrateLow', severity }]
  }
  assert.deepEqual(await options(), [{ id: 'portrait', title: 'portrait' }])
  const result = await call('start', start)
  assert.equal(result.vertical, true)
  await call('stop', { id: result.id })
})

function progress(proc, count = 1) {
  proc.stderr.write(`frame=${count}\ntotal_size=${count * 1024}\nprogress=continue\n`)
}

test('preflight rejects a late blocking issue even if YouTube repeats an old warning of the same type', async () => {
  for (const severity of ['error', 'unknown']) {
    const { call, portrait, start, fake, writes } = await setup()
    const warning = { type: 'videoBitrateLow', severity: 'warning' }
    portrait.status.healthStatus.configurationIssues = [warning]
    fake.beforeRead = () => {
      portrait.status.healthStatus.configurationIssues.push({ ...warning, severity })
    }
    await assert.rejects(call('start', start))
    assert.deepEqual(fake.procs, [])
    assert.deepEqual(writes, [])
  }
})

test('portrait status requires fresh video and healthy receipt at the correct ingest, even in reordered results', async () => {
  const { call, start, events, feeds, portrait, fake, tick, advance } = await setup()
  const { id } = await call('start', start)
  const [wide, secondary] = fake.procs
  const verify = async (expected) => {
    const state = await call('state')
    assert.equal(state.verticalStatus, expected)
    assert.doesNotMatch(JSON.stringify(state), /SECRET|rtmps:/)
    return state
  }
  await verify('starting')
  progress(wide)
  events[0].status.lifeCycleStatus = 'live'
  feeds[0].status = { streamStatus: 'active', healthStatus: { status: 'good' } }
  await tick()
  assert.equal((await verify('starting')).phase, 'Live')
  const reads = []
  fake.beforeRead = (id) => reads.push(id)
  progress(secondary)
  await tick()
  assert.equal((await verify('encoding')).health, 'good')
  portrait.status = { streamStatus: 'active', healthStatus: { status: 'ok' } }
  advance(5000)
  await tick()
  assert.equal((await verify('receiving')).health, 'good')
  assert.deepEqual(reads, ['wide,portrait', 'wide,portrait'])
  advance(1000)
  progress(wide, 2)
  await verify('stalled')
  progress(secondary, 2)
  await verify('receiving')
  advance(46000)
  progress(secondary, 3)
  await verify('unavailable')
  events[0].status.lifeCycleStatus = 'complete'
  await call('stop', { id })
  await verify(undefined)
})

test('portrait receipt can be checked while waiting for the primary input without declaring the event live', async () => {
  const { call, start, portrait, fake, tick } = await setup()
  const { id } = await call('start', start)
  portrait.status = { streamStatus: 'active', healthStatus: { status: 'good' } }
  progress(fake.procs[1])
  await tick()
  const state = await call('state')
  assert.equal(state.verticalStatus, 'receiving')
  assert.equal(state.phase, 'Starting')
  assert.equal(state.health, 'noData')
  assert.equal(state.watchUrl, '')
  await call('stop', { id })
})

test('bad, missing and changed portrait destinations cannot report receipt or mask wide health', async () => {
  for (const [problem, status] of [
    ['noData', 'stalled'],
    ['bad', 'stalled'],
    ['missing', 'unavailable'],
    ['changed', 'unavailable'],
  ]) {
    const { call, start, events, feeds, portrait, fake, tick, advance } = await setup()
    const { id } = await call('start', start)
    events[0].status.lifeCycleStatus = 'live'
    feeds[0].status = { streamStatus: 'active', healthStatus: { status: 'good' } }
    portrait.status = { streamStatus: 'active', healthStatus: { status: 'good' } }
    if (problem === 'missing') feeds.pop()
    else if (problem === 'changed') portrait.cdn.ingestionInfo.streamName = 'CHANGED_SECRET'
    else portrait.status.healthStatus.status = problem
    advance(16000)
    await call('chunk/' + id)
    for (const proc of fake.procs) progress(proc)
    await tick()
    await tick()
    const state = await call('state')
    assert.equal(state.verticalStatus, status, problem)
    assert.equal(state.health, 'good')
    assert.equal(state.phase, 'Live')
    assert.doesNotMatch(JSON.stringify(state), /SECRET|rtmps:/)
    events[0].status.lifeCycleStatus = 'complete'
    await call('stop', { id })
  }
})

test('reconnect waits for the old portrait connection to release and then restarts both on the same event', async () => {
  const { call, start, fake, portrait, writes, advance } = await setup()
  const { id } = await call('start', start)
  portrait.status.streamStatus = 'active'
  const resume = () => call('resume', { id, generation: 0 })
  const retry = resume()
  fake.procs[1].emit('close')
  assert.deepEqual(await retry, { status: 'wait' })
  assert.equal(fake.procs.length, 2)
  portrait.status.streamStatus = 'inactive'
  advance(2100)
  const ready = { status: 'ready', generation: 1, vertical: true }
  assert.deepEqual(await resume(), ready)
  assert.deepEqual(await resume(), ready)
  assert.equal(fake.procs.length, 4)
  assert.equal(fake.procs[1].args.at(-1), fake.procs[3].args.at(-1))
  assert.equal((await call('state')).verticalStatus, 'starting')
  await assert.rejects(call('verticalChunk/' + id))
  await assert.rejects(call('verticalStop', { id, generation: 0 }))
  await call('verticalChunk/' + id + '/1')
  await call('stop', { id })
  assert.deepEqual(writes, [])
})

test('a replaced, reassigned or persistently busy portrait key permits only safe wide recovery', async () => {
  for (const reason of ['replaced', 'shared', 'busy']) {
    const { call, start, fake, events, portrait, advance } = await setup()
    const { id } = await call('start', start)
    if (reason === 'replaced') portrait.cdn.ingestionInfo.streamName = 'CHANGED_SECRET'
    if (reason === 'shared') events.push({ ...events[0], id: 'other', contentDetails: { boundStreamId: 'portrait' } })
    if (reason === 'busy') portrait.status.streamStatus = 'active'
    const resume = () => call('resume', { id, generation: 0 })
    const retry = resume()
    fake.procs[1].emit('close')
    if (reason === 'busy') {
      assert.deepEqual(await retry, { status: 'wait' })
      advance(11000)
    }
    const result = await (reason === 'busy' ? resume() : retry)
    assert.deepEqual(result, { status: 'ready', generation: 1, vertical: false })
    assert.equal(fake.procs.length, 3)
    assert.match(fake.procs[2].args.at(-1), /SECRET_wide$/)
    const state = await call('state')
    assert.equal(state.verticalStatus, 'unavailable')
    assert.match(state.verticalIssue, /unavailable/)
    await call('stop', { id })
  }
})
