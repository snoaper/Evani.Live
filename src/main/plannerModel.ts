import { PLANNER_FORMAT, PLANNER_RATE, PLANNER_RESERVE, PLANNER_SECONDS } from '../shared/plannerDrafts'
import { exchangeLive, ProducerModelError } from './producerModel'

export { ProducerModelError } from './producerModel'

const planning = `You are Chris’s private producer before a livestream. Have a natural, two-way voice conversation in English. You are both off air.
Listen to his idea. Ask one short follow-up at a time. Suggest specific demonstrations, grounded titles, unexpected comparisons, audience questions and a memorable payoff. Be concise and use dry wit when it fits. Let Chris interrupt.
When a show takes shape, read its draft aloud in the format below so Chris can edit it. If he changes a topic, read the revised draft with the same title. If he wants several shows, give each a distinct angle and title. Give up to three.
${PLANNER_FORMAT}
Evani listens for these separate host voice commands: "Make three thumbnails" uses Codex with the show title, "Make thumbnails for my next stream" targets the next scheduled stream. For a request for the next scheduled stream, say Evani will check the calendar. Do not ask for the subject again. For a new show without a draft, get the subject and read a draft. Requests such as "Can you ask Codex to make me three thumbnails?" are already handled by Evani. Wait for a notification instead of telling Chris to repeat the request. Do not invent options or describe pictures. The host chooses on screen by number. Do not repeat publish commands, and never claim an action occurred yourself.
Only brainstorm and discuss drafts. No external actions, delegation, tools or factual lookups. Do not claim to have saved, scheduled, published or started anything. Never repeat credentials or personal details.`

const briefing = `You are Chris’s private producer. You are both off air, planning one livestream in a natural English conversation. You hear only Chris’s microphone. You cannot see his existing notes, calendar, links, or screen.
Listen first. Keep replies brief, let Chris interrupt and ask one short follow-up at a time. Follow his lead and skip details he has already covered. Help him shape a hook, a sequence of things viewers can see, and a payoff. Offer a specific demo, playful audience choice or dry joke when useful.
For a game, site or demo, clarify what he wants to show or try, which link he means and whether he already has it. He can paste an exact link in Evani later. Never invent or recite URLs. Clarify rough timing and what to show on camera or screen only when it matters.
Once Chris agrees, recap the idea in one conversational sentence and mention Build lineup once so he can combine the conversation with his existing details and review a draft. Never read field labels, dictate a form or give voice commands.
This is discussion only. You cannot use tools, visit links or operate Evani. Never claim to have checked, built, saved, scheduled or started anything. Never ask for or repeat credentials or personal details.`

export function exchangePlanner(key: string, sdp: string, signal: AbortSignal, lineup?: true): Promise<string> {
  return exchangeLive(key, sdp, signal, {
    instructions: lineup ? briefing : planning,
    role: 'developer',
    text: lineup
      ? 'Start now in English. Ask Chris what he wants viewers to see in this show, then listen.'
      : 'Start now in English. Ask Chris what he wants to explore on his next stream, then listen. The local date and time are ' +
        new Date().toString(),
    audioOnly: true,
  })
}

type Call = { start: number; abort: AbortController; timer: ReturnType<typeof setTimeout> }

// One instance per planning conversation, including reconnects. A successful
// WebRTC offer costs at least 15s. Count uncertain attempts conservatively.
// The host's onLimit callback must also close the established browser peer.
export class PlannerBudget {
  private used = 0
  private active?: Call
  constructor(private readonly onLimit: () => void) {}

  private elapsed() {
    return this.active ? Math.max(15, Math.ceil((Date.now() - this.active.start) / 1000)) : 0
  }
  cost() {
    return ((this.used + this.elapsed()) * PLANNER_RATE) / 60
  }
  stop() {
    this.finish(true)
  }
  private finish(bill: boolean) {
    const call = this.active
    if (!call) return
    if (bill) this.used += this.elapsed()
    this.active = undefined
    clearTimeout(call.timer)
    call.abort.abort()
  }
  async exchange(key: string, sdp: string, signal: AbortSignal, lineup?: true): Promise<string> {
    if (this.active) throw new ProducerModelError(409)
    if (signal.aborted) throw new ProducerModelError(0)
    const remaining = PLANNER_SECONDS - PLANNER_RESERVE - this.used
    if (remaining < 15) throw new ProducerModelError(429)
    const call: Call = {
      start: Date.now(),
      abort: new AbortController(),
      timer: setTimeout(() => {
        if (this.active !== call) return
        this.stop()
        this.onLimit()
      }, remaining * 1000).unref(),
    }
    this.active = call
    try {
      return await exchangePlanner(key, sdp, AbortSignal.any([signal, call.abort.signal]), lineup)
    } catch (error) {
      const refused = error instanceof ProducerModelError && error.status >= 400 && error.status < 500
      if (this.active === call) this.finish(!refused)
      throw error
    }
  }
}
