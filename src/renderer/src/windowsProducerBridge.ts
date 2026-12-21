import { startWindowsPeer } from './windowsPeer'

type Bridge = Pick<Window['studio'], 'onProducerCommand' | 'producerReply'>

// One peer for the current host-approved run. Old callbacks (including an
// SDP answer still in flight when the mic was muted) are inert.
export function attachWindowsProducer(bridge: Bridge) {
  let current = ''
  let peer: ReturnType<typeof startWindowsPeer> | undefined
  let follow: { run: string; seq: number } | undefined
  const close = () => {
    current = ''
    follow = undefined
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
              hostSpeech(text, boundary) {
                if (current !== id || !follow) return
                const { run } = follow
                const seq = ++follow.seq
                void bridge
                  .producerReply({ id, type: 'hostSpeech', run, seq, text, boundary, at: Date.now() })
                  .catch(() => reportFailure(id))
              },
              direct(command) {
                if (current !== id || !message.context.director || message.context.director === 'off') return
                void bridge
                  .producerReply({ id, type: 'direct', command, at: Date.now() })
                  .catch(() => reportFailure(id))
              },
              agenda(visible) {
                if (current === id && typeof visible === 'boolean')
                  void bridge
                    .producerReply({ id, type: 'agenda', visible, at: Date.now() })
                    .catch(() => reportFailure(id))
              },
              status(status) {
                if (current !== id) return
                if (status !== 'connected') close()
                void bridge.producerReply({ id, type: 'status', status }).catch(() => reportFailure(id))
              },
            },
            message.screen,
            !!message.context.director && message.context.director !== 'off',
          )
          if (current !== id) return next.close()
          peer = next
          peer.context(message.context)
          break
        }
        case 'context':
          return peer?.context(message.context)
        case 'follow':
          follow = message.run ? { run: message.run, seq: 0 } : undefined
          return
        case 'audio':
          return Date.now() - message.at < 500 && peer?.audio(message.data)
        case 'frame':
          return Date.now() - message.at < 1200 && peer?.frame(message.data)
        case 'board':
          return Date.now() - message.at < 1200 && peer?.board(message.board)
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
