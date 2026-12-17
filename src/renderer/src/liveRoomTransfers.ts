import { fileCommand, roomFile, ROOM_FILE_CHUNK, type RoomFile } from '../../shared/liveRoom'
import type { z } from 'zod'
import { api } from './util'

type Transfer = {
  peer: string
  file: RoomFile
  total: number
  status: 'offered' | 'saving' | 'sending' | 'receiving' | 'finishing'
}
type Incoming = Transfer & { accepted: boolean }
type Outgoing = Transfer & { source: File }
const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('')

function drain(channel: RTCDataChannel) {
  if (channel.bufferedAmount <= 192 * 1024) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer)
      channel.removeEventListener('bufferedamountlow', ready)
      channel.removeEventListener('close', closed)
    }
    const ready = () => {
      clear()
      resolve()
    }
    const closed = () => {
      clear()
      reject(Error('The file connection closed.'))
    }
    const timer = setTimeout(closed, 10000)
    channel.addEventListener('bufferedamountlow', ready, { once: true })
    channel.addEventListener('close', closed, { once: true })
    if (channel.readyState !== 'open') closed()
  })
}

export function createRoomTransfers(
  channel: (peer: string) => RTCDataChannel | null,
  permitted: (peer: string) => boolean,
  changed: () => void,
  note: (message: string) => void,
) {
  const incoming = new Map<string, Incoming>()
  const outgoing = new Map<string, Outgoing>()
  const outgoingAcks = new Map<string, ReturnType<typeof setTimeout>>()
  const send = (peer: string, value: z.infer<typeof fileCommand>) => {
    const pipe = channel(peer)
    if (!pipe || pipe.readyState !== 'open') throw Error('Wait for a direct connection before sending a file.')
    pipe.send(JSON.stringify(value))
  }
  function stopOutgoing(peer: string) {
    outgoing.delete(peer)
    clearTimeout(outgoingAcks.get(peer))
    outgoingAcks.delete(peer)
  }
  function stopIncoming(peer: string) {
    const transfer = incoming.get(peer)
    if (transfer) void api.roomFileCancel(transfer.file.id).catch(() => undefined)
    incoming.delete(peer)
  }
  const notifyCancel = (peer: string, id: string) => {
    try {
      send(peer, { type: 'cancel', id })
    } catch {
      /* The other peer already disconnected. */
    }
  }

  async function sendBytes(transfer: Outgoing) {
    const { peer, file, source } = transfer
    try {
      const pipe = channel(peer)
      if (!pipe || pipe.readyState !== 'open') throw Error('The peer connection closed.')
      transfer.status = 'sending'
      changed()
      let lastPaint = 0
      while (transfer.total < source.size) {
        if (outgoing.get(peer) !== transfer) return
        if (!permitted(peer)) throw Error('File sharing was disabled.')
        if (pipe.bufferedAmount > 640 * 1024) await drain(pipe)
        const bytes = await source.slice(transfer.total, transfer.total + ROOM_FILE_CHUNK).arrayBuffer()
        if (outgoing.get(peer) !== transfer) return
        if (!permitted(peer)) throw Error('File sharing was disabled.')
        pipe.send(bytes)
        transfer.total += bytes.byteLength
        if (Date.now() - lastPaint > 180) {
          changed()
          lastPaint = Date.now()
        }
      }
      transfer.status = 'finishing'
      changed()
      send(peer, { type: 'end', id: file.id })
      outgoingAcks.set(
        peer,
        setTimeout(() => {
          if (outgoing.get(peer) !== transfer) return
          notifyCancel(peer, file.id)
          stopOutgoing(peer)
          note('The recipient did not confirm the save.')
          changed()
        }, 30000),
      )
    } catch (e) {
      if (outgoing.get(peer) !== transfer) return
      notifyCancel(peer, file.id)
      stopOutgoing(peer)
      note(e instanceof Error ? e.message : 'File transfer failed.')
      changed()
    }
  }

  function cancel(peer: string, direction?: 'incoming' | 'outgoing') {
    const i = direction !== 'outgoing' ? incoming.get(peer) : null
    const o = direction !== 'incoming' ? outgoing.get(peer) : null
    if (i) {
      notifyCancel(peer, i.file.id)
      stopIncoming(peer)
    }
    if (o) {
      notifyCancel(peer, o.file.id)
      stopOutgoing(peer)
    }
    changed()
  }
  return {
    active: () => [
      ...[...incoming.values()].map((t) => ({ ...t, direction: 'incoming' as const })),
      ...[...outgoing.values()].map(({ source, ...t }) => ({ ...t, direction: 'outgoing' as const })),
    ],
    offer(peer: string, source: File) {
      if (!permitted(peer) || outgoing.has(peer)) throw Error('Wait for the current offer or check file permissions.')
      const file = roomFile.parse({ name: source.name, size: source.size, id: nonce() })
      send(peer, { type: 'offer', file })
      outgoing.set(peer, { peer, file, source, status: 'offered', total: 0 })
      changed()
    },
    async answer(peer: string, accept: boolean) {
      const offer = incoming.get(peer)
      if (!offer || offer.status !== 'offered') return
      if (!accept) {
        stopIncoming(peer)
        send(peer, { type: 'decline', id: offer.file.id })
        changed()
        return
      }
      if (!permitted(peer)) return cancel(peer, 'incoming')
      offer.status = 'saving'
      changed()
      try {
        const response = await api.roomFileAccept(peer, offer.file)
        if (incoming.get(peer) !== offer || !permitted(peer)) {
          await api.roomFileCancel(offer.file.id)
          return
        }
        if (!response.accepted) {
          stopIncoming(peer)
          send(peer, { type: 'decline', id: offer.file.id })
          return
        }
        offer.accepted = true
        offer.status = 'receiving'
        send(peer, { type: 'accept', id: offer.file.id })
      } catch (error) {
        cancel(peer, 'incoming')
        note(error instanceof Error ? error.message : 'Could not save this file.')
      } finally {
        changed()
      }
    },
    async receive(peer: string, data: string | ArrayBuffer) {
      if (!permitted(peer)) return cancel(peer)
      let dest = incoming.get(peer)
      if (data instanceof ArrayBuffer) {
        if (!dest?.accepted) return
        try {
          await api.roomFileChunk(dest.file.id, data)
          dest.total += data.byteLength
          if (dest.total === dest.file.size || dest.total % (ROOM_FILE_CHUNK * 24) === 0) changed()
        } catch {
          cancel(peer, 'incoming')
          note('Could not write the incoming file.')
        }
        return
      }
      const parsed = fileCommand.safeParse(JSON.parse(data))
      if (!parsed.success) return
      const msg = parsed.data
      if (msg.type === 'offer') {
        if (dest) send(peer, { type: 'decline', id: msg.file.id })
        else incoming.set(peer, { peer, file: msg.file, status: 'offered', accepted: false, total: 0 })
      } else {
        const src = outgoing.get(peer)
        if (msg.type === 'accept' && src?.file.id === msg.id && src.status === 'offered') void sendBytes(src)
        if (msg.type === 'decline' && src?.file.id === msg.id) {
          stopOutgoing(peer)
          note('The file offer was declined.')
        }
        if (msg.type === 'cancel') {
          if (src?.file.id === msg.id) stopOutgoing(peer)
          if (dest?.file.id === msg.id) stopIncoming(peer)
        }
        if (msg.type === 'end' && dest?.accepted && dest.file.id === msg.id) {
          try {
            const result = await api.roomFileFinish(dest.file.id)
            incoming.delete(peer)
            send(peer, { type: 'received', id: msg.id })
            note('Saved ' + result.saved)
          } catch {
            cancel(peer, 'incoming')
            note('The incoming file could not be saved.')
          }
        }
        if (msg.type === 'received' && src?.file.id === msg.id && src.status === 'finishing') {
          stopOutgoing(peer)
          note('Received by your friend: ' + src.file.name)
        }
      }
      changed()
    },
    cancel,
    lost(peer: string) {
      stopIncoming(peer)
      stopOutgoing(peer)
      changed()
    },
    prune() {
      const ids = new Set([...incoming.keys(), ...outgoing.keys()])
      for (const id of ids) if (!permitted(id)) cancel(id)
    },
  }
}
