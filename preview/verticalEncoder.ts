import { spawn } from 'node:child_process'
import * as yt from '../src/main/youtubeLiveCore'
import { encoderArgs, observeEncoder } from './encoder'
import type { Rate } from './output'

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
        !['ready', 'inactive'].includes(raw.status?.streamStatus) ||
        (health?.status != null && health.status !== 'noData') ||
        (health?.configurationIssues != null && health.configurationIssues.length !== 0)
      )
        continue
      const label = typeof raw.snippet.title === 'string' ? raw.snippet.title.trim() : ''
      const title = label.includes(key) || /rtmps?:/i.test(label) ? '' : label.slice(0, 100)
      streams.push({ id, title: title || 'Untitled encoder', ingestUrl })
    }
    const next = data.nextPageToken
    if (next === undefined || next === '') return streams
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

// The portrait encoder has its own lifecycle, input and progress clock.
// Never forward diagnostics (they can contain the stream key) to the page.
export function startVerticalEncoder(
  encoder: string,
  url: string,
  options: { height: number; mp4?: boolean; rate?: Rate },
  failed: (issue: string) => void,
) {
  const proc = spawn(encoder, encoderArgs(options.height, url, options.mp4 === true, options.rate), {
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  let lastAdvance = Date.now()
  let stopped = false
  function stop(issue = '') {
    if (stopped) return
    stopped = true
    proc.stdin.end()
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 3000).unref()
    if (issue) failed(issue)
  }
  const fail = () => stop('Vertical encoder stopped. Check the vertical key in YouTube Studio.')
  observeEncoder(
    proc,
    () => {},
    fail,
    undefined,
    () => {
      lastAdvance = Date.now()
    },
  )
  return {
    stop,
    check(now: number) {
      if (now - lastAdvance > 15000) stop('Vertical encoder stalled. Check YouTube Studio.')
    },
    async write(chunk: Buffer) {
      if (stopped) throw Error()
      try {
        await new Promise<void>((resolve, reject) =>
          proc.stdin.write(chunk, (error) => (error ? reject(error) : resolve())),
        )
      } catch {
        fail()
        throw Error()
      }
    },
  }
}
