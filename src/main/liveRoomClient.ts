import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocket } from 'ws'
import { z } from 'zod'
import {
  friendCode,
  profileName,
  roomId,
  roomKey,
  roomCommand,
  rtcSignal,
  ROOM_SIZE,
  type RoomEvent,
  type RoomState,
} from '../shared/liveRoom'

const profile = z.object({ id: friendCode, name: profileName })
const flags = z.object({ camera: z.boolean(), microphone: z.boolean(), screen: z.boolean(), files: z.boolean() })
const member = profile.extend({
  permissions: flags,
  muted: z.boolean(),
  sharing: z.boolean(),
  camera: z.boolean(),
  microphone: z.boolean(),
})
const stateSchema = z.object({
  profile,
  friends: z.array(profile.extend({ online: z.boolean() })).max(100),
  incoming: z.array(profile).max(100),
  outgoing: z.array(friendCode).max(100),
  invitation: z.object({ room: roomId, owner: profile }).nullable(),
  room: z
    .object({
      id: roomId,
      owner: friendCode,
      members: z.array(member).max(ROOM_SIZE),
      invites: z.array(friendCode).max(ROOM_SIZE),
      screen: friendCode.nullable(),
      broadcasting: z.boolean(),
    })
    .nullable(),
})
const serverEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state'), state: stateSchema }),
  z.object({ type: z.literal('signal'), room: roomId, peer: friendCode, signal: rtcSignal }),
  z.object({ type: z.literal('error'), message: z.string().max(200) }),
])
const connectionInfo = z.strictObject({ url: z.string().max(300), name: profileName })

function addressOf(raw: string): { address: string; access?: string } {
  let url: URL
  try { url = new URL(raw) } catch { throw Error('Enter a room service link beginning with wss://.') }
  if (url.username || url.password || url.search)
    throw Error('Use a room service address without login details.')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'wss:' && !(local && url.protocol === 'ws:'))
    throw Error('Use wss:// for a room service on another computer.')
  const access = url.hash.slice(1) || undefined
  if (access && !roomKey.safeParse(access).success) throw Error('Copy the full room service link from the host.')
  url.hash = ''
  return { address: url.href, access }
}

type ProfileFile = { url?: string; name?: string; keys?: Record<string, string>; access?: Record<string, string> }
type Protection = { seal: (text: string) => string; open: (text: string) => string }

export function createRoomClient(
  folder: string,
  send: (event: RoomEvent) => void,
  change: (state: RoomState | null) => void,
  protection: Protection,
) {
  const file = path.join(folder, 'room-profiles.json')
  let socket: WebSocket | null = null
  let state: RoomState | null = null
  let connectedLink = ''
  const savedProfiles = (): ProfileFile =>
    fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  function writeProfiles(profiles: ProfileFile) {
    const temp = file + '.' + randomBytes(4).toString('hex')
    try {
      fs.writeFileSync(temp, JSON.stringify(profiles), { flag: 'wx', mode: 0o600 })
      fs.renameSync(temp, file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  function disconnect(message = 'Disconnected from the room service.') {
    const old = socket
    socket = null
    if (old) old.close()
    connectedLink = ''
    state = null
    change(null)
    send({ type: 'disconnected', message })
  }
  return {
    settings() {
      try {
        const { url, name } = savedProfiles()
        return connectionInfo.parse({ url, name })
      } catch {
        return { url: 'ws://127.0.0.1:7926', name: '' }
      }
    },
    state: () => state,
    link: () => connectedLink,
    connect(input: unknown) {
      const { name, url: raw } = connectionInfo.parse(input)
      const { address: url, access } = addressOf(raw)
      const saved = savedProfiles()
      const oldAccess = saved.access?.[url]
      const code = access ?? (oldAccess ? roomKey.parse(protection.open(oldAccess)) : undefined)
      const oldKey = roomKey.safeParse(saved.keys?.[url])
      const key = oldKey.success ? oldKey.data : randomBytes(32).toString('hex')
      const keys = { ...saved.keys, [url]: key }
      if (Object.keys(keys).length > 100) throw Error('Too many saved room services.')
      const profiles = { url, name, keys, access: { ...saved.access } }
      if (access) profiles.access[url] = protection.seal(access)
      if (socket) disconnect()
      const ws = new WebSocket(url, {
        maxPayload: 150_000,
        handshakeTimeout: 8000,
        followRedirects: false,
        perMessageDeflate: false,
        headers: code ? { Authorization: 'Bearer ' + code } : undefined,
      })
      socket = ws
      const auth = setTimeout(() => {
        if (socket === ws && !state) disconnect('The room service did not finish signing in.')
      }, 11000)
      ws.once('open', () => {
        if (socket === ws) ws.send(JSON.stringify({ type: 'hello', key, name }))
      })
      ws.on('message', (message, binary) => {
        if (socket !== ws || binary) return
        try {
          const event = serverEvent.parse(JSON.parse(message.toString()))
          if (event.type === 'state') {
            if (!state) {
              try {
                writeProfiles(profiles)
              } catch {
                return disconnect('Could not save your room profile on this PC.')
              }
              connectedLink = code ? url + '#' + code : url
            }
            clearTimeout(auth)
            state = event.state
            change(state)
          }
          if (
            event.type !== 'signal' ||
            (state?.room?.id === event.room && state.room.members.some((m) => m.id === event.peer))
          )
            send(event)
        } catch {
          disconnect('The room service sent an invalid response.')
        }
      })
      ws.on('close', () => {
        clearTimeout(auth)
        if (socket === ws) disconnect()
      })
      ws.on('error', (error) => {
        clearTimeout(auth)
        if (socket === ws)
          disconnect(error.message === 'Unexpected server response: 401'
            ? 'The room service needs its full private link. Ask the host for a fresh copy.'
            : 'Could not connect to the room service. Check the address and whether it is running.')
      })
      return { ok: true }
    },
    command(raw: unknown) {
      const cmd = roomCommand.parse(raw)
      if (socket?.readyState !== WebSocket.OPEN || !state) throw Error('Connect to the room service first.')
      if (socket.bufferedAmount > 524288) throw Error('The room connection is busy.')
      socket.send(JSON.stringify(cmd))
      return { ok: true }
    },
    disconnect,
  }
}
