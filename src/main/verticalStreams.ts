import * as yt from './youtubeLiveCore'
import { healthIssuesOf } from '../shared/liveQuality'

export function isIdleStream(stream: Pick<yt.YtStream, 'status' | 'health' | 'issues'>): boolean {
  return (
    (stream.status === 'ready' || stream.status === 'inactive') &&
    (stream.health === null || stream.health === 'noData') &&
    !stream.issues.some((issue) => issue.severity === 'error')
  )
}

type Candidate = { id: string; title: string; ingestUrl: string }

// Only mine=true returns the authenticated user's reusable streams. The
// private URLs stay on this server, including on failures and retries.
async function candidates(c: yt.YtClient, channel: string) {
  if (!channel || !c.token || c.apiKey) throw Error()
  const streams: Candidate[] = []
  const ids = new Set<string>()
  const keys = new Set<string>()
  const pages = new Set<string>()
  const query = new URLSearchParams({ part: 'snippet,cdn,contentDetails,status', mine: 'true', maxResults: '50' })
  for (let page = 0; page < 20; page++) {
    const token = await c.token()
    if (!token) throw Error()
    const result = await (c.fetch ?? fetch)(yt.YT_API + '/liveStreams?' + query, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!result.ok) throw Error()
    const data = await result.json()
    if (!Array.isArray(data?.items) || data.items.length > 50) throw Error()
    for (const raw of data.items) {
      const id = raw?.id
      if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || ids.has(id)) throw Error()
      ids.add(id)
      const ingestUrl = yt.ingestUrlOf(raw)
      if (!ingestUrl) continue
      const key = ingestUrl.split('/').at(-1)!
      if (keys.has(key)) throw Error()
      keys.add(key)
      const health = raw.status?.healthStatus
      if (
        raw.snippet?.channelId !== channel ||
        raw.contentDetails?.isReusable !== true ||
        yt.hasBlockingStreamIssue(health?.configurationIssues) ||
        !isIdleStream({
          status: raw.status?.streamStatus,
          health: health?.status ?? null,
          issues: healthIssuesOf(health?.configurationIssues),
        })
      )
        continue
      const label = typeof raw.snippet.title === 'string' ? raw.snippet.title.trim() : ''
      const title = label.includes(key) || /rtmps?:/i.test(label) ? '' : label.slice(0, 100)
      streams.push({ id, title: title || 'Untitled encoder', ingestUrl })
    }
    const next = data.nextPageToken
    if (next === undefined || next === '') {
      // Titles are editable. A pasted key for another stream must not reach
      // either client, even if it appeared on a later page of the response.
      return streams.map((stream) =>
        [...keys].some((key) => stream.title.includes(key)) ? { ...stream, title: 'Untitled encoder' } : stream,
      )
    }
    if (typeof next !== 'string' || !/^[!-~]{1,2048}$/.test(next) || pages.has(next)) throw Error()
    pages.add(next)
    query.set('pageToken', next)
  }
  throw Error()
}

// The API exposes primary bindings only. Studio's vertical assignment
// requires separate human confirmation for this exact event in Review.
export async function verticalStreams(c: yt.YtClient, channel: string) {
  const [available, upcoming, active] = await Promise.all([
    candidates(c, channel),
    yt.listUpcomingCalendar(c),
    yt.listUpcomingCalendar(c, 'active'),
  ])
  const reserved = new Set([...upcoming, ...active].map((event) => event.boundStreamId))
  return available.filter((stream) => !reserved.has(stream.id))
}

export function sameDestination(a: Pick<Candidate, 'id' | 'ingestUrl'>, b: Pick<Candidate, 'id' | 'ingestUrl'>) {
  return a.id === b.id || a.ingestUrl.split('/').at(-1) === b.ingestUrl.split('/').at(-1)
}
