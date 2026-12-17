import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { startRoomServer } from './main/liveRoomServer'

const port = Number(process.env.EVANI_ROOM_PORT || 7926)
const host = process.env.EVANI_ROOM_BIND || '127.0.0.1'
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Choose a valid EVANI_ROOM_PORT.')
const folder = process.env.EVANI_ROOM_DATA || path.join(os.homedir(), '.evani-live-room')
const accessFile = process.env.EVANI_ROOM_ACCESS_FILE
const accessCode = accessFile ? fs.readFileSync(accessFile, 'utf8').trim() : undefined
const rooms = startRoomServer({ host, port, file: path.join(folder, 'friends.json'), accessCode })
rooms.server.once('listening', () => console.log('Evani Live group service listening on ' + host + ':' + port))
rooms.server.once('error', (err) => {
  console.error(err.message)
  process.exitCode = 1
})
process.once('SIGINT', rooms.close)
process.once('SIGTERM', rooms.close)
