import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'

// Exercise the actual bridge and YouTube response parser without a grant,
// external requests, an encoder process, real devices, or wall-clock waits.
const dir = mkdtempSync(join(tmpdir(), 'evani-poll-'))
const outfile = join(dir, 'bridge.cjs')
const source = readFileSync('preview/youtube.ts', 'utf8')
await build({
  stdin: {
    resolveDir: resolve('preview'),
    loader: 'ts',
    contents:
      source +
      `
    export function useFixture(fetch) {
      client = { token: async () => 'fixture', fetch }
      state.channel = 'Rehearsal'
      channelId = 'UC_test'
      nextSubs = 0
    }
    export async function tick(retry = true) {
      nextStats = 0
      if (retry) nextChat = 0
      await update()
    }
    export function checkHealthAgain() { nextHealth = 0 }
    export function staleHealth() { state.healthCheckedAt = Date.now() - 60000 }
    export function encoderProgress(frames, bytes) {
      processOut.stderr.write('frame=' + frames + '\\ntotal_size=' + bytes + '\\nprogress=continue\\n')
    }
    export function loseApiAccess() { changeAccount() }
    export function restoreApiAccess(fetch) {
      changeAccount({ token: async () => 'fixture', fetch }, { id: 'UC_test', title: 'Rehearsal' })
    }
    export function noProgress() { lastOutput = Date.now() - 6000 }
    export function videoGap() { lastChunk = Date.now() - 16000 }
    export function expireRecovery() { recoveryUntil = Date.now() - 1 }
    export function allowResumeCheck() { nextResume = 0 }
    export function failEncoder() {
      processOut.stderr.write('rtmps://example.invalid/path/DO_NOT_LOG: connection refused\\n')
      processOut.emit('close',1)
    }
  `,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  plugins: [
    {
      name: 'local-fixture',
      setup(b) {
        b.onResolve({ filter: /replayQueue$/ }, () => ({ path: 'queue', namespace: 'replay-test' }))
        b.onLoad({ filter: /.*/, namespace: 'replay-test' }, () => ({
          contents:
            'export const seen=[];export const createReplayQueue=()=>({note:(...args)=>seen.push(args),tick:async()=>{},run:async()=>({items:seen})})',
        }))
        b.onResolve({ filter: /^node:(fs|child_process)$/ }, (args) =>
          args.importer === '<stdin>' ? { path: args.path, namespace: 'mock' } : undefined,
        )
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: `
      import { EventEmitter } from 'node:events'
      import { PassThrough } from 'node:stream'
      export const accessSync=()=>{}, constants={X_OK:1}
      export const spawn=()=>Object.assign(new EventEmitter(),{stdin:new PassThrough(),stderr:new PassThrough(),exitCode:0})
    `,
        }))
      },
    },
  ],
})
const require = createRequire(import.meta.url)
const bridge = require(outfile)
rmSync(dir, { recursive: true, force: true })
const call = (path, data = {}) => bridge.youtube(path, Buffer.from(JSON.stringify(data)))
const state = () => call('state')
const step = async (retry = true) => {
  await bridge.tick(retry)
  await flush()
}
const start = {
  confirm: 'GO LIVE',
  title: 'Midnight Station | AI Game Dev with Astra 6.3',
  description: 'Making the last train playable.\n\nPlay https://example.invalid/game',
  tags: 'Midnight Station, game development, Astra 6.3',
  categoryId: '20',
  height: 720,
  privacy: 'private',
  madeForKids: false,
  openingPoll: true,
}
const currentPoll = {
  id: 'earlier',
  snippet: {
    type: 'pollEvent',
    pollDetails: {
      status: 'active',
      metadata: {
        questionText: 'Existing?',
        options: [{ optionText: 'Yes', tally: '7' }, { optionText: 'No' }],
      },
    },
  },
}
let life, mode, calls, recoveryFixture
const fixture = async (link, init) => {
  const path = new URL(link).pathname.split('/v3/')[1]
  const op = init.method + ' ' + path
  const body = init.body && JSON.parse(init.body)
  calls.push({ op, body })
  const video = {
    id: 'liveVid-123',
    snippet: { title: 'Test', liveChatId: 'chat-id', channelId: 'UC_test' },
    status: { lifeCycleStatus: life, privacyStatus: 'private' },
    contentDetails: {
      ...(mode === 'normal'
        ? { enableDvr: false, latencyPreference: 'normal' }
        : { enableDvr: null, latencyPreference: 'DO_NOT_LOG' }),
      ...(recoveryFixture && { boundStreamId: recoveryFixture.binding }),
    },
  }
  switch (op) {
    case 'POST liveStreams':
      return Response.json({
        id: 's_1',
        cdn: {
          ingestionInfo: { rtmpsIngestionAddress: 'rtmps://test.youtube.com/live2', streamName: 'fixture' },
        },
      })
    case 'POST liveBroadcasts':
    case 'POST liveBroadcasts/bind':
    case 'POST liveBroadcasts/transition':
      return Response.json(video)
    case 'GET liveBroadcasts': {
      const other = { ...video, id: 'OtherEvent1', contentDetails: { boundStreamId: 's_1' } }
      const shared = recoveryFixture?.shared && new URL(link).searchParams.has('broadcastStatus')
      return Response.json({ items: shared ? [video, other] : [video] })
    }
    case 'GET liveStreams':
      if (mode === 'failed health check' || recoveryFixture?.networkError) throw Error('DO_NOT_LOG')
      if (mode === 'missing health') return Response.json({ items: [] })
      return Response.json({
        items: [
          {
            id: 's_1',
            cdn: {
              ingestionInfo: {
                rtmpsIngestionAddress: 'rtmps://test.youtube.com/live2',
                streamName: recoveryFixture?.key ?? 'DO_NOT_LOG',
              },
            },
            status: {
              ...(recoveryFixture && { streamStatus: recoveryFixture.status }),
              healthStatus:
                mode === 'buffering'
                  ? {
                      status: 'bad',
                      configurationIssues: [{ type: 'videoIngestionStarved', description: 'DO_NOT_LOG' }],
                    }
                  : { status: 'good' },
            },
          },
        ],
      })
    case 'GET channels':
      return Response.json({ items: [{ statistics: { subscriberCount: '18' } }] })
    case 'GET videos':
      if (new URL(link).searchParams.get('part') === 'snippet')
        return Response.json({
          items: [
            { id: 'other', snippet: { categoryId: '23' } },
            { id: 'liveVid-123', snippet: { categoryId: '27' } },
          ],
        })
      return Response.json({ items: [{ liveStreamingDetails: { concurrentViewers: '23' } }] })
    case 'PUT videos':
      return Response.json({})
    case 'GET liveChat/messages': {
      if (mode === 'chat off')
        return Response.json({ error: { errors: [{ reason: 'liveChatDisabled' }] } }, { status: 403 })
      if (mode === 'interrupted') return Response.json({ error: {} }, { status: 503 })
      return Response.json({
        items: [],
        activePollItem: mode === 'existing' ? currentPoll : undefined,
        offlineAt: mode === 'ended' ? 'now' : undefined,
      })
    }
    case 'POST liveChat/messages':
      if (mode === 'poll denied')
        return Response.json({ error: { errors: [{ reason: 'insufficientPermissions' }] } }, { status: 403 })
      if (mode === 'lost response') throw Error('unconfirmed write')
      return Response.json({ id: 'new-poll', snippet: body.snippet })
    default:
      throw Error('Unexpected request in fixture')
  }
}
const requests = (op) => calls.filter((v) => v.op === op)
test('a confirmed live session publishes one optional opening poll, handles closed chats and keeps the exact video link', async (t) => {
  for (const scenario of [
    'normal',
    'opt out',
    'kids',
    'existing',
    'ended',
    'chat off',
    'poll denied',
    'buffering',
    'lost response',
    'interrupted',
    'encoder error',
  ]) {
    await t.test(scenario, async () => {
      calls = []
      mode = scenario
      life = 'ready'
      bridge.useFixture(fixture)
      start.accountRevision = (await state()).accountRevision
      const replayList = () => call('replays', { action: 'list', accountRevision: start.accountRevision })
      const before = (await replayList()).items.length
      await assert.rejects(call('replays', { accountRevision: 'old' }), bridge.StaleAccount)
      await assert.rejects(call('upgradeCaptions', { accountRevision: 'old' }), bridge.StaleAccount)
      await assert.rejects(call('start', { ...start, accountRevision: 'stale' }), bridge.StaleAccount)
      await assert.rejects(call('disconnect', { accountRevision: 'stale' }), bridge.StaleAccount)
      await assert.rejects(call('start', { ...start, confirm: '' }))
      await assert.rejects(call('start', { ...start, latency: 'unsupported' }))
      await assert.rejects(call('start', { ...start, tags: ['invalid'] }))
      await assert.rejects(call('start', { ...start, title: 'x'.repeat(101) }))
      await assert.rejects(call('start', { ...start, tags: 'oversized'.repeat(60) }))
      assert.equal(calls.length, 0)
      const { id, handlesOpeningPoll } = await call('start', {
        ...start,
        ...(mode === 'opt out' ? { latency: 'ultraLow' } : {}),
        senderName: mode === 'normal' ? 'Safari' : 'DO_NOT_LOG',
        height: mode === 'normal' ? 1080 : 720,
        categoryId: mode === 'opt out' ? '' : start.categoryId,
        madeForKids: mode === 'kids',
        openingPoll: mode !== 'opt out',
      })
      assert.equal(handlesOpeningPoll, true)
      await assert.rejects(call('disconnect', { accountRevision: start.accountRevision }))
      await assert.rejects(call('reconnect', { accountRevision: start.accountRevision }))
      await step()
      assert.equal((await state()).watchUrl, '')
      assert.equal(requests('POST liveChat/messages').length, 0)
      const { snippet } = requests('PUT videos')[0].body
      assert.deepEqual(snippet.tags, start.tags.split(', '))
      assert.equal(snippet.categoryId, mode === 'opt out' ? '27' : start.categoryId)
      for (const op of ['POST liveBroadcasts', 'PUT videos']) {
        assert.equal(requests(op)[0].body.snippet.title, start.title)
        assert.equal(requests(op)[0].body.snippet.description, start.description)
      }
      assert.equal(requests('POST liveBroadcasts')[0].body.status.privacyStatus, 'private')
      const { contentDetails } = requests('POST liveBroadcasts')[0].body
      assert.equal(contentDetails.enableDvr, true)
      assert.equal(contentDetails.enableAutoStop, false)
      assert.equal(contentDetails.latencyPreference, mode === 'opt out' ? 'ultraLow' : 'low')
      life = 'live'
      await step()
      const live = await state()
      assert.equal(live.senderName, mode === 'normal' ? 'Safari' : '')
      assert.equal(live.sourceHeight, mode === 'normal' ? 1080 : 720)
      assert.ok(!JSON.stringify(live).includes(id))
      for (const other of [{}, { id: '' }, { id: null }, { id: 'another-window' }, { senderName: live.senderName }])
        await assert.rejects(call('stop', other))
      assert.equal((await state()).phase, 'Live')
      assert.equal(requests('POST liveBroadcasts/transition').length, 0)
      assert.equal(live.latency, mode === 'normal' ? 'normal' : null)
      assert.equal(live.dvr, mode === 'normal' ? false : null)
      assert.equal(live.health, 'pending')
      assert.equal(live.healthCheckedAt, null)
      assert.equal(live.encoderLastProgressAt, null)
      assert.equal(live.watchUrl, 'https://www.youtube.com/watch?v=liveVid-123')
      assert.equal(live.subscribers, 18)
      assert.equal(live.viewers, 23)
      assert.equal(live.chat, false)
      assert.equal(requests('POST liveChat/messages').length, 0)
      await step()
      if (mode === 'interrupted') {
        assert.equal(requests('POST liveChat/messages').length, 0)
        assert.equal((await state()).chat, false)
        mode = 'normal'
      }
      await step(mode !== 'chat off')
      await step(mode !== 'chat off')
      const posts = requests('POST liveChat/messages')
      const expected = ['normal', 'poll denied', 'lost response', 'buffering', 'encoder error'].includes(mode)
      assert.equal(posts.length, expected ? 1 : 0)
      if (expected)
        assert.equal(
          posts[0].body.snippet.pollDetails.metadata.questionText,
          'Have you liked and subscribed? Please support the channel.',
        )
      if (mode === 'existing') assert.equal((await state()).poll.options[0].votes, 7)
      if (mode === 'lost response') assert.match((await state()).pollError, /confirm/)
      if (mode === 'buffering') {
        const warning = await state()
        assert.match(warning.deliveryIssue, /buffering/)
        assert.equal(warning.health, 'bad')
        assert.ok(warning.healthCheckedAt > 0)
        assert.doesNotMatch(JSON.stringify(await state()), /DO_NOT_LOG|rtmps:/)
        assert.equal(requests('GET liveStreams').length, 1)
        for (const failure of ['failed health check', 'missing health']) {
          mode = failure
          bridge.checkHealthAgain()
          await step()
          const unavailable = await state()
          assert.equal(unavailable.health, 'unavailable')
          assert.equal(unavailable.healthCheckedAt, warning.healthCheckedAt)
          assert.equal(unavailable.deliveryIssue, warning.deliveryIssue)
          assert.doesNotMatch(JSON.stringify(unavailable), /DO_NOT_LOG|rtmps:/)
        }
        mode = 'normal'
        bridge.checkHealthAgain()
        await step()
        assert.equal((await state()).deliveryIssue, '')
        assert.equal((await state()).health, 'good')
        bridge.staleHealth()
        assert.equal((await state()).health, 'stale')
        bridge.encoderProgress(10, 1024)
        assert.ok((await state()).encoderLastProgressAt > 0)
        bridge.noProgress()
        bridge.encoderProgress(10, 2048)
        assert.equal((await state()).encoderStalled, true)
        assert.match((await state()).deliveryIssue, /encoder output/)
        bridge.encoderProgress(11, 3072)
        assert.equal((await state()).encoderStalled, false)
        assert.equal((await state()).phase, 'Live')
        assert.equal((await state()).chat, true)
      }
      if (mode === 'poll denied') {
        assert.match((await state()).pollError, /denied/)
        assert.equal((await state()).chat, true)
        assert.equal((await state()).chatError, '')
      }
      if (mode === 'kids') assert.equal(requests('GET liveChat/messages').length, 0)
      if (mode === 'ended' || mode === 'chat off') assert.equal(requests('GET liveChat/messages').length, 1)
      if (mode === 'chat off') {
        assert.equal((await state()).chat, false)
        assert.match((await state()).chatError, /30 seconds/)
        mode = 'normal'
        await step()
        assert.equal((await state()).chat, true)
        assert.equal((await state()).phase, 'Live')
        assert.equal(requests('POST liveChat/messages').length, 0)
        assert.equal(requests('POST liveBroadcasts/transition').length, 0)
      }
      if (scenario === 'normal') {
        bridge.loseApiAccess()
        const offline = await state()
        assert.equal(offline.health, 'unavailable')
        assert.equal(offline.phase, 'Live')
        assert.equal(offline.channel, '')
        assert.equal(offline.chat, false)
        assert.equal(offline.viewers, null)
        assert.equal(offline.subscribers, null)
        await call('chunk/' + id)
        await assert.rejects(call('send', { text: 'blocked' }))
        bridge.restoreApiAccess(fixture)
        await step()
        assert.equal((await state()).chat, true)
        assert.equal((await state()).viewers, 23)
        assert.equal(requests('POST liveChat/messages').length, 1)
      }
      if (mode === 'encoder error') {
        bridge.failEncoder()
        await flush()
        assert.equal((await state()).phase, 'Reconnecting')
        assert.match((await state()).deliveryIssue, /connection/)
        assert.doesNotMatch(JSON.stringify(await state()), /DO_NOT_LOG|rtmps:/)
        assert.equal(requests('POST liveBroadcasts/transition').length, 0)
      }
      await call('stop', { id })
      assert.equal((await state()).watchUrl, '')
      assert.equal((await state()).phase, '')
      const after = (await replayList()).items
      assert.equal(after.length, before + 1)
      assert.deepEqual(after.at(-1), ['liveVid-123', 'Test', ''])
      assert.equal((await state()).senderName, '')
      assert.equal((await state()).sourceHeight, null)
      assert.equal((await state()).encoderLastProgressAt, null)
      assert.equal((await state()).healthCheckedAt, null)
      assert.equal((await state()).latency, null)
      assert.equal((await state()).dvr, null)
      assert.equal(requests('POST liveBroadcasts/transition').length, 1)
      await call('disconnect', { accountRevision: start.accountRevision })
      assert.notEqual((await state()).accountRevision, start.accountRevision)
    })
  }
})

test('an interrupted encoder can resume only the same open event and current stream key', async (t) => {
  for (const scenario of [
    'retry and resume',
    'event ended',
    'key changed',
    'binding changed',
    'key shared',
    'window expired',
    'deliberate end while reconnecting',
  ]) {
    await t.test(scenario, async () => {
      calls = []
      mode = 'normal'
      life = 'ready'
      recoveryFixture = { binding: 's_1', key: 'fixture', status: 'inactive' }
      bridge.useFixture(fixture)
      const revision = (await state()).accountRevision
      const { id, generation } = await call('start', { ...start, accountRevision: revision })
      assert.equal(generation, 0)
      const createdStreams = requests('POST liveStreams').length
      const chunk = (suffix = '') => bridge.youtube('chunk/' + id + suffix, Buffer.from('fragment'))
      await chunk()
      life = 'live'
      bridge.encoderProgress(10, 1024)
      await step()
      assert.equal((await state()).phase, 'Live')
      await step()
      assert.equal(requests('POST liveChat/messages').length, 1)
      bridge.videoGap()
      await step()
      const interrupted = await state()
      assert.equal(interrupted.phase, 'Reconnecting')
      assert.equal(interrupted.watchUrl, 'https://www.youtube.com/watch?v=liveVid-123')
      assert.equal(requests('POST liveBroadcasts/transition').length, 0)
      assert.equal(bridge.isBroadcasting(), true)
      await assert.rejects(chunk())
      assert.equal((await call('resume', { id: 'foreign', generation: 0 })).status, 'ended')
      await assert.rejects(call('resume', { id, generation: 2 }))
      if (scenario === 'retry and resume') {
        recoveryFixture.networkError = true
        assert.deepEqual(await call('resume', { id, generation: 0 }), { status: 'wait' })
        recoveryFixture.networkError = false
        recoveryFixture.status = 'active'
        bridge.allowResumeCheck()
        assert.deepEqual(await call('resume', { id, generation: 0 }), { status: 'wait' })
        recoveryFixture.status = 'inactive'
        bridge.allowResumeCheck()
        const resumed = await call('resume', { id, generation: 0 })
        assert.deepEqual(resumed, { status: 'ready', generation: 1, vertical: false })
        // A lost response must not restart an already prepared encoder.
        assert.deepEqual(await call('resume', { id, generation: 0 }), resumed)
        await assert.rejects(chunk())
        await chunk('/1')
        await step()
        assert.equal((await state()).phase, 'Reconnecting')
        bridge.encoderProgress(10, 2048)
        await step()
        assert.equal((await state()).phase, 'Live')
        assert.equal((await state()).watchUrl, interrupted.watchUrl)
        assert.equal(requests('POST liveBroadcasts/transition').length, 0)
        assert.equal(requests('POST liveChat/messages').length, 1)
        await call('stop', { id })
        assert.equal(requests('POST liveBroadcasts/transition').length, 1)
      } else if (scenario === 'deliberate end while reconnecting') {
        await call('stop', { id })
        assert.equal((await call('resume', { id, generation: 0 })).status, 'ended')
        assert.equal(requests('POST liveBroadcasts/transition').length, 1)
      } else {
        if (scenario === 'event ended') life = 'complete'
        if (scenario === 'key changed') recoveryFixture.key = 'DO_NOT_LOG'
        if (scenario === 'binding changed') recoveryFixture.binding = 'different'
        if (scenario === 'key shared') recoveryFixture.shared = true
        if (scenario === 'window expired') bridge.expireRecovery()
        const result = await call('resume', { id, generation: 0 })
        assert.equal(result.status, 'ended')
        assert.match(result.message, /ended|assignment|timed out/)
        assert.doesNotMatch(JSON.stringify(result), /DO_NOT_LOG|rtmps:/)
        assert.equal(requests('POST liveBroadcasts/transition').length, 0)
        assert.equal(bridge.isBroadcasting(), false)
      }
      assert.equal(requests('POST liveBroadcasts').length, 1)
      assert.equal(requests('POST liveBroadcasts/bind').length, 1)
      assert.equal(requests('POST liveStreams').length, createdStreams)
      assert.equal(requests('DELETE liveBroadcasts').length, 0)
      recoveryFixture = undefined
    })
  }
})
