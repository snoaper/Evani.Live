import type { AgendaBrand } from '../shared/agendaPage'
import { YT_API, type YtClient } from './youtubeLiveCore'

const imageHosts = new Set(['yt3.ggpht.com', 'yt3.googleusercontent.com', 'lh3.googleusercontent.com', 'i.ytimg.com'])
const maxImage = 2 * 1024 * 1024
const parts = new URLSearchParams({
  part: 'snippet,brandingSettings',
  mine: 'true',
  fields: 'items(id,snippet(title,thumbnails),brandingSettings(image/bannerExternalUrl))',
})

// Bound the decoded body as well as Content-Length, which may be absent.
async function bytes(response: Response, max: number) {
  const reader = response.body?.getReader()
  if (!reader) return
  const chunks: Buffer[] = []
  let total = 0
  try {
    if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > max) return
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.byteLength
      if (total > max) return
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function imageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return
  const url = new URL(value)
  if (url.protocol === 'https:' && imageHosts.has(url.host) && value.startsWith(url.origin + '/')) return value
}

// Never use the authenticated YouTube client for CDN images: even its 401
// retry may add a bearer token. No redirects, cookies or uploaded content.
async function image(url: string | undefined) {
  if (!url) return
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(8000),
    })
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    const data = await bytes(response, maxImage)
    if (!data) return
    const valid =
      (mime === 'image/png' && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
      (mime === 'image/jpeg' && data.subarray(0, 3).toString('hex') === 'ffd8ff') ||
      (mime === 'image/webp' && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP')
    if (valid) return 'data:' + mime + ';base64,' + data.toString('base64')
  } catch {
    // Missing artwork must not prevent use of the agenda.
  }
}

// All identity inputs come from the studio host. Recheck after each async
// stage so an account switch cannot put the old channel's artwork on air.
export async function agendaBrand(
  client: YtClient,
  channelId: string,
  channel: string,
  current: () => boolean,
): Promise<AgendaBrand> {
  if (!client.token || !channelId || !current()) return { channel: '' }
  try {
    const token = await client.token()
    if (!token || !current()) return { channel: '' }
    const response = await (client.fetch ?? fetch)(YT_API + '/channels?' + parts, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    const raw = await bytes(response, 64 * 1024)
    if (!current()) return { channel: '' }
    if (!raw) return { channel }
    const items = JSON.parse(raw.toString('utf8'))?.items
    if (!Array.isArray(items)) return { channel }
    const item = items.find((i) => i?.id === channelId)
    if (!item) return { channel: '' }
    const thumbs = item.snippet?.thumbnails
    const [banner, logo] = await Promise.all([
      image(imageUrl(item.brandingSettings?.image?.bannerExternalUrl)),
      image(imageUrl(thumbs?.high?.url) ?? imageUrl(thumbs?.medium?.url) ?? imageUrl(thumbs?.default?.url)),
    ])
    if (!current()) return { channel: '' }
    const title = item.snippet?.title
    return {
      channel: typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : channel,
      ...(banner && { banner }),
      ...(logo && { logo }),
    }
  } catch {
    return { channel: current() ? channel : '' }
  }
}
