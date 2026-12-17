import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { dialog, type BrowserWindow } from 'electron'
import { friendCode, roomFile, ROOM_FILE_CHUNK, roomId, type RoomState } from '../shared/liveRoom'

type Receiver = { peer: string; room: string; path: string; dest: string; handle: number; remaining: number }

export function createRoomFiles(win: BrowserWindow, state: () => RoomState | null) {
  const receiving = new Map<string, Receiver>()
  const approving = new Set<string>()
  const allowed = (id: string, room: string) => {
    const s = state()
    return (
      s?.room?.id === room &&
      s.room.members.find((m) => m.id === id)?.permissions.files &&
      s.room.members.find((m) => m.id === s.profile.id)?.permissions.files
    )
  }
  function cancel(id: string) {
    const r = receiving.get(id)
    if (!r) return
    receiving.delete(id)
    try {
      fs.closeSync(r.handle)
    } finally {
      fs.rmSync(r.path, { force: true })
    }
  }
  function requireReceiver(raw: unknown) {
    const id = roomId.parse(raw)
    const r = receiving.get(id)
    if (!r || !allowed(r.peer, r.room)) {
      cancel(id)
      throw Error('File transfer is no longer available.')
    }
    return { id, r }
  }
  return {
    async accept(sender: unknown, raw: unknown) {
      const peer = friendCode.parse(sender)
      const file = roomFile.parse(raw)
      const room = state()?.room?.id
      if (!room || !allowed(peer, room)) throw Error('File sharing is unavailable.')
      if (approving.size || receiving.size >= 3 || receiving.has(file.id))
        throw Error('Finish the open file offer first.')
      approving.add(file.id)
      try {
        const pick = await dialog.showSaveDialog(win, {
          title: 'Save file from your group',
          defaultPath: file.name,
          properties: ['showOverwriteConfirmation'],
        })
        if (pick.canceled || !pick.filePath || !allowed(peer, room)) return { accepted: false }
        if (fs.existsSync(pick.filePath)) throw Error('Choose a new filename to receive the file.')
        const dest = path.resolve(pick.filePath)
        const temp = path.join(path.dirname(dest), '.evani-receiving-' + randomBytes(12).toString('hex'))
        const handle = fs.openSync(temp, 'wx', 0o600)
        receiving.set(file.id, { peer, room, path: temp, handle, dest, remaining: file.size })
        return { accepted: true }
      } finally {
        approving.delete(file.id)
      }
    },
    chunk(raw: unknown, data: unknown) {
      const { id, r } = requireReceiver(raw)
      if (
        !(data instanceof ArrayBuffer) ||
        !data.byteLength ||
        data.byteLength > ROOM_FILE_CHUNK ||
        data.byteLength > r.remaining
      ) {
        cancel(id)
        throw Error('Invalid file data.')
      }
      try {
        const bytes = new Uint8Array(data)
        let at = 0
        while (at < bytes.length) {
          const written = fs.writeSync(r.handle, bytes, at, bytes.length - at)
          if (written <= 0) throw Error('File could not be written.')
          at += written
        }
        r.remaining -= bytes.length
      } catch (error) {
        cancel(id)
        throw error
      }
    },
    finish(raw: unknown) {
      const { id, r } = requireReceiver(raw)
      if (r.remaining !== 0) {
        cancel(id)
        throw Error('This file did not arrive in full.')
      }
      try {
        fs.copyFileSync(r.path, r.dest, fs.constants.COPYFILE_EXCL)
      } finally {
        cancel(id)
      }
      return { saved: path.basename(r.dest) }
    },
    cancel: (raw: unknown) => cancel(roomId.parse(raw)),
    prune: () => {
      for (const [id, r] of receiving) if (!allowed(r.peer, r.room)) cancel(id)
    },
    close: () => {
      for (const id of receiving.keys()) cancel(id)
    },
  }
}
