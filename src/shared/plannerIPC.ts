import type { LineupBrief } from './lineupProducer'

export type PlannerRequest =
  | { type: 'ready' }
  | { type: 'begin' | 'check' | 'stop'; id: string }
  | { type: 'offer'; id: string; sdp: string; lineup?: never; context?: never }
  | { type: 'offer'; id: string; sdp: string; lineup: true; context?: LineupBrief }
export type PlannerResponse = { ready?: boolean; active?: boolean; answer?: string; cost?: number; error?: string }
export type PlannerRequestFn = (request: PlannerRequest) => Promise<PlannerResponse>
