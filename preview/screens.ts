import { type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { linkConfigDir, makeLinkApi, readLinkEndpoint } from '../src/main/liveLinkCore'
import { relayScreen, relayScreenSound } from './linkRelay'

export async function screenRequest(req: IncomingMessage, res: ServerResponse) {
  const sound = req.url?.match(/^\/sound\/([a-f0-9]{64})$/)?.[1]
  if (sound) {
    const view = req.headers['x-evani-view']
    return relayScreenSound(sound, typeof view === 'string' ? view : undefined, res)
  }
  const ep = readLinkEndpoint(linkConfigDir(), (file) => readFileSync(file, 'utf8'))
  if (!ep) return res.writeHead(503).end()
  const api = makeLinkApi(ep, 3000)
  const list = await api.get('/v1/screen/sources')
  const sources = (list.sources || [])
    .slice(0, 50)
    .flatMap((s: any) =>
      /^[a-f0-9]{64}$/.test(s.peer?.id)
        ? [{ id: s.peer.id, name: String(s.peer.name || 'Linked computer').slice(0, 120) }]
        : [],
    )
  if (res.destroyed) return
  if (req.url === '/sources')
    return res
      .writeHead(200, { 'Content-Type': 'application/json', 'X-Evani-Video': 'annexb' })
      .end(JSON.stringify(sources))
  const id = req.url?.match(/^\/watch\/([a-f0-9]{64})$/)?.[1]
  if (!id || !sources.some((s: { id: string }) => s.id === id)) return res.writeHead(404).end()
  const codec = req.headers['x-evani-video']
  return relayScreen(api, id, res, codec === 'annexb' ? 'annexb' : codec === 'jpeg' ? 'jpeg' : 'legacy')
}
