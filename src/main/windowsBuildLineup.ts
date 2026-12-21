import type { BuildLineup, LineupProposal } from '../shared/lineupProducer'
import { generateLineup, lineupError } from './codexLineup'
import { windowsSpeakingProfile } from './windowsSpeakingProfile'

// Keep this channel separate from save and scheduling. The local studio
// receives a proposal only, and the renderer cannot supply its own profile.
export function createWindowsLineupBuilder(available: () => boolean): BuildLineup {
  const check = () => {
    if (!available()) throw Error('Plan in the Windows studio off air, outside a guest room or recording.')
  }
  return async (input) => {
    check()
    const profile = windowsSpeakingProfile()
    let proposal: LineupProposal
    try {
      proposal = await generateLineup(input, profile)
    } catch (error) {
      throw Error(lineupError(error))
    }
    check()
    if (JSON.stringify(windowsSpeakingProfile()) !== JSON.stringify(profile))
      throw Error('Your speaking guide changed. Ask Producer to plan again.')
    return proposal
  }
}
