import type { WindowsPeer } from '../../shared/liveProducer'
import { startWindowsPeer } from './windowsPeer'

type Bridge = Pick<Window['studio'], 'onProducerCommand' | 'producerReply'>

// One peer for the current host-approved run. Old callbacks (including an
// SDP answer still in flight when the mic was muted) are inert.
export function attachWindowsProducer(bridge: Bridge) {
  let current = ''
  let peer: WindowsPeer | undefined
  const close = () => {
    current = ''
    const previous = peer
    peer = undefined
    previous?.close()
  }
  const reportFailure = (id: string) => {
    if (current !== id) return
    close()
    void bridge.producerReply({ id, type: 'status', status: 'error' }).catch(() => undefined)
  }
  const detach = bridge.onProducerCommand((message) => {
    const { id } = message
    if (message.type !== 'start' && id !== current) return
    try {
      switch (message.type) {
        case 'start': {
          close()
          current = id
          const next = startWindowsPeer(
            {
              async exchange(sdp) {
                if (current !== id) throw Error('Producer stopped.')
                const answer = await bridge.producerReply({ id, type: 'offer', sdp })
                if (!answer || current !== id) throw Error('Producer session unavailable.')
                return answer
              },
              cue(cue) {
                if (current === id) void bridge.producerReply({ id, type: 'cue', cue }).catch(() => reportFailure(id))
              },
              status(status) {
                if (current !== id) return
                if (status !== 'connected') close()
                void bridge.producerReply({ id, type: 'status', status }).catch(() => reportFailure(id))
              },
            },
            message.screen,
          )
          if (current !== id) return next.close()
          peer = next
          peer.context(message.context)
          break
        }
        case 'context':
          return peer?.context(message.context)
        case 'audio':
          return Date.now() - message.at < 500 && peer?.audio(message.data)
        case 'frame':
          return Date.now() - message.at < 1200 && peer?.frame(message.data)
        case 'close':
          return close()
      }
    } catch {
      reportFailure(id)
    }
  })
  return () => {
    detach()
    close()
  }
}
