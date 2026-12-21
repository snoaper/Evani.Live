import type { PeerContext, ProducerCue } from './liveProducer'
import type { DirectorCommand } from './director'

// Host-local device IDs and titles are intentionally absent.
export interface DirectorBoard {
  program: string | null
  sources: { kind: 'camera' | 'screen'; slot: number; data: string }[]
}

// The peer may request a numbered shot. Only the host can authorize and
// resolve it against the current selection, grant access or set a budget.
export type ProducerCommand = { id: string } & (
  | { type: 'start'; screen: boolean; context: PeerContext }
  | { type: 'audio' | 'frame'; data: string; at: number }
  | { type: 'board'; board: DirectorBoard; at: number }
  | { type: 'context'; context: PeerContext }
  | { type: 'follow'; run: string | null }
  | { type: 'close' }
)

export type ProducerReply = { id: string } & (
  | { type: 'offer'; sdp: string }
  | { type: 'status'; status: 'connected' | 'closed' | 'error' }
  | { type: 'cue'; cue: ProducerCue }
  | { type: 'direct'; command: DirectorCommand; at: number }
  | { type: 'agenda'; visible: boolean; at: number }
  | { type: 'hostSpeech'; run: string; seq: number; text: string; boundary: boolean; at: number }
)
