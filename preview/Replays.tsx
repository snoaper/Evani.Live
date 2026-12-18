import { memo, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { request } from './channel'
import type { ReplayDetail, ReplayItem, ReplayRequest, ReplayResponse } from './replayQueue'
import './replays.css'

interface Props {
  back: () => void
  channel: string
  allowed: boolean
  upgrade: () => void
  accountRevision: string
}

const icons = {
  back: 'M20 12H4m7-7-7 7 7 7',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  captions: 'M3 4h18v16H3zM7 11h3m4 0h3M7 15h10',
  open: 'M14 4h6v6M20 4 9 15M10 5H4v15h15v-6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
}
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  )
}

const idPattern = /^[a-zA-Z0-9_-]{11}$/
// Never forward a pasted URL, its tracking parameters, or a destination
// outside YouTube. The server verifies ownership of the extracted video.
export function replayId(input: string): string {
  const raw = input.trim()
  if (idPattern.test(raw)) return raw
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
    if (url.username || url.password || url.port) return ''
    const host = url.hostname.replace(/^www\./, '')
    const path = url.pathname.slice(1).replace(/\/$/, '')
    const [page, id] = path.split('/')
    let value = ''
    if (host === 'youtu.be') value = path
    if (host === 'studio.youtube.com' && page === 'video') value = id
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (path === 'watch' && url.searchParams.getAll('v').length === 1) value = url.searchParams.get('v')!
      if (['live', 'embed', 'shorts'].includes(page) && path === page + '/' + id) value = id
    }
    return idPattern.test(value) ? value : ''
  } catch {
    return ''
  }
}

const pair = (n: number) => String(n).padStart(2, '0')
const clock = (s: number) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60].map(pair).join(':')
const srtTime = (ms: number) => clock(ms / 1000) + ',' + String(ms % 1000).padStart(3, '0')
type Format = 'txt' | 'srt'
export function transcriptText(cues: ReplayDetail['cues'], format: Format) {
  return cues
    .map(({ start, end, text }, i) => {
      const line = text.trim().replace(/[\r\n]+/g, ' ')
      if (format === 'txt') return clock(start) + '  ' + line + '\r\n'
      const from = Math.round(start * 1000)
      const to = Math.max(from + 1, Math.round(end * 1000))
      return i + 1 + '\r\n' + srtTime(from) + ' --> ' + srtTime(to) + '\r\n' + line + '\r\n\r\n'
    })
    .join('')
}
const watch = (id: string, start?: number) =>
  'https://www.youtube.com/watch?v=' +
  encodeURIComponent(id) +
  (start === undefined ? '' : '&t=' + Math.floor(start) + 's')
const date = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const labels = {
  ready: 'Ready',
  processing: 'Waiting for captions',
  quota: 'Quota reached',
  unavailable: 'Unavailable',
  permission: 'Permission needed',
  retry: 'Retry pending',
}
const reasons = {
  processing:
    'Evani Live checks for YouTube captions automatically, one stream at a time. Some replays never get a caption track.',
  quota: 'The YouTube API quota has been reached.',
  unavailable: 'No downloadable captions were found. Check the replay in YouTube Studio.',
  permission: 'YouTube requires permission to download captions for this replay.',
  retry: 'The last request for captions did not finish.',
}
// The queue processes one stream at a time. A due time is an earliest
// start, not a promise that every item in the batch will run that minute.
const refreshMs = 15_000
function dueSoon(item: ReplayItem) {
  return item.nextCheckAt !== null && item.nextCheckAt <= Date.now() + refreshMs
}
export function replayLabel(item: ReplayItem) {
  return item.status === 'processing' && dueSoon(item) ? 'Caption check queued' : labels[item.status]
}
export function NextCheck({ item }: { item: ReplayItem }) {
  if (item.nextCheckAt === null || dueSoon(item)) return null
  return (
    <small>
      Check after · <time dateTime={new Date(item.nextCheckAt).toISOString()}>{date.format(item.nextCheckAt)}</time>
    </small>
  )
}

async function send(input: ReplayRequest, accountRevision: string): Promise<ReplayResponse> {
  try {
    return (await request('replays', { ...input, accountRevision })) as ReplayResponse
  } catch {
    return { error: 'Could not load replays. Check the connected channel and refresh.' }
  }
}

export const Replays = memo(function Replays(props: Props) {
  // A channel change must discard the previous channel's captions immediately.
  return <Library key={JSON.stringify([props.channel, props.accountRevision])} {...props} />
})

export function importSummary(imported: number, existing: number, excluded = 0) {
  if (!imported && !existing && !excluded) return 'No past streams found on this channel.'
  const counts =
    imported + ' added · ' + existing + ' already in Replays' + (excluded ? ' · ' + excluded + ' excluded.' : '.')
  return imported ? counts + ' Captions will be checked in the background.' : counts
}

function Library({ back, channel, allowed, upgrade, accountRevision }: Props) {
  const [items, setItems] = useState<ReplayItem[]>()
  const [selection, select] = useState('')
  const [detail, setDetail] = useState<ReplayDetail>()
  const [input, setInput] = useState('')
  const [working, setWorking] = useState<'import' | 'retry' | 'importAll' | 'autoImport'>()
  const [autoImport, setAutoImport] = useState(false)
  const [summary, setSummary] = useState('')
  const [reading, setReading] = useState(false)
  const [revision, setRevision] = useState(0)
  const [syncError, setSyncError] = useState('')
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const pane = useRef<HTMLElement>(null)
  const sorted = useMemo(() => items?.slice().sort((a, b) => b.createdAt - a.createdAt), [items])
  const selected = sorted?.find((item) => item.videoId === selection) ?? sorted?.[0]
  const videoId = selected?.videoId
  const ready = selected?.status === 'ready'
  const loaded = ready && detail?.videoId === videoId && detail?.status === 'ready' ? detail : undefined
  const refresh = () => setRevision((n) => n + 1)

  // Keep the open transcript in place when a history sync adds newer rows.
  useEffect(() => {
    if (videoId && selection !== videoId) select(videoId)
  }, [selection, videoId])

  useEffect(() => {
    if (!channel || working) return
    let stale = false,
      pending = false,
      timer = 0
    async function read() {
      if (pending || document.hidden) return
      pending = true
      window.clearTimeout(timer)
      setReading(true)
      const reply = await send({ action: 'list' }, accountRevision)
      if (stale) return
      setReading(false)
      pending = false
      if ('items' in reply) {
        setItems(reply.items)
        setAutoImport(!!reply.autoImport)
        setSyncError('')
        // The queue owns all YouTube retries. Only read its local status here.
        const pendingCaptions = reply.items.some((i) => i.nextCheckAt !== null || i.status === 'processing')
        if (allowed && (pendingCaptions || reply.autoImport))
          timer = window.setTimeout(read, pendingCaptions ? refreshMs : 60000)
      } else setSyncError('error' in reply ? reply.error : 'Refresh the studio to view replays.')
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => {
      stale = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [channel, accountRevision, allowed, working, revision])

  useEffect(() => {
    setLoadError('')
    if (!videoId || !ready || loaded) return
    let stale = false
    void send({ action: 'get', videoId }, accountRevision).then((reply) => {
      if (stale) return
      if ('item' in reply && reply.item.videoId === videoId && reply.item.status === 'ready') setDetail(reply.item)
      else setLoadError('error' in reply ? reply.error : 'The replay changed. Refresh to see the latest version.')
    })
    return () => {
      stale = true
    }
  }, [videoId, ready, loaded, accountRevision, revision])

  function choose(id: string) {
    setError('')
    select(id)
    if (window.innerWidth <= 760 || window.innerHeight <= 540)
      requestAnimationFrame(() => pane.current?.scrollIntoView({ block: 'start' }))
  }
  async function syncHistory(input: { action: 'importAll' } | { action: 'autoImport'; enabled: boolean }) {
    if (working || !allowed || !channel) return
    setWorking(input.action)
    setError('')
    setSummary('')
    const reply = await send(input, accountRevision)
    setWorking(undefined)
    if (!('items' in reply)) {
      setError('error' in reply ? reply.error : 'Could not confirm the import. Refresh before trying again.')
      return
    }
    setItems(reply.items)
    setAutoImport(!!reply.autoImport)
    if ('imported' in reply) setSummary(importSummary(reply.imported, reply.existing, reply.excluded))
    else setSummary(reply.autoImport ? 'Automatic channel checks are on.' : 'Automatic channel checks are off.')
  }
  async function enqueue(action: 'import' | 'retry', id: string) {
    if (working || !allowed || !channel) return
    if (!id) return setError('Enter a YouTube video link or an 11-character video ID.')
    setWorking(action)
    setError('')
    setSummary('')
    const reply = await send({ action, videoId: id }, accountRevision)
    setWorking(undefined)
    if (!('item' in reply) || reply.item.videoId !== id) {
      setError('error' in reply ? reply.error : 'Could not confirm the replay. Refresh before trying again.')
      return
    }
    const { cues, ideas, ...summary } = reply.item
    setItems((old) => [summary, ...(old ?? []).filter((i) => i.videoId !== id)])
    setDetail(reply.item)
    if (action === 'import') setInput('')
    choose(id)
  }

  return (
    <main className="ev-replays" aria-label="Stream replays">
      <header className="rp-top">
        <button onClick={back}>
          <Icon name="back" />
          Studio
        </button>
        <h1>Replays</h1>
        <span>{channel ? 'YouTube · ' + channel : 'YouTube disconnected'}</span>
        {channel && (
          <button
            disabled={reading || !!working}
            onClick={refresh}
            title="Refresh replays"
            aria-label="Refresh replays"
          >
            <Icon name="refresh" />
          </button>
        )}
      </header>
      {!channel ? (
        <div className="rp-empty">
          <Icon name="captions" />
          <h2>Connect YouTube to view your replays</h2>
          <p>Return to the studio and ask Codex to connect your channel.</p>
        </div>
      ) : (
        <>
          {!allowed && (
            <div className="rp-permission">
              <span>Allow YouTube caption access to save new transcripts. You can still read saved replays.</span>
              <button className="rp-primary" onClick={upgrade}>
                Allow captions
              </button>
            </div>
          )}
          {syncError && (
            <p className="rp-error" role="alert">
              {syncError}
            </p>
          )}
          <div className="rp-body">
            <aside className="rp-library" aria-label="Your streams">
              <header className="rp-library-head">
                <div>
                  <h2>Your streams{items?.length ? ' · ' + items.length : ''}</h2>
                  {!!items?.length && (
                    <small>
                      {items.filter((i) => i.status === 'ready').length} of {items.length} transcripts ready
                    </small>
                  )}
                </div>
                {allowed && (
                  <button
                    type="button"
                    className="rp-primary"
                    disabled={!!working}
                    title="Import past streams, skip existing replays and turn on automatic channel checks"
                    onClick={() => void syncHistory({ action: 'importAll' })}
                  >
                    {working === 'importAll' ? 'Checking…' : 'Import all'}
                  </button>
                )}
              </header>
              {allowed && (
                <label
                  className="rp-auto"
                  title="While the studio is running and off air, Evani Live checks this channel every 30 minutes for completed streams, including those started with other encoders."
                >
                  <input
                    type="checkbox"
                    checked={autoImport}
                    disabled={!items || !!working}
                    onChange={(e) => void syncHistory({ action: 'autoImport', enabled: e.currentTarget.checked })}
                  />
                  Auto-import channel streams
                </label>
              )}
              {allowed && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void enqueue('import', replayId(input))
                  }}
                >
                  <input
                    aria-label="YouTube link or video ID"
                    placeholder="YouTube link or video ID"
                    value={input}
                    disabled={!!working}
                    autoComplete="off"
                    onChange={(e) => {
                      setInput(e.target.value)
                      setError('')
                    }}
                  />
                  <button disabled={!!working || !input.trim()}>{working === 'import' ? 'Adding…' : 'Import'}</button>
                </form>
              )}
              {(working === 'importAll' || summary) && (
                <small className="rp-summary" role="status">
                  {working === 'importAll' ? 'Finding past streams and skipping existing replays…' : summary}
                </small>
              )}
              {error && (
                <p role="alert" className="rp-error">
                  {error}
                </p>
              )}
              <div className="rp-items">
                {sorted?.map((item) => (
                  <button
                    key={item.videoId}
                    className="rp-item"
                    onClick={() => choose(item.videoId)}
                    disabled={working === 'import' || working === 'retry'}
                    aria-pressed={item.videoId === videoId}
                  >
                    <strong>{item.title || item.videoId}</strong>
                    <small>{date.format(item.createdAt)}</small>
                    <span data-state={item.status}>{replayLabel(item)}</span>
                    {allowed && <NextCheck item={item} />}
                  </button>
                ))}
              </div>
              <small>
                Saved on this Mac in{' '}
                <span title="~/Library/Application Support/Evani Live/Replays/">Evani Live / Replays</span>
              </small>
            </aside>
            <section ref={pane} className="rp-pane" aria-label="Selected replay">
              {!selected ? (
                <div className="rp-empty">
                  <Icon name="captions" />
                  <h2>{!items ? (syncError ? 'Replays unavailable' : 'Loading replays…') : 'No replays yet'}</h2>
                  {items && (
                    <p>
                      {allowed
                        ? 'After each stream, Evani Live checks YouTube for captions and saves a transcript here. To start now, import a past replay from this channel.'
                        : 'Allow caption access to collect transcripts and timestamped Shorts ideas after each stream.'}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <header className="rp-title">
                    <div>
                      <small>{date.format(selected.createdAt)}</small>
                      <h2>{selected.title || selected.videoId}</h2>
                    </div>
                    <a href={watch(selected.videoId)} target="_blank" rel="noopener noreferrer">
                      Watch replay <Icon name="open" />
                    </a>
                  </header>
                  {selected.status !== 'ready' ? (
                    <div className="rp-empty">
                      <Icon name="captions" />
                      <h3>{replayLabel(selected)}</h3>
                      <p>{reasons[selected.status]}</p>
                      {allowed && <NextCheck item={selected} />}
                      <button disabled={!allowed || !!working} onClick={() => void enqueue('retry', selected.videoId)}>
                        {working === 'retry' ? 'Checking…' : 'Try again'}
                      </button>
                    </div>
                  ) : loaded ? (
                    <ReplayReader key={loaded.videoId} detail={loaded} />
                  ) : (
                    <div className="rp-empty" role="status">
                      {loadError || 'Loading transcript…'}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        </>
      )}
    </main>
  )
}

const tabs = ['Transcript', 'Shorts ideas']
export const ReplayReader = memo(function ReplayReader({ detail }: { detail: ReplayDetail }) {
  const id = useId()
  const [tab, setTab] = useState(0)
  return (
    <>
      <div role="tablist" aria-label="Replay tools" className="rp-tabs">
        {tabs.map((name, i) => (
          <button
            key={name}
            id={id + i}
            role="tab"
            aria-selected={tab === i}
            aria-controls={id + 'panel' + i}
            tabIndex={i === tab ? 0 : -1}
            onClick={() => setTab(i)}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i
              setTab(next)
              document.getElementById(id + next)?.focus()
            }}
          >
            {name}
            {i === 1 && <span>{detail.ideas.length}</span>}
          </button>
        ))}
      </div>
      <div className="rp-panel" role="tabpanel" id={id + 'panel0'} aria-labelledby={id + 0} hidden={tab !== 0}>
        <Transcript detail={detail} />
      </div>
      <div className="rp-panel" role="tabpanel" id={id + 'panel1'} aria-labelledby={id + 1} hidden={tab !== 1}>
        <Ideas detail={detail} />
      </div>
    </>
  )
})

function Ideas({ detail }: { detail: ReplayDetail }) {
  if (!detail.ideas.length)
    return (
      <div className="rp-empty">
        <h3>No Shorts ideas for this replay</h3>
        <p>Search the transcript for a moment you’d like to use.</p>
      </div>
    )
  return (
    <div className="rp-scroll">
      <p className="rp-muted">Open a timestamp to watch the moment on YouTube. Nothing is published here.</p>
      {detail.ideas.map((idea) => (
        <article className="rp-idea" key={idea.start}>
          <div>
            <a href={watch(detail.videoId, idea.start)} target="_blank" rel="noopener noreferrer">
              {clock(idea.start)} – {clock(idea.end)} <Icon name="open" />
            </a>
            <small>{Math.round(idea.end - idea.start)} seconds</small>
          </div>
          <h3>{idea.title}</h3>
          <p>{idea.text}</p>
        </article>
      ))}
    </div>
  )
}

function Transcript({ detail }: { detail: ReplayDetail }) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(100)
  const [notice, setNotice] = useState('')
  const [fallback, setFallback] = useState('')
  const needle = useDeferredValue(query.trim().toLowerCase())
  const matches = useMemo(
    () => (needle ? detail.cues.filter((cue) => cue.text.toLowerCase().includes(needle)) : detail.cues),
    [detail, needle],
  )

  async function copy() {
    const text = transcriptText(detail.cues, 'txt')
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Full transcript copied.')
      setFallback('')
    } catch {
      setFallback(text)
      setNotice('Select the transcript below and copy it manually.')
    }
  }
  function download(format: Format) {
    setFallback('')
    const type = format === 'srt' ? 'application/x-subrip' : 'text/plain'
    try {
      const file = new Blob([transcriptText(detail.cues, format)], { type: type + ';charset=utf-8' })
      const link = document.createElement('a')
      link.download = 'Evani-' + detail.videoId + '.' + format
      link.href = URL.createObjectURL(file)
      document.body.append(link)
      try {
        link.click()
        setNotice('Download requested for ' + link.download)
      } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      }
    } catch {
      setNotice('Download unavailable. Copy the full transcript instead.')
    }
  }
  return (
    <>
      <div className="rp-tools">
        <label>
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search transcript"
            placeholder="Search transcript"
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value)
              setLimit(100)
            }}
          />
        </label>
        <button onClick={() => void copy()} aria-label="Copy full transcript">
          Copy
        </button>
        <button onClick={() => download('txt')} aria-label="Download full transcript as .txt">
          <Icon name="download" />
          .txt
        </button>
        <button onClick={() => download('srt')} aria-label="Download captions as .srt">
          <Icon name="download" />
          .srt
        </button>
      </div>
      {notice && <small role="status">{notice}</small>}
      {fallback && (
        <textarea
          readOnly
          aria-label="Full transcript"
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          value={fallback}
        />
      )}
      {needle && (
        <small role="status">
          {matches.length} of {detail.cues.length} captions · Copy and downloads include the full transcript.
        </small>
      )}
      <div className="rp-scroll" key={needle}>
        {!matches.length && <p className="rp-muted">No matching captions. Try a different phrase.</p>}
        {matches.slice(0, limit).map((cue, i) => {
          const at = needle ? cue.text.toLowerCase().indexOf(needle) : -1
          return (
            <div className="rp-cue" key={i}>
              <a
                href={watch(detail.videoId, cue.start)}
                target="_blank"
                rel="noopener noreferrer"
                title="Watch from this moment on YouTube"
              >
                {clock(cue.start)}
              </a>
              <p>
                {at < 0 ? (
                  cue.text
                ) : (
                  <>
                    {cue.text.slice(0, at)}
                    <mark>{cue.text.slice(at, at + needle.length)}</mark>
                    {cue.text.slice(at + needle.length)}
                  </>
                )}
              </p>
            </div>
          )
        })}
        {matches.length > limit && (
          <button className="rp-more" onClick={() => setLimit((n) => n + 100)}>
            Show more captions
          </button>
        )}
      </div>
    </>
  )
}
