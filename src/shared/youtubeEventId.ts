const videoId = /^[a-zA-Z0-9_-]{11}$/

// Extract a single video ID locally. Never open the pasted address or pass its
// query string, account details or a stream key on to the studio.
export function youtubeEventId(raw: string): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return
  const text = raw.trim()
  if (videoId.test(text)) return text
  if (!text || /[\s\\]/.test(text)) return
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text)
  } catch {
    return
  }
  if (url.username || url.password || url.port) return
  const { hostname, pathname, searchParams } = url
  const ids = searchParams.getAll('v')
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(hostname) && /^\/watch\/?$/.test(pathname))
    return ids.length === 1 && videoId.test(ids[0]) ? ids[0] : undefined
  if (ids.length) return
  if (hostname === 'studio.youtube.com')
    return /^\/video\/([\w-]{11})(?:\/(?:livestreaming|edit))?\/?$/.exec(pathname)?.[1]
  if (hostname === 'youtu.be') return /^\/([\w-]{11})\/?$/.exec(pathname)?.[1]
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(hostname))
    return /^\/live\/([\w-]{11})\/?$/.exec(pathname)?.[1]
}
