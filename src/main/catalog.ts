// Build-time entry point. Collect the same schemas the studio uses, without starting
// a desktop session, registering shortcuts, accessing devices or running any tools.
import { studioTools, setLiveDeckTools } from './liveStream'
import { deckTools } from './streamDeck'

setLiveDeckTools(deckTools)
export const catalog = studioTools({ id: 'catalog', name: 'catalog', path: process.cwd() }).map(
  ({ name, description, inputSchema }) => ({ name, description, inputSchema }),
)
