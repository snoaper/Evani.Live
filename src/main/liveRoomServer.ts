import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import {
  ROOM_SIZE,
  friendCode,
  profileName,
  roomCommand,
  roomHello,
  roomKey,
  roomPermissions,
  type LiveRoom,
  type RoomCommand,
  type RoomEvent,
  type RoomMember,
  type RoomProfile,
  type RoomState,
} from '../shared/liveRoom'

const MAX_CONTACTS = 100
const MAX_PROFILES = 4096
const MAX_PROFILE_FILE = 32 * 1024 * 1024
const MAX_CONNECTIONS = 128
const ONLINE_TIMEOUT_MS = 30_000
type Account = RoomProfile & { hash: string; friends: string[]; incoming: string[] }
type OwnerRoom = LiveRoom & { kicked: Set<string> }
type Client = { socket: WebSocket; id?: string; events: number; since: number; alive: boolean }

const random = (bytes: number) => randomBytes(bytes).toString('hex')
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

function accountsOf(file: string): Map<string, Account> {
  if (!fs.existsSync(file)) return new Map()
  if (fs.statSync(file).size > MAX_PROFILE_FILE) throw Error('Room profile file is too large.')
  const list = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(list) || list.length > MAX_PROFILES) throw Error('Room profiles are invalid.')
  const accounts = new Map<string, Account>()
  const validIds = (ids: unknown): ids is string[] =>
    Array.isArray(ids) && ids.length <= MAX_CONTACTS && ids.every((id) => friendCode.safeParse(id).success)
  for (const item of list) {
    if (
      !item ||
      !friendCode.safeParse(item.id).success ||
      !profileName.safeParse(item.name).success ||
      typeof item.hash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(item.hash) ||
      !validIds(item.friends) ||
      !validIds(item.incoming) ||
      accounts.has(item.id)
    ) {
      throw Error('Room profiles are invalid.')
    }
    accounts.set(item.id, item)
  }
  return accounts
}

type ServerOptions = { host: string; port: number; file: string; accessCode?: string }

export function startRoomServer(options: ServerOptions) {
  const access = options.accessCode === undefined ? null : roomKey.parse(options.accessCode)
  if (!access && !['127.0.0.1', '::1'].includes(options.host))
    throw Error('A room service outside loopback needs an access code.')
  const expected = access ? digest('Bearer ' + access) : null
  let accounts = accountsOf(options.file)
  const rooms = new Map<string, OwnerRoom>()
  const clients = new Set<Client>()
  const online = new Map<string, Client>()
  const server = createServer({ headersTimeout: 8000, requestTimeout: 8000 }, (_request, response) => {
    response.writeHead(404, { 'Cache-Control': 'no-store' }).end()
  })
  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: 40_000,
    perMessageDeflate: false,
  })
  server.on('upgrade', (request, socket, head) => {
    // Only the native client connects. Browser pages must not reach a local rehearsal.
    if (request.headers.origin || (expected && !timingSafeEqual(
      Buffer.from(digest(request.headers.authorization ?? ''), 'hex'), Buffer.from(expected, 'hex'),
    ))) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    if (clients.size >= MAX_CONNECTIONS) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    websocket.handleUpgrade(request, socket, head, (client) => websocket.emit('connection', client))
  })

  function persist(change: (next: Map<string, Account>) => void) {
    const next = structuredClone(accounts)
    change(next)
    const temp = options.file + '.' + random(5) + '.tmp'
    fs.mkdirSync(path.dirname(options.file), { recursive: true })
    try {
      fs.writeFileSync(temp, JSON.stringify([...next.values()]), { flag: 'wx', mode: 0o600 })
      fs.renameSync(temp, options.file)
      accounts = next
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }

  const profile = (a: Account): RoomProfile => ({ id: a.id, name: a.name })
  const member = (a: Account): RoomMember => ({
    ...profile(a),
    permissions: roomPermissions(),
    muted: false,
    camera: false,
    microphone: false,
    sharing: false,
  })
  const roomOf = (id: string) => [...rooms.values()].find((room) => room.members.some((item) => item.id === id))
  function viewOf(a: Account): RoomState {
    const room = roomOf(a.id)
    const invite = !room && [...rooms.values()].find((r) => r.invites.includes(a.id))
    const owner = invite ? accounts.get(invite.owner) : undefined
    return {
      profile: profile(a),
      friends: a.friends
        .map((id) => accounts.get(id))
        .filter((f): f is Account => !!f)
        .map((f) => ({ ...profile(f), online: online.has(f.id) })),
      incoming: a.incoming
        .map((id) => accounts.get(id))
        .filter((f): f is Account => !!f)
        .map(profile),
      outgoing: [...accounts.values()].filter((f) => f.incoming.includes(a.id)).map((f) => f.id),
      invitation: owner && invite ? { room: invite.id, owner: profile(owner) } : null,
      room: room
        ? {
            id: room.id,
            owner: room.owner,
            members: room.members,
            screen: room.screen,
            broadcasting: room.broadcasting,
            // Pending invites only need to be visible to the owner.
            invites: room.owner === a.id ? room.invites : [],
          }
        : null,
    }
  }

  function send(client: Client, event: RoomEvent) {
    if (client.socket.readyState !== WebSocket.OPEN) return
    if (client.socket.bufferedAmount > 524288) {
      client.socket.terminate()
      return
    }
    client.socket.send(JSON.stringify(event))
  }
  function broadcast(ids: Iterable<string>) {
    for (const id of new Set(ids)) {
      const conn = online.get(id)
      const a = accounts.get(id)
      if (conn && a) send(conn, { type: 'state', state: viewOf(a) })
    }
  }
  const audience = (r: OwnerRoom) => [...r.members.map((m) => m.id), ...r.invites]
  function removeFromRoom(r: OwnerRoom, id: string, forced = false) {
    const notify = audience(r)
    if (r.owner === id) rooms.delete(r.id)
    else {
      r.members = r.members.filter((m) => m.id !== id)
      r.invites = r.invites.filter((peer) => peer !== id)
      if (r.screen === id) r.screen = null
      if (forced) r.kicked.add(id)
    }
    broadcast(notify)
  }

  function handle(a: Account, c: RoomCommand, client: Client) {
    const myId = a.id
    const linked = (peer: string) => a.friends.includes(peer) && accounts.get(peer)?.friends.includes(myId)
    const active = roomOf(myId)
    if (c.type === 'name') {
      persist((next) => {
        next.get(myId)!.name = c.name
      })
      const current = active?.members.find((m) => m.id === myId)
      if (current) current.name = c.name
      broadcast([myId, ...a.friends, ...(active ? audience(active) : [])])
      return
    }
    if (c.type === 'friend' || c.type === 'reply' || c.type === 'unfriend') {
      const peer = accounts.get(c.peer)
      if (!peer || peer.id === myId) throw Error('Enter your friend’s code.')
      if (c.type === 'friend') {
        if (linked(peer.id) || peer.incoming.includes(myId)) return
        if (peer.incoming.length >= MAX_CONTACTS || viewOf(a).outgoing.length >= MAX_CONTACTS)
          throw Error('Friend request list is full.')
        persist((next) => {
          next.get(peer.id)!.incoming.push(myId)
        })
      } else if (c.type === 'reply') {
        if (!a.incoming.includes(peer.id)) throw Error('That friend request has expired.')
        if (c.accept && (a.friends.length >= MAX_CONTACTS || peer.friends.length >= MAX_CONTACTS))
          throw Error('Friend list is full.')
        persist((next) => {
          const me = next.get(myId)!
          const friend = next.get(peer.id)!
          me.incoming = me.incoming.filter((id) => id !== friend.id)
          if (c.accept) {
            friend.incoming = friend.incoming.filter((id) => id !== myId)
            if (!me.friends.includes(friend.id)) me.friends.push(friend.id)
            if (!friend.friends.includes(myId)) friend.friends.push(myId)
          }
        })
      } else {
        persist((next) => {
          for (const [from, to] of [
            [myId, peer.id],
            [peer.id, myId],
          ]) {
            const item = next.get(from)!
            item.friends = item.friends.filter((id) => id !== to)
            item.incoming = item.incoming.filter((id) => id !== to)
          }
        })
      }
      broadcast([myId, peer.id])
      return
    }
    if (c.type === 'create') {
      if (active) throw Error('Leave your current room to start another.')
      const id = random(12)
      rooms.set(id, {
        id,
        owner: myId,
        members: [member(a)],
        invites: [],
        screen: null,
        broadcasting: false,
        kicked: new Set(),
      })
      broadcast([myId])
      return
    }
    if (c.type === 'leave') {
      if (active) removeFromRoom(active, myId)
      return
    }
    const r = rooms.get(c.room)
    if (!r) throw Error('That room has closed.')
    if (c.type === 'join') {
      if (!r.invites.includes(myId)) throw Error('You need a room invitation.')
      if (c.accept) {
        if (active || r.members.length >= ROOM_SIZE || r.kicked.has(myId)) throw Error('You cannot join this room.')
        r.members.push(member(a))
      }
      r.invites = r.invites.filter((id) => id !== myId)
      broadcast([...audience(r), myId])
      return
    }
    if (r !== active) throw Error('You are no longer in that room.')
    const me = r.members.find((m) => m.id === myId)!
    if (c.type === 'signal') {
      if (myId === c.peer || !r.members.some((m) => m.id === c.peer)) throw Error('That peer has left the room.')
      const receiver = online.get(c.peer)
      if (receiver) send(receiver, { type: 'signal', room: r.id, peer: myId, signal: c.signal })
      return
    }
    if (c.type === 'media') {
      if (c.on && !me.permissions[c.kind]) throw Error('The owner has turned off that ability.')
      if (c.kind === 'screen') {
        me.sharing = c.on
        if (c.on && !r.screen) r.screen = myId
        if (!c.on && r.screen === myId) r.screen = null
      } else me[c.kind] = c.on
    } else {
      if (r.owner !== myId) throw Error('Only the owner can do that.')
      if (c.type === 'invite') {
        if (r.members.length >= ROOM_SIZE || r.invites.length >= ROOM_SIZE - 1) throw Error('The room is full.')
        if (!linked(c.peer) || !online.has(c.peer) || roomOf(c.peer) || r.kicked.has(c.peer))
          throw Error('Invite an available online friend.')
        if (!r.invites.includes(c.peer)) r.invites.push(c.peer)
      } else if (c.type === 'selectScreen') {
        if (c.peer && !r.members.some((m) => m.id === c.peer && m.sharing && m.permissions.screen))
          throw Error('That person is not sharing a screen.')
        r.screen = c.peer
      } else if (c.type === 'broadcasting') {
        r.broadcasting = c.on
      } else {
        const guest = r.members.find((m) => m.id === c.peer && m.id !== myId)
        if (!guest) throw Error('Choose a guest in this room.')
        if (c.type === 'kick') return removeFromRoom(r, guest.id, true)
        if (c.type === 'mute') guest.muted = c.on
        else {
          guest.permissions[c.permission] = c.on
          if (!c.on && c.permission === 'screen') {
            guest.sharing = false
            if (r.screen === guest.id) r.screen = null
          }
          if (!c.on && c.permission === 'camera') guest.camera = false
          if (!c.on && c.permission === 'microphone') guest.microphone = false
        }
      }
    }
    broadcast(audience(r))
  }

  websocket.on('connection', (socket: WebSocket) => {
    const client: Client = { socket, since: Date.now(), events: 0, alive: true }
    clients.add(client)
    socket.on('error', () => socket.terminate())
    socket.on('pong', () => {
      client.alive = true
    })
    const loginTimer = setTimeout(() => {
      if (!client.id) socket.close(1008, 'Sign-in required.')
    }, 5000)
    socket.on('close', () => {
      clearTimeout(loginTimer)
      clients.delete(client)
      if (!client.id || online.get(client.id) !== client) return
      online.delete(client.id)
      const active = roomOf(client.id)
      if (active) removeFromRoom(active, client.id)
      broadcast(accounts.get(client.id)?.friends ?? [])
    })
    socket.on('message', (data, binary) => {
      if (binary) return socket.close(1003, 'Room service only accepts signaling.')
      const now = Date.now()
      if (now - client.since >= 10000) {
        client.since = now
        client.events = 0
      }
      if (++client.events > 300) return socket.close(1008, 'Room requests exceeded the limit.')
      try {
        const input = JSON.parse(data.toString())
        if (!client.id) {
          const hello = roomHello.parse(input)
          const hash = digest(hello.key)
          const id = hash.slice(0, 16)
          const existing = accounts.get(id)
          if (existing && !timingSafeEqual(Buffer.from(existing.hash, 'hex'), Buffer.from(hash, 'hex')))
            throw Error('Room identity conflict.')
          if (!existing) {
            if (accounts.size >= MAX_PROFILES) throw Error('Room profile limit reached.')
            persist((next) => {
              next.set(id, { id, hash, name: hello.name, friends: [], incoming: [] })
            })
          }
          const old = online.get(id)
          if (old) {
            const active = roomOf(id)
            if (active) removeFromRoom(active, id)
            old.socket.close(4001, 'Signed in from another studio.')
          }
          client.id = id
          online.set(id, client)
          broadcast([id, ...accounts.get(id)!.friends])
        } else if (online.get(client.id) === client) {
          handle(accounts.get(client.id)!, roomCommand.parse(input), client)
        }
      } catch (error) {
        send(client, {
          type: 'error',
          message: error instanceof Error ? error.message.slice(0, 200) : 'Room request failed.',
        })
      }
    })
  })
  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) client.socket.terminate()
      else if (client.socket.readyState === WebSocket.OPEN) {
        client.alive = false
        client.socket.ping()
      }
    }
  }, ONLINE_TIMEOUT_MS)
  heartbeat.unref()
  server.on('close', () => clearInterval(heartbeat))
  server.listen(options.port, options.host)
  return {
    server,
    close: () => {
      for (const client of clients) client.socket.terminate()
      websocket.close()
      server.close()
    },
  }
}
