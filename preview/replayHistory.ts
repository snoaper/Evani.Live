import { YT_API, type YtClient } from '../src/main/youtubeLiveCore'

export type ExcludeReplay = (id: string, title?: string, description?: string) => boolean
const fold = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')

// Rules live in the private channel directory, never in the published bundle.
// Fail closed on damaged rules instead of silently importing a restricted show.
export function exclusions(value: unknown): ExcludeReplay {
  if (value === null) return () => false
  const filter = value as { videoIds: string[]; phrases: string[] }
  if (
    !Array.isArray(filter.videoIds) ||
    !Array.isArray(filter.phrases) ||
    !filter.videoIds.every((id) => typeof id === 'string' && /^[\w-]{11}$/.test(id)) ||
    !filter.phrases.every((s) => typeof s === 'string' && fold(s))
  )
    throw Error('Invalid replay exclusions')
  const ids = new Set(filter.videoIds)
  const phrases = filter.phrases.map(fold)
  return (id, title = '', description = '') => {
    if (ids.has(id)) return true
    const name = fold(title),
      details = fold(description)
    return phrases.some((phrase) => name.includes(phrase) || details.includes(phrase))
  }
}

type Entry = { videoId: string; title: string; createdAt: number }
export async function replayHistory(client: YtClient, channelId: string, exclude: ExcludeReplay, verify: () => void) {
  if (!client.token || client.apiKey) throw Error()
  const streams = new Map<string, Entry>()
  const omitted = new Set<string>()
  const pages = new Set<string>()
  const deadline = AbortSignal.timeout(115000)
  let next = ''
  let total: number | undefined
  do {
    if (pages.has(next) || pages.size >= 500) throw Error()
    pages.add(next)
    verify()
    const token = await client.token()
    verify()
    const query = new URLSearchParams({
      part: 'snippet,status',
      broadcastStatus: 'completed',
      broadcastType: 'all',
      maxResults: '50',
    })
    if (next) query.set('pageToken', next)
    const r = await (client.fetch ?? fetch)(YT_API + '/liveBroadcasts?' + query, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(30000)]),
    })
    if (!r.ok) {
      await r.body?.cancel().catch(() => {})
      throw Error()
    }
    const page = await r.json()
    verify()
    const count = page?.pageInfo?.totalResults
    if (count !== undefined) {
      if (!Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total)) throw Error()
      total = count
    }
    const items = page?.items === undefined && count === 0 ? [] : page?.items
    if (!Array.isArray(items) || items.length > 50) throw Error()
    for (const row of items) {
      const id = row?.id,
        s = row?.snippet
      if (
        typeof id !== 'string' ||
        !/^[\w-]{11}$/.test(id) ||
        s?.channelId !== channelId ||
        row?.status?.lifeCycleStatus !== 'complete' ||
        typeof s.title !== 'string' ||
        (s.description !== undefined && typeof s.description !== 'string')
      )
        throw Error()
      if (omitted.has(id) || exclude(id, s.title, s.description)) {
        omitted.add(id)
        streams.delete(id)
        continue
      }
      const date = Date.parse(s.actualStartTime || s.actualEndTime || s.publishedAt)
      if (!Number.isFinite(date) || date < 0) throw Error()
      streams.set(id, { videoId: id, title: s.title.trim().slice(0, 512) || 'YouTube replay', createdAt: date })
    }
    next = page.nextPageToken ?? ''
    if (typeof next !== 'string' || next.length > 2048) throw Error()
  } while (next)
  if (total !== undefined && total !== streams.size + omitted.size) throw Error()
  return { entries: [...streams.values()].sort((a, b) => b.createdAt - a.createdAt), omitted }
}
