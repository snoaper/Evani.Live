import net from 'node:net'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { ROOM_AUDIO_RATE, roomProgramProblem, type RoomEvent, type RoomState } from '../shared/liveRoom'

const AUDIO_BYTES_PER_BLOCK = (ROOM_AUDIO_RATE * 2 * 4) / 50
const SILENCE = Buffer.alloc(AUDIO_BYTES_PER_BLOCK)
let current: RoomState | null = null
let send: (event: RoomEvent) => void = () => undefined
let publish: (room: string, on: boolean) => void = () => undefined
let program: { room: string; proc: ChildProcess } | null = null
let audio: ReturnType<typeof createPcmFeed> | null = null
let paused = false

export function connectRoomProgram(emit: (event: RoomEvent) => void, status: (room: string, on: boolean) => void) {
  send = emit
  publish = status
}
export function updateRoomProgram(state: RoomState | null) {
  current = state
}
export function roomProgramReady(source: string) {
  return roomProgramProblem(current, source)
}
export function roomPresenter(source: string) {
  const active = current?.room
  if (!active || roomProgramReady(source)) return null
  return active.members.find((member) => member.id === active.screen) ?? null
}

function createPcmFeed() {
  const name = '\\\\.\\pipe\\evani-room-audio-' + randomBytes(16).toString('hex')
  let reader: net.Socket | null = null
  let pending = Buffer.alloc(0)
  const server = net.createServer((socket) => {
    reader?.destroy()
    reader = socket
    pending = Buffer.alloc(0)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      if (reader === socket) reader = null
    })
  })
  const ready = new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(name, res)
  })
  const timer = setInterval(() => {
    if (!reader || reader.destroyed || reader.writableLength > AUDIO_BYTES_PER_BLOCK * 5) return
    if (pending.length >= AUDIO_BYTES_PER_BLOCK) {
      reader.write(pending.subarray(0, AUDIO_BYTES_PER_BLOCK))
      pending = pending.subarray(AUDIO_BYTES_PER_BLOCK)
    } else reader.write(SILENCE)
  }, 20)
  timer.unref()
  return {
    path: name,
    rate: ROOM_AUDIO_RATE,
    channels: 2,
    ready,
    write: (data: ArrayBuffer) => {
      if (!reader) return
      if (pending.length >= AUDIO_BYTES_PER_BLOCK * 5) pending = Buffer.alloc(0)
      pending = Buffer.concat([pending, Buffer.from(data)])
    },
    close: () => {
      clearInterval(timer)
      reader?.destroy()
      server.close()
    },
  }
}

export async function beginRoomAudio() {
  audio?.close()
  const feed = createPcmFeed()
  audio = feed
  try {
    await feed.ready
  } catch (error) {
    feed.close()
    if (audio === feed) audio = null
    throw error
  }
  return { path: feed.path, rate: feed.rate, channels: feed.channels }
}

export function startRoomCapture(
  source: string,
  ffmpeg: string,
  output: string,
  width: number,
  height: number,
  fps: number,
  failed: (message: string) => void,
) {
  const room = source.slice(5)
  paused = false
  const proc = spawn(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-c:v',
      'mjpeg',
      '-i',
      'pipe:0',
      '-an',
      '-vf',
      `scale=${width}:${height},format=nv12`,
      '-pix_fmt',
      'nv12',
      '-f',
      'rawvideo',
      '-y',
      output,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
  )
  program = { room, proc }
  let diagnostic = ''
  proc.stderr.on('data', (data) => {
    diagnostic = (diagnostic + data.toString()).slice(-250)
  })
  proc.stdin.on('error', () => undefined)
  const closed = (reason: string) => {
    if (program?.proc !== proc) return
    program = null
    send({ type: 'program', on: false })
    publish(room, false)
    failed(reason)
  }
  proc.on('error', (err) => closed(err.message))
  proc.on('exit', () => closed(diagnostic || 'Group studio capture stopped.'))
  send({ type: 'program', on: true, fps, height })
  publish(room, true)
  return proc
}

export function writeRoomProgram(kind: unknown, data: unknown) {
  if (!program || paused || !(data instanceof ArrayBuffer) || !data.byteLength) return
  if (kind === 'video' && data.byteLength <= 1024 * 1024) {
    const bytes = Buffer.from(data)
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return
    const input = program.proc.stdin
    if (input?.writable && input.writableLength < 512 * 1024) input.write(bytes)
  } else if (kind === 'audio' && data.byteLength % 8 === 0 && data.byteLength <= 32768) {
    audio?.write(data)
  }
}

export function pauseRoomProgram() {
  paused = true
  const was = program
  program = null
  if (was) {
    was.proc.kill()
    send({ type: 'program', on: false })
  }
}

export function stopRoomProgram() {
  const id = program?.room ?? current?.room?.id
  pauseRoomProgram()
  if (id) publish(id, false)
  audio?.close()
  audio = null
}
