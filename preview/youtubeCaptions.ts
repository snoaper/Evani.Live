import type { ExcludeReplay } from './replayHistory'
import { getBroadcast, YtError, type YtClient } from '../src/main/youtubeLiveCore'

type Cue = { start: number; end: number; text: string }
type Failure = 'excluded' | 'processing' | 'permission' | 'quota' | 'unavailable' | 'retry'
type Replay = { status: 'ready'; title: string; cues: Cue[] } | { status: Failure }

const endpoint = 'https://youtube.googleapis.com/youtube/v3/captions'
const id = /^[a-zA-Z0-9_-]{1,128}$/
const metadataLimit = 1024 * 1024
const captionsLimit = 16 * 1024 * 1024

function failure(error: unknown): Failure {
  if (!(error instanceof YtError)) return 'retry'
  const { status, reason } = error
  if (/^(quotaExceeded|dailyLimitExceeded|dailyLimitExceededUnreg|RESOURCE_EXHAUSTED)$/i.test(reason)) return 'quota'
  if (status === 429 || status === 408 || status >= 500 || /rateLimitExceeded|backendError/i.test(reason))
    return 'retry'
  if (status === 401 || status === 403) return 'permission'
  if (reason === 'captionNotFound' || reason === 'processing') return 'retry'
  if (reason === 'tooLarge' || status >= 400) return 'unavailable'
  return 'retry'
}

// Enforce the limit on decoded bytes even for chunked or compressed responses.
// Never log the body or a raw API exception.
async function read(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  if (Number(response.headers.get('content-length')) <= limit) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
      size += value.byteLength
      if (size > limit) break
      chunks.push(value)
    }
  }
  void reader.cancel().catch(() => {})
  throw new YtError('', 0, 'tooLarge')
}

const timing = /^(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})$/
function seconds(value: string) {
  const parts = timing.exec(value)
  if (!parts) return NaN
  return Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) + Number('0.' + parts[4])
}

const entities: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  apos: "'",
  quot: '"',
  nbsp: ' ',
  lrm: '',
  rlm: '',
}
function clean(line: string) {
  return line
    .replace(/<\/?(?:[a-z][\w.-]*(?:[ \t][^>]{0,256})?|[0-9:.]{6,20})>/gi, '')
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, entity: string) => {
      if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? whole
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
      return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
    })
    .replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
    .trim()
}

// YouTube ASR frequently repeats the previous line above the new one and
// inserts tiny duplicate cues at each scroll. Compare adjacent raw cues, not
// the whole transcript, so an intentional repetition later is preserved.
function freshText(previous: string, lines: string[], text: string) {
  if (previous === text || previous.endsWith(' ' + text)) return ''
  if (text.startsWith(previous + ' ')) return text.slice(previous.length + 1)
  if (lines.length > 1 && (previous === lines[0] || previous.endsWith(' ' + lines[0]))) return lines.slice(1).join(' ')
  const words = text.split(' ', 33)
  for (let count = Math.min(32, words.length - 1); count >= 2; count--) {
    const prefix = words.slice(0, count).join(' ')
    if (previous === prefix || previous.endsWith(' ' + prefix)) return text.slice(prefix.length + 1)
  }
  return text
}

// Walk the file one cue at a time rather than producing a giant array of
// empty strings for a malformed track with millions of blank lines.
function* blocks(body: string) {
  const text = body.replace(/\r\n?/g, '\n')
  const boundary = /\n[ \t]*\n(?:[ \t]*\n)*/g
  let start = 0
  for (const match of text.matchAll(boundary)) {
    yield text.slice(start, match.index)
    start = match.index + match[0].length
  }
  yield text.slice(start)
}

function parseCaptions(body: string, automatic: boolean) {
  const cues: Cue[] = []
  let previous: Cue | undefined
  for (const block of blocks(body)) {
    if (block.length > 32768) continue
    const lines = block.trim().split('\n')
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue
    // VTT supports cue identifiers. SRT typically uses numeric indices.
    const index = lines[0].includes('-->') ? 0 : 1
    const match = /^(\S+)\s+-->\s+(\S+)/.exec(lines[index]?.trim() ?? '')
    if (!match) continue
    const start = seconds(match[1]),
      end = seconds(match[2])
    if (!(end > start) || (previous && start < previous.start)) continue
    const parts = lines
      .slice(index + 1)
      .map(clean)
      .filter(Boolean)
    const raw = parts.join(' ')
    if (!raw) continue
    let text = raw
    if (previous && start <= previous.end + 0.1) {
      if (automatic) text = freshText(previous.text, parts, raw)
      else if (start === previous.start && raw === previous.text) text = ''
    }
    previous = { start, end, text: raw }
    if (text) {
      if (cues.length >= 100_000) throw new YtError('', 0, 'tooLarge')
      cues.push({ start, end, text })
    } else if (cues.length) cues[cues.length - 1].end = Math.max(cues[cues.length - 1].end, end)
  }
  return cues
}

interface CaptionTrack {
  id: string
  snippet: {
    videoId: string
    trackKind?: string
    status: string
    language: string
    isDraft?: boolean
    audioTrackType?: string
  }
}

function choose(items: CaptionTrack[], videoId: string) {
  let best: CaptionTrack | undefined
  let score = -1
  let pending = items.length === 0
  for (const item of items) {
    const s = item?.snippet
    if (!s || s.videoId !== videoId || typeof item.id !== 'string' || !/^[\w-][\w.~+=-]{0,511}$/.test(item.id)) continue
    if (
      s.isDraft ||
      s.trackKind === 'forced' ||
      s.audioTrackType === 'commentary' ||
      s.audioTrackType === 'descriptive'
    )
      continue
    if (s.status === 'syncing') pending = true
    if (s.status !== 'serving') continue
    const rank =
      (/^en(?:-|$)/i.test(s.language) ? 4 : 0) +
      (s.trackKind === 'ASR' ? 2 : 0) +
      (s.audioTrackType === 'primary' ? 1 : 0)
    if (rank > score) {
      best = item
      score = rank
    }
  }
  return { best, pending }
}

async function replay(
  client: YtClient,
  channelId: string,
  videoId: string,
  signal: AbortSignal,
  exclude?: ExcludeReplay,
): Promise<Replay> {
  if (!client.token || client.apiKey) return { status: 'permission' }
  if (typeof channelId !== 'string' || typeof videoId !== 'string' || !id.test(channelId) || !id.test(videoId))
    return { status: 'unavailable' }
  const send: typeof fetch = (url, init) => {
    signal.throwIfAborted()
    return (client.fetch ?? fetch)(url, {
      ...init,
      method: 'GET',
      redirect: 'error',
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    })
  }
  // Check channel and final state before any caption call, including private
  // replays. Use the same signed-in session and token refresh as the studio.
  const event = await getBroadcast(
    {
      token: client.token,
      async fetch(url, init) {
        const response = await send(url, init)
        return new Response(await read(response, metadataLimit), { status: response.status })
      },
    },
    videoId,
  )
  if (!event || event.id !== videoId || event.channelId !== channelId) return { status: 'unavailable' }
  if (exclude?.(event.id, event.title, event.description)) return { status: 'excluded' }
  // Only a verified, complete replay can enter the queue as processing.
  // A just-ended stream may still be marked Live on YouTube for a while.
  if (event.life !== 'complete') return { status: event.life === 'live' ? 'retry' : 'unavailable' }

  async function get(url: string, limit: number) {
    const token = await client.token!()
    const response = await send(url, { headers: { Authorization: 'Bearer ' + token } })
    if (response.ok) return read(response, limit)
    const body = await read(response, 64 * 1024)
    let reason = ''
    try {
      const { error } = JSON.parse(body)
      reason = String(error?.errors?.[0]?.reason ?? error?.status ?? '')
    } catch {}
    throw new YtError('', response.status, reason)
  }

  const metadata = await get(endpoint + '?part=id%2Csnippet&videoId=' + videoId, metadataLimit)
  const { items, kind } = JSON.parse(metadata)
  if (kind === 'youtube#captionListResponse' && items === undefined) return { status: 'processing' }
  if (!Array.isArray(items)) return { status: 'retry' }
  const { best, pending } = choose(items, videoId)
  if (!best) return { status: pending ? 'processing' : 'unavailable' }
  const track = endpoint + '/' + encodeURIComponent(best.id) + '?tfmt='
  const body = await get(track + 'vtt', captionsLimit).catch((error) => {
    // Only try the alternative representation for an explicit conversion
    // error. Never loop over tracks or retry permission or quota failures.
    if (error instanceof YtError && error.status === 400 && error.reason === 'couldNotConvert')
      return get(track + 'srt', captionsLimit)
    throw error
  })
  const cues = parseCaptions(body, best.snippet.trackKind === 'ASR')
  if (!cues.length) return { status: 'processing' }
  return { status: 'ready', title: event.title, cues }
}

export async function fetchReplay(
  client: YtClient,
  channelId: string,
  videoId: string,
  exclude?: ExcludeReplay,
): Promise<Replay> {
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout>
  const deadline = new Promise<Replay>((resolve) => {
    timeout = setTimeout(() => {
      controller.abort()
      resolve({ status: 'retry' })
    }, 45_000)
  })
  try {
    return await Promise.race([replay(client, channelId, videoId, controller.signal, exclude), deadline])
  } catch (error) {
    return { status: failure(error) }
  } finally {
    clearTimeout(timeout!)
  }
}
