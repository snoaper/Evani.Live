import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'evani-link-relay-'))
const outfile = join(dir, 'relay.cjs')
await build({ entryPoints: ['preview/linkRelay.ts'], bundle: true, platform: 'node', outfile })
const { relayScreen } = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

function packet(data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, data])
}
const status = (type, fields = {}) =>
  packet(Buffer.concat([Buffer.of(1), Buffer.from(JSON.stringify({ type, ...fields }))]))
function frame(seq, key = false, size = 8) {
  const body = Buffer.alloc(30 + size)
  body[0] = 2
  body[1] = Number(key)
  body.writeBigUInt64BE(BigInt(seq), 6)
  body.writeBigUInt64BE(BigInt(seq * 33333), 14)
  body[30] = seq
  return packet(body)
}

// Only an in-memory stream and a fake HTTP writer. A false write still
// accepts the buffer. Drain may arrive after several subsequent records.
function fixture(t, format = 'annexb') {
  const id = 'a'.repeat(64)
  let now = 0,
    send,
    closeCount = 0,
    header
  const frames = [],
    messages = [],
    keys = []
  const blocked = new Set()
  t.mock.method(performance, 'now', () => now)
  const api = {
    stream(route, push) {
      send = push
      return { close: () => closeCount++ }
    },
    async post(route) {
      keys.push(route)
    },
  }
  const res = Object.assign(new EventEmitter(), {
    setTimeout() {},
    writeHead() {},
    flushHeaders() {},
    cork() {},
    uncork() {},
    end() {
      this.writableEnded = true
    },
    write(bytes) {
      if (!header) {
        header = bytes
        return !blocked.delete('header')
      }
      const current = header
      header = undefined
      const record = { size: current.readUInt32BE(0), actual: bytes.length + current.length - 4 }
      if (current[4] === 1) messages.push(JSON.parse(bytes.toString()))
      else
        frames.push({
          ...record,
          seq: bytes[0],
          key: current[5],
          pts: current.length === 14 ? current.readDoubleBE(6) : null,
        })
      return !blocked.delete(bytes[0])
    },
  })
  relayScreen(api, id, res, format)
  t.after(() => res.emit('close'))
  const start = () =>
    send(
      status('started', {
        source: { id },
        codec: format === 'annexb' ? 'h264' : 'jpeg',
        codec_string: 'avc1.42001f',
      }),
    )
  start()
  return {
    start,
    res,
    frames,
    messages,
    keys,
    closed: () => closeCount,
    block: (...seq) => seq.forEach((n) => blocked.add(n)),
    push: (...packets) => send(Buffer.concat(packets)),
    advance: (ms) => {
      now += ms
    },
    drain: () => res.emit('drain'),
    ids: () => frames.map((f) => f.seq),
  }
}

test('a 64 KiB keyframe and a following delta in one read survive pressure without freezing a GOP', (t) => {
  const r = fixture(t)
  r.block(1)
  const big = frame(1, true, 65536)
  r.push(big.subarray(0, 64))
  r.push(big.subarray(64), frame(2))
  assert.deepEqual(r.ids(), [1])
  r.drain()
  for (let i = 3; i <= 30; i++) r.push(frame(i, i === 30))
  assert.deepEqual(
    r.ids(),
    Array.from({ length: 30 }, (_, i) => i + 1),
  )
  for (const f of r.frames) {
    assert.equal(f.key, Number(f.seq === 1 || f.seq === 30))
    assert.equal(f.pts, f.seq * 33333)
    assert.equal(f.size, f.actual)
  }
  assert.deepEqual(r.keys, [])
})

test('repeated pressure pauses the ordered queue at the first backpressured write', (t) => {
  const r = fixture(t)
  r.block('header', 2)
  r.push(frame(1, true), frame(2), frame(3), frame(4))
  assert.deepEqual(r.ids(), [1])
  r.drain()
  assert.deepEqual(r.ids(), [1, 2])
  r.push(frame(5))
  r.drain()
  assert.deepEqual(r.ids(), [1, 2, 3, 4, 5])
  assert.deepEqual(r.keys, [])
})

for (const limit of ['time', 'count', 'bytes']) {
  test('H.264 ' + limit + ' limit discards dependent deltas until a fresh keyframe', (t) => {
    const r = fixture(t)
    r.block(1)
    r.push(frame(1, true))
    if (limit === 'time') {
      r.push(frame(2))
      r.advance(101)
    } else if (limit === 'count') r.push(frame(2), frame(3), frame(4), frame(5))
    else r.push(frame(2, false, 2 * 1024 * 1024), frame(3))
    assert.equal(r.keys.length, 0)
    r.drain()
    r.push(frame(6), frame(7))
    assert.deepEqual(r.ids(), [1])
    assert.deepEqual(r.keys, ['/v1/screen/sources/' + 'a'.repeat(64) + '/key'])
    r.advance(901)
    r.push(frame(8), frame(9, true), frame(10))
    assert.equal(r.keys.length, 2)
    assert.deepEqual(r.ids(), [1, 9, 10])
  })
}

test('a queued keyframe rescues the valid suffix after overflow', (t) => {
  const r = fixture(t)
  r.block(1)
  r.push(frame(1, true), frame(2), frame(3, true), frame(4), frame(5))
  r.drain()
  assert.deepEqual(r.ids(), [1, 3, 4, 5])
  assert.deepEqual(r.keys, [])
})

test('stalled, restarted and stopped watches invalidate all old queued pictures and preserve status', (t) => {
  const r = fixture(t)
  r.block(1)
  r.push(frame(1, true), frame(2), status('stalled', { reason: 'slow' }), status('resumed'), frame(3), frame(4, true))
  assert.deepEqual(r.ids(), [1])
  r.drain()
  r.block(5)
  r.push(frame(5), frame(6))
  r.start()
  r.push(frame(7), frame(8, true))
  r.drain()
  r.push(status('stats', { latency_ms: { p50: 20 }, dropped_percent: 0.1 }))
  r.block(9)
  r.push(frame(9), frame(10), status('ended', { reason: 'sharing_stopped' }))
  r.drain()
  assert.deepEqual(r.ids(), [1, 4, 5, 8, 9])
  assert.deepEqual(
    r.messages.map((m) => m.type),
    ['started', 'stalled', 'started', 'stats', 'stopped'],
  )
  assert.deepEqual(r.messages.at(-2), { type: 'stats', ms: 20, dropped: 0.1 })
  assert.equal(r.closed(), 1)
  assert.equal(r.res.writableEnded, true)
})

test('disconnecting a blocked client cancels pending frames and the drain listener', (t) => {
  const r = fixture(t)
  r.block(1)
  r.push(frame(1, true), frame(2))
  r.res.emit('close')
  assert.equal(r.res.listenerCount('drain'), 0)
  r.drain()
  assert.deepEqual(r.ids(), [1])
  assert.equal(r.closed(), 1)
})

for (const format of ['jpeg', 'legacy']) {
  test(format + ' retains independent picture drops without requesting keys', (t) => {
    const r = fixture(t, format)
    r.block(1)
    r.push(frame(1), frame(2))
    r.drain()
    r.push(frame(3))
    assert.deepEqual(r.ids(), [1, 3])
    assert.equal(r.frames[0].size, format === 'legacy' ? 8 : 18)
    assert.equal(r.messages.length, format === 'legacy' ? 0 : 1)
    assert.deepEqual(r.keys, [])
  })
}
