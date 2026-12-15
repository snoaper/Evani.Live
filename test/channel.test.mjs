import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { buildSync } from 'esbuild'

fs.mkdirSync('.tmp', { recursive: true })
const dir = fs.mkdtempSync(path.resolve('.tmp/channel-'))
const outfile = path.join(dir, 'channel.cjs')
buildSync({ entryPoints: ['src/studioChannel.ts'], outfile, bundle: true, platform: 'node', format: 'cjs' })
const { studioChannel } = createRequire(import.meta.url)(outfile)

test(
  'persistent control pipe matches out-of-order replies and never replays dropped actions',
  { timeout: 10000 },
  async (t) => {
    const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\evani-test-' + randomUUID() : path.join(dir, 'test.sock')
    let connections = 0
    const received = []
    const server = net.createServer((socket) => {
      connections++
      socket.setEncoding('utf8')
      let buffer = ''
      socket.on('data', (data) => {
        buffer += data
        while (buffer.includes('\n')) {
          const at = buffer.indexOf('\n')
          const r = JSON.parse(buffer.slice(0, at))
          buffer = buffer.slice(at + 1)
          assert.equal(r.token, 'fixture')
          received.push(r.name)
          const reply = (result) => JSON.stringify({ id: r.requestId, result }) + '\n'
          if (r.name === 'wait') continue
          if (r.name === 'mute') {
            const bytes = Buffer.from(reply('🔇') + JSON.stringify({ id: 1, result: 'done' }) + '\n')
            const split = bytes.indexOf(Buffer.from('🔇')) + 2
            socket.write(bytes.subarray(0, split))
            setImmediate(() => socket.write(bytes.subarray(split)))
          }
          if (r.name === 'lost') socket.destroy()
          if (r.name === 'check') socket.write(reply('ok'))
        }
      })
    })
    server.listen(pipe)
    await once(server, 'listening')
    const channel = studioChannel(pipe, 'fixture')
    t.after(() => {
      channel.close()
      server.close()
    })
    const send = (name) => channel.send({ name, args: {} })
    assert.deepEqual(await Promise.all([send('wait'), send('mute')]), ['done', '🔇'])
    assert.equal(connections, 1)
    await assert.rejects(send('lost'), /connection closed/)
    assert.equal(await send('check'), 'ok')
    assert.equal(connections, 2)
    assert.deepEqual(received, ['wait', 'mute', 'lost', 'check'])
    await assert.rejects(channel.send({ name: 'large', args: { text: 'A'.repeat(300000) } }), /too large/)
    channel.close()
    await assert.rejects(send('check'), /reconnect/)
  },
)
