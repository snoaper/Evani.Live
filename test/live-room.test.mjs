import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { build } from 'esbuild'
import { WebSocket } from 'ws'

test(
  'four-person room with durable friend requests, direct signaling and owner-only controls',
  { timeout: 20000 },
  async (t) => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'evani-room-test-'))
    const bundle = path.join(temp, 'rooms.cjs')
    const file = path.join(temp, 'friends.json')
    await build({
      entryPoints: ['src/main/liveRoomServer.ts'],
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['bufferutil', 'utf-8-validate'],
    })
    const { startRoomServer } = await import('file:///' + bundle.replaceAll('\\', '/'))
    const accessCode = randomBytes(32).toString('hex')
    const options = { host: '127.0.0.1', port: 0, file, accessCode }
    let service = startRoomServer(options)
    t.after(() => service.close())
    await once(service.server, 'listening')
    const url = () => 'ws://127.0.0.1:' + service.server.address().port
    for (const settings of [
      {},
      { headers: { Authorization: 'Bearer invalid' } },
      { headers: { Authorization: 'Bearer ' + accessCode }, origin: 'https://example.test' },
    ]) {
      const denied = new WebSocket(url(), settings)
      const [error] = await once(denied, 'error')
      assert.match(error.message, /Unexpected server response: 401/)
    }
    const open = async (name, key = randomBytes(32).toString('hex')) => {
      const socket = new WebSocket(url(), { headers: { Authorization: 'Bearer ' + accessCode } })
      const messages = []
      const listeners = new Set()
      socket.on('message', (data) => {
        const event = JSON.parse(data.toString())
        messages.push(event)
        for (const listener of listeners) listener(event)
      })
      await once(socket, 'open')
      const send = (data) => socket.send(JSON.stringify(data))
      const get = (check) => {
        const past = messages.findLast(check)
        if (past) return Promise.resolve(past)
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            listeners.delete(listener)
            reject(Error('Expected ' + name + ' event'))
          }, 2200)
          const listener = (ev) => {
            if (!check(ev)) return
            clearTimeout(timer)
            listeners.delete(listener)
            resolve(ev)
          }
          listeners.add(listener)
        })
      }
      send({ type: 'hello', name, key })
      const event = await get((ev) => ev.type === 'state')
      const state = (predicate) => get((ev) => ev.type === 'state' && predicate(ev.state)).then((ev) => ev.state)
      return { id: event.state.profile.id, key, get, send, state, socket }
    }
    const owner = await open('Owner')
    const guestA = await open('Cam A')
    const guestB = await open('Cam B')
    const guestC = await open('Cam C')
    const extra = await open('Extra')
    owner.send({ type: 'create' })
    const room = (await owner.state((s) => s.room?.owner === owner.id)).room.id
    owner.send({ type: 'invite', room, peer: guestA.id })
    await owner.get((e) => e.type === 'error' && /available online friend/.test(e.message))
    guestA.send({ type: 'join', room, accept: true })
    await guestA.get((e) => e.type === 'error' && /invitation/.test(e.message))

    for (const guest of [guestA, guestB, guestC, extra]) {
      guest.send({ type: 'friend', peer: owner.id })
      await owner.state((s) => s.incoming.some((p) => p.id === guest.id))
      owner.send({ type: 'reply', peer: guest.id, accept: true })
      await guest.state((s) => s.friends.some((p) => p.id === owner.id))
    }
    for (const guest of [guestA, guestB, guestC]) {
      owner.send({ type: 'invite', room, peer: guest.id })
      await guest.state((s) => s.invitation?.room === room)
      guest.send({ type: 'join', room, accept: true })
      await owner.state((s) => s.room?.members.some((m) => m.id === guest.id))
    }
    owner.send({ type: 'invite', room, peer: extra.id })
    await owner.get((e) => e.type === 'error' && /room is full/.test(e.message))

    const signal = { type: 'offer', sdp: 'v=0' }
    extra.send({ type: 'signal', room, peer: guestA.id, signal })
    await extra.get((e) => e.type === 'error' && /no longer in that room/.test(e.message))
    guestC.send({ type: 'signal', room, peer: guestA.id, signal })
    const relayed = await guestA.get((e) => e.type === 'signal' && e.peer === guestC.id)
    assert.deepEqual(relayed.signal, signal)

    for (const m of [owner, guestA, guestB, guestC]) m.send({ type: 'media', room, kind: 'camera', on: true })
    assert.equal((await owner.state((s) => s.room?.members.every((m) => m.camera))).room.members.length, 4)
    guestA.send({ type: 'media', room, kind: 'screen', on: true })
    guestB.send({ type: 'media', room, kind: 'screen', on: true })
    assert.equal(
      (await owner.state((s) => s.room?.members.filter((m) => m.sharing).length === 2)).room.screen,
      guestA.id,
    )
    owner.send({ type: 'selectScreen', room, peer: guestB.id })
    await guestA.state((s) => s.room?.screen === guestB.id)
    owner.send({ type: 'permission', room, peer: guestB.id, permission: 'screen', on: false })
    await guestB.state(
      (s) => s.room?.screen === null && s.room.members.find((m) => m.id === guestB.id)?.permissions.screen === false,
    )
    guestB.send({ type: 'media', room, kind: 'screen', on: true })
    await guestB.get((e) => e.type === 'error' && /turned off/.test(e.message))
    guestA.send({ type: 'kick', room, peer: guestC.id })
    await guestA.get((e) => e.type === 'error' && /Only the owner/.test(e.message))
    owner.send({ type: 'mute', room, peer: guestA.id, on: true })
    await guestC.state((s) => s.room?.members.find((m) => m.id === guestA.id)?.muted)
    owner.send({ type: 'kick', room, peer: guestA.id })
    await owner.state((s) => s.room?.members.length === 3)
    guestA.send({ type: 'signal', room, peer: guestC.id, signal })
    await guestA.get((e) => e.type === 'error' && /no longer in that room/.test(e.message))
    owner.send({ type: 'leave' })
    await guestC.state((s) => s.room === null && s.friends.length > 0)

    const closed = once(service.server, 'close')
    service.close()
    await closed
    const persisted = await fs.readFile(file, 'utf8')
    assert.ok(!persisted.includes(owner.key), 'server keeps a credential hash')
    service = startRoomServer(options)
    await once(service.server, 'listening')
    const after = await open('Owner', owner.key)
    const restored = await after.state((s) => s.friends.length === 4)
    assert.equal(restored.profile.id, owner.id)
    assert.equal(restored.room, null)
  },
)
