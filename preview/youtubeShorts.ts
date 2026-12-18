import { YT_API, YT_UPLOAD, type YtClient } from '../src/main/youtubeLiveCore'
import { reviewedListing } from '../src/shared/liveSeo'

interface ShortMetadata {
  title: string
  description: string
  tags: string[]
  madeForKids: boolean
  start: string
}

export class ShortUploadError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message)
  }
}

const uncertain = 'Check YouTube Studio before uploading again. The Short may already be scheduled.'
const media = 'video/mp4'
const endpoint = YT_UPLOAD + '/videos'

function publicationTime(value: string) {
  const ms = Date.parse(value)
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(
      value,
    ) ||
    !Number.isFinite(ms) ||
    new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== value.slice(0, 10) ||
    ms <= Date.now() ||
    ms % 1000
  )
    throw new ShortUploadError('Choose a future release time with a time zone and whole seconds.')
  return new Date(ms).toISOString()
}

// The session URL is a capability. Never follow redirects, forward credentials
// to arbitrary Location values, or include session IDs in errors.
function sessionUrl(value: string | null) {
  const url = new URL(value ?? '')
  if (
    !['https://www.googleapis.com', 'https://youtube.googleapis.com'].includes(url.origin) ||
    url.pathname !== '/upload/youtube/v3/videos' ||
    url.username ||
    url.password ||
    url.hash ||
    !url.searchParams.get('upload_id')
  )
    throw new ShortUploadError('YouTube did not return a valid upload session.')
  return url.href
}

// One resumable session and a single media PUT. Never restart an interrupted
// write. The scheduler records the returned ID before any follow-up reads.
export async function uploadShort(
  client: YtClient,
  channelId: string,
  data: ShortMetadata,
  bytes: Uint8Array,
  current: () => void,
  onUploaded: (id: string) => void,
): Promise<{ id: string; start: string }> {
  if (!client.token || client.apiKey || !/^[\w-]{1,128}$/.test(channelId))
    throw new ShortUploadError('Connect your YouTube channel to schedule a Short.')
  const listing = reviewedListing(data)
  if (!listing || typeof data.madeForKids !== 'boolean')
    throw new ShortUploadError('Check the title, description, tags and audience.')
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp')
    throw new ShortUploadError('Choose a prepared MP4 Short.')
  const start = publicationTime(data.start)
  const audience = data.madeForKids
  const send = client.fetch ?? fetch
  let submitted = false
  try {
    current()
    const token = await client.token()
    current()
    if (!token) throw new ShortUploadError('Reconnect YouTube before scheduling.')
    const auth = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    const read = async (url: string) => {
      current()
      const response = await send(url, {
        method: 'GET',
        headers: auth,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      })
      if (!response.ok) throw Error()
      const { items } = await response.json()
      if (!Array.isArray(items) || items.length !== 1) throw Error()
      current()
      return items[0]
    }
    const channel = await read(YT_API + '/channels?part=id&mine=true')
    if (channel?.id !== channelId) throw new ShortUploadError('Refresh Schedules to check the connected channel.')
    const query = new URLSearchParams({ uploadType: 'resumable', part: 'snippet,status', notifySubscribers: 'false' })
    publicationTime(start)
    const begin = await send(endpoint + '?' + query, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        ...auth,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': media,
        'X-Upload-Content-Length': String(bytes.byteLength),
      },
      body: JSON.stringify({
        snippet: { ...listing, categoryId: '20' },
        status: { privacyStatus: 'private', publishAt: start, selfDeclaredMadeForKids: audience },
      }),
    })
    await begin.body?.cancel()
    if (!begin.ok)
      throw new ShortUploadError('YouTube refused the upload session. Check channel permissions and upload limits.')
    const session = sessionUrl(begin.headers.get('Location'))
    current()
    // A publishAt in the past would publish immediately. Leave headroom for
    // YouTube to finish the request, even if the transfer is unusually slow.
    const timeout = Math.min(300000, Date.parse(start) - Date.now() - 30000)
    if (timeout <= 0) throw new ShortUploadError('Choose a later time to allow for uploading.')
    submitted = true
    const receipt = await send(session, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: { ...auth, 'Content-Type': media, 'Content-Length': String(bytes.byteLength) },
      body: bytes as BodyInit,
    })
    if (!receipt.ok) throw Error()
    const { id } = await receipt.json()
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) throw Error()
    await onUploaded(id)
    const saved = await read(YT_API + '/videos?part=snippet,status&id=' + id)
    const status = saved?.status
    if (saved?.id !== id || saved.snippet?.channelId !== channelId || !status) throw Error()
    if (!['uploaded', 'processed'].includes(status.uploadStatus))
      throw new ShortUploadError(
        'YouTube did not accept the Short for processing. Check the existing upload in YouTube Studio.',
        true,
      )
    if (status.privacyStatus === 'private' && !status.publishAt)
      throw new ShortUploadError(
        'YouTube kept the Short private without a release time. Check upload restrictions in YouTube Studio before retrying.',
        true,
      )
    if (
      status.privacyStatus !== 'private' ||
      status.selfDeclaredMadeForKids !== audience ||
      (typeof status.madeForKids === 'boolean' && status.madeForKids !== audience) ||
      typeof status.publishAt !== 'string' ||
      Date.parse(status.publishAt) !== Date.parse(start) ||
      Date.parse(start) <= Date.now()
    )
      throw Error()
    return { id, start }
  } catch (e) {
    if (e instanceof ShortUploadError && (!submitted || e.uncertain)) throw e
    throw new ShortUploadError(
      submitted ? uncertain : 'Could not start the Short upload. Check the connected YouTube channel.',
      submitted,
    )
  }
}
