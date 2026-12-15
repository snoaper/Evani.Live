import net from 'node:net'
import { createLineFrames } from './main/lineFramesCore'

// One authenticated pipe per attached studio. A slow request (e.g. Google status)
// must not delay a mute or a stop request. A lost reply is never replayed.
export function studioChannel(pipe: string, token: string) {
  type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  let sequence = 0
  let current: ReturnType<typeof connect> | undefined
  let closed = false
  function connect() {
    const socket = net.createConnection(pipe)
    const pending = new Map<number, Pending>()
    const disconnect = (reason: string) => {
      if (current?.socket === socket) current = undefined
      socket.destroy()
      for (const p of pending.values()) {
        clearTimeout(p.timer)
        p.reject(Error(reason))
      }
      pending.clear()
    }
    const fail = () =>
      disconnect(
        'The studio connection closed. Reconnect with live_open and check the state before repeating an action.',
      )
    socket.on('error', fail)
    socket.on('close', fail)
    socket.on('end', fail)
    const frames = createLineFrames(
      2_000_000,
      (line) => {
        try {
          const { id, result } = JSON.parse(line)
          const p = pending.get(id)
          if (!p) return
          clearTimeout(p.timer)
          pending.delete(id)
          p.resolve(result)
        } catch {
          fail()
        }
      },
      () => disconnect('Studio response too large.'),
    )
    socket.on('data', frames.feed)
    return { socket, pending, disconnect }
  }
  return {
    connected: () => !!current && !current.socket.destroyed,
    close() {
      closed = true
      current?.disconnect('The studio connection changed. Check state before repeating an action.')
    },
    async send(message: { name: string; args: object } | { name: 'live_open'; folder: string }) {
      if (closed) throw Error('Call live_open to reconnect the studio.')
      const requestId = ++sequence
      const line = JSON.stringify({ ...message, token, requestId })
      if (line.length > 300_000) throw Error('Studio request too large. Send fewer changes.')
      const { socket, pending } = (current ??= connect())
      if (pending.size >= 32) throw Error('Too many studio controls in progress.')
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId)
          reject(Error('Studio did not answer in time. Check state before repeating an action.'))
        }, 85000)
        pending.set(requestId, { resolve, reject, timer })
        socket.write(line + '\n')
      })
    },
  }
}
