import { PlannerBudget, ProducerModelError } from './plannerModel'
import type { PlannerRequest, PlannerResponse } from '../shared/plannerIPC'
import { cleanLineupBrief, type LineupBrief } from '../shared/lineupProducer'

type Call = { id: string; owner: string; budget: PlannerBudget; abort: AbortController; seen: number; offered: boolean }

// One conversation across studio windows. Only the local host reads the key.
// Media goes straight from the planning peer to GPT-Live, never to the show.
export function createPlannerBridge(
  available: () => boolean,
  key: () => string = () => (process.env.EVANI_OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim(),
) {
  let active: Call | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  function stop() {
    const current = active
    active = undefined
    clearInterval(timer)
    current?.abort.abort()
    current?.budget.stop()
  }
  function check() {
    if (active && (!available() || Date.now() - active.seen > 9000)) stop()
  }
  async function receive(request: PlannerRequest, owner: string): Promise<PlannerResponse> {
    check()
    if (
      request &&
      typeof request === 'object' &&
      'context' in request &&
      (request.type !== 'offer' || request.lineup !== true)
    )
      return { error: 'Lineup details are only available for a lineup conversation.' }
    if (request?.type === 'ready') return { ready: !!key() && available() }
    if (
      !request ||
      !owner ||
      typeof request.id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.id)
    )
      return { active: false }
    if (request.type === 'begin') {
      if (!available()) return { error: 'End the stream or recording before starting a conversation.' }
      if (!key()) return { error: 'Connect an OpenAI API key to talk to Producer.' }
      if (active) return { error: 'A conversation is already open.' }
      active = {
        id: request.id,
        owner,
        budget: new PlannerBudget(stop),
        abort: new AbortController(),
        seen: Date.now(),
        offered: false,
      }
      timer = setInterval(check, 1000).unref()
      return { active: true }
    }
    const call = active
    if (!call || call.id !== request.id || call.owner !== owner) return { active: false }
    if (request.type === 'stop') {
      stop()
      return { active: false, cost: call.budget.cost() }
    }
    if (request.type === 'check') {
      call.seen = Date.now()
      return { active: true, cost: call.budget.cost() }
    }
    if (
      request.type !== 'offer' ||
      call.offered ||
      (request.lineup !== undefined && request.lineup !== true) ||
      typeof request.sdp !== 'string' ||
      request.sdp.length > 65536 ||
      /^m=video\s/m.test(request.sdp)
    )
      return { error: 'Invalid voice connection.' }
    // Validate IPC and HTTP input again on the trusted side, before consuming
    // the offer or starting a billable voice session.
    let context: LineupBrief | undefined
    if (request.context !== undefined) {
      try {
        context = cleanLineupBrief(request.context)
      } catch {
        return { error: 'Check the lineup details, script lengths and links before starting voice planning.' }
      }
    }
    call.offered = true
    try {
      const answer = await call.budget.exchange(
        key(),
        request.sdp,
        AbortSignal.any([call.abort.signal, AbortSignal.timeout(18000)]),
        request.lineup,
        context,
      )
      check()
      return active === call ? { answer } : { active: false }
    } catch (error) {
      if (active === call) stop()
      return { error: error instanceof ProducerModelError ? error.message : 'Could not start voice planning.' }
    }
  }
  return { receive, stop, busy: () => !!active }
}
