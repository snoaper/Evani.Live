import { z } from 'zod'

export const ROOM_SIZE = 4
export const ROOM_MAX_FILE = 256 * 1024 * 1024
export const ROOM_FILE_CHUNK = 48 * 1024
export const ROOM_AUDIO_RATE = 48000
export const ROOM_PERMISSIONS = ['camera', 'microphone', 'screen', 'files'] as const
export const permission = z.enum(ROOM_PERMISSIONS)
export type RoomPermission = z.infer<typeof permission>
export type RoomPermissions = Record<RoomPermission, boolean>
export const roomPermissions = (): RoomPermissions => ({ camera: true, microphone: true, screen: true, files: true })

export const roomId = z.string().regex(/^[0-9a-f]{24}$/)
export const friendCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-f]{16}$/)
export const profileName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\x00-\x1f\x7f]+$/u)
export const roomKey = z.string().regex(/^[0-9a-f]{64}$/)
export const roomSource = (id: string) => 'room:' + id
export const isRoomSource = (id: unknown): id is string => typeof id === 'string' && /^room:[0-9a-f]{24}$/.test(id)

export type RoomProfile = { id: string; name: string }
export type RoomFriend = RoomProfile & { online: boolean }
export type RoomMember = RoomProfile & {
  permissions: RoomPermissions
  muted: boolean
  camera: boolean
  microphone: boolean
  sharing: boolean
}
export type LiveRoom = {
  id: string
  owner: string
  members: RoomMember[]
  invites: string[]
  screen: string | null
  broadcasting: boolean
}
export type RoomInvite = { room: string; owner: RoomProfile }
export type RoomState = {
  profile: RoomProfile
  friends: RoomFriend[]
  incoming: RoomProfile[]
  outgoing: string[]
  invitation: RoomInvite | null
  room: LiveRoom | null
}

const tag = <T extends string>(type: T) => ({ type: z.literal(type) })
const target = { peer: friendCode }
const room = { room: roomId }
export const rtcSignal = z.discriminatedUnion('type', [
  z.strictObject({ ...tag('offer'), sdp: z.string().min(1).max(24000) }),
  z.strictObject({ ...tag('answer'), sdp: z.string().min(1).max(24000) }),
  z.strictObject({
    ...tag('ice'),
    candidate: z.string().max(2048),
    sdpMid: z.string().max(64).nullable(),
    sdpMLineIndex: z.number().int().min(0).max(8).nullable(),
  }),
])
export type RoomSignal = z.infer<typeof rtcSignal>
export const roomHello = z.strictObject({ ...tag('hello'), key: roomKey, name: profileName })
export const roomCommand = z.discriminatedUnion('type', [
  z.strictObject({ ...tag('name'), name: profileName }),
  z.strictObject({ ...tag('friend'), ...target }),
  z.strictObject({ ...tag('reply'), ...target, accept: z.boolean() }),
  z.strictObject({ ...tag('unfriend'), ...target }),
  z.strictObject(tag('create')),
  z.strictObject(tag('leave')),
  z.strictObject({ ...tag('invite'), ...target, ...room }),
  z.strictObject({ ...tag('join'), ...room, accept: z.boolean() }),
  z.strictObject({ ...tag('permission'), ...target, ...room, permission, on: z.boolean() }),
  z.strictObject({ ...tag('mute'), ...target, ...room, on: z.boolean() }),
  z.strictObject({ ...tag('kick'), ...target, ...room }),
  z.strictObject({ ...tag('media'), ...room, kind: z.enum(['camera', 'microphone', 'screen']), on: z.boolean() }),
  z.strictObject({ ...tag('selectScreen'), ...room, peer: friendCode.nullable() }),
  z.strictObject({ ...tag('broadcasting'), ...room, on: z.boolean() }),
  z.strictObject({ ...tag('signal'), ...target, ...room, signal: rtcSignal }),
])
export type RoomCommand = z.infer<typeof roomCommand>
export type RoomEvent =
  | { type: 'state'; state: RoomState }
  | { type: 'signal'; room: string; peer: string; signal: RoomSignal }
  | { type: 'error'; message: string }
  | { type: 'disconnected'; message: string }
  | { type: 'program'; on: boolean; fps?: number; height?: number }

export const fileName = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[^\x00-\x1f\x7f<>:"/\\|?*]+$/u)
  .refine((value) => !/[. ]$/.test(value) && !/^(?:con|prn|aux|nul|com[¹²³1-9]|lpt[¹²³1-9])(?:\.|$)/i.test(value))
export const roomFile = z.strictObject({ id: roomId, name: fileName, size: z.number().int().min(0).max(ROOM_MAX_FILE) })
export type RoomFile = z.infer<typeof roomFile>
export const fileCommand = z.discriminatedUnion('type', [
  z.strictObject({ ...tag('offer'), file: roomFile }),
  z.strictObject({ ...tag('accept'), id: roomId }),
  z.strictObject({ ...tag('decline'), id: roomId }),
  z.strictObject({ ...tag('cancel'), id: roomId }),
  z.strictObject({ ...tag('end'), id: roomId }),
  z.strictObject({ ...tag('received'), id: roomId }),
])

export function roomProgramProblem(state: RoomState | null, source: string): string | null {
  const active = state?.room
  if (!state || !active || state.profile.id !== active.owner || roomSource(active.id) !== source) {
    return 'Open your group studio again and select it for the broadcast.'
  }
  if (!active.screen) return 'Ask someone in the group to share a screen first.'
  return null
}
