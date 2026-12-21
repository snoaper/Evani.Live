import type { PeerContext, ProducerCue } from './liveProducer'

// Renderer is a media transport only. No command to enable coaching, switch
// sources, increase a budget or select an endpoint is exposed to it.
export type ProducerCommand = { id: string } & (
  | { type: 'start'; screen: boolean; context: PeerContext }
  | { type: 'audio' | 'frame'; data: string; at: number }
  | { type: 'context'; context: PeerContext }
  | { type: 'close' }
)

export type ProducerReply = { id: string } & (
  | { type: 'offer'; sdp: string }
  | { type: 'status'; status: 'connected' | 'closed' | 'error' }
  | { type: 'cue'; cue: ProducerCue }
)
