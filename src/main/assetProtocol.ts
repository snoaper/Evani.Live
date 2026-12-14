import { protocol } from 'electron'
import { ASSET_SCHEME } from '../shared/viewer'
type Host = (r: Request) => Promise<Response> | null
const handlers: Host[] = []
export const addAssetHostHandler = (handler: Host) => handlers.push(handler)
export function registerMedia() {
  protocol.handle(ASSET_SCHEME, async (request) => {
    for (const handler of handlers) {
      const result = handler(request)
      if (result) return result
    }
    return new Response('Not found', { status: 404 })
  })
}
