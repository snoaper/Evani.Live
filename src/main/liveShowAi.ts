import { draftPrompt, parseDraft } from '../shared/liveShow'
import { askCodex } from './requests'
export async function draftPlanWithAi(input: Parameters<typeof draftPrompt>[0]) {
  return parseDraft(await askCodex('plan', draftPrompt(input)))
}
