import { YT_API, type YtClient } from '../src/main/youtubeLiveCore'

type Release = { id: string; start: string; status: 'scheduled' | 'published'; title: string }
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
const incomplete = () =>
  new Error('Could not verify the channel’s upload schedule. Try again before scheduling Shorts.')

function instant(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    throw incomplete()
  return Date.parse(value)
}

// A scheduled private video can be deep in the uploads playlist. Read every
// page before allocating any slots. Count ordinary uploads too, since the API
// does not identify Shorts reliably. Live events use the separate live calendar.
export async function shortHistory(client: YtClient, channelId: string, current: () => void): Promise<Release[]> {
  if (!validId(channelId) || !client.token || client.apiKey) throw incomplete()
  const deadline = AbortSignal.timeout(90_000)
  const now = Date.now()
  const releases: Release[] = []

  async function get(resource: string, params: Record<string, string>) {
    current()
    const token = await client.token!().catch(() => {
      throw incomplete()
    })
    current()
    if (!token || deadline.aborted) throw incomplete()
    const url = YT_API + '/' + resource + '?' + new URLSearchParams(params)
    const page = await (client.fetch ?? fetch)(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(20_000)]),
    })
      .then(async (res) => {
        if (!res.ok) {
          await res.body?.cancel()
          throw incomplete()
        }
        return res.json()
      })
      .catch(() => {
        throw incomplete()
      })
    current()
    const total = page?.pageInfo?.totalResults
    if (total !== undefined && (!Number.isSafeInteger(total) || total < 0)) throw incomplete()
    const items = page?.items === undefined && total === 0 ? [] : page?.items
    if (!Array.isArray(items) || items.length > 50) throw incomplete()
    const next = page.nextPageToken ?? ''
    if (typeof next !== 'string' || next.length > 2048) throw incomplete()
    if (resource !== 'playlistItems' && (next || (total !== undefined && total !== items.length))) throw incomplete()
    return { items, total, next }
  }

  const channels = await get('channels', {
    part: 'contentDetails',
    mine: 'true',
    fields: 'items(id,contentDetails/relatedPlaylists/uploads),nextPageToken,pageInfo/totalResults',
  })
  const owner = channels.items[0]
  const playlistId = owner?.contentDetails?.relatedPlaylists?.uploads
  if (channels.items.length !== 1 || owner?.id !== channelId || !validId(playlistId)) throw incomplete()
  const pages = new Set<string>()
  const seen = new Set<string>()
  let total: number | undefined
  let next = ''
  do {
    if (pages.has(next) || pages.size >= 100) throw incomplete()
    pages.add(next)
    const page = await get('playlistItems', {
      playlistId,
      part: 'contentDetails',
      maxResults: '50',
      fields: 'items(contentDetails/videoId),nextPageToken,pageInfo/totalResults',
      ...(next && { pageToken: next }),
    })
    if (page.total !== undefined) {
      if (total !== undefined && page.total !== total) throw incomplete()
      total = page.total
    }
    next = page.next
    const pending = new Set<string>()
    for (const row of page.items) {
      const id = row?.contentDetails?.videoId
      if (!validId(id) || seen.has(id)) throw incomplete()
      seen.add(id)
      pending.add(id)
    }
    if (!pending.size) {
      if (next || seen.size) throw incomplete()
      break
    }
    const videos = await get('videos', {
      id: [...pending].join(','),
      part: 'snippet,status,liveStreamingDetails',
      fields:
        'items(id,snippet(channelId,title,publishedAt,liveBroadcastContent),status(privacyStatus,publishAt),liveStreamingDetails),nextPageToken,pageInfo/totalResults',
    })
    for (const video of videos.items) {
      const id = video?.id,
        snippet = video?.snippet,
        status = video?.status
      if (!pending.delete(id) || snippet?.channelId !== channelId) throw incomplete()
      if (video.liveStreamingDetails || ['live', 'upcoming'].includes(snippet.liveBroadcastContent)) continue
      const privacy = status?.privacyStatus
      if (!['private', 'unlisted', 'public'].includes(privacy)) throw incomplete()
      if (privacy === 'unlisted' || (privacy === 'private' && status.publishAt === undefined)) continue
      const scheduled = privacy === 'private'
      const time = instant(scheduled ? status.publishAt : snippet.publishedAt)
      if (scheduled ? time <= now : time < now - 86_400_000) continue
      if (typeof snippet.title !== 'string' || (!scheduled && time > now)) throw incomplete()
      releases.push({
        id,
        title: snippet.title,
        start: new Date(time).toISOString(),
        status: scheduled ? 'scheduled' : 'published',
      })
    }
    // videos.list can silently omit inaccessible IDs.
    if (pending.size) throw incomplete()
  } while (next)
  if (total !== undefined && seen.size !== total) throw incomplete()
  current()
  return releases.sort((a, b) => a.start.localeCompare(b.start))
}
