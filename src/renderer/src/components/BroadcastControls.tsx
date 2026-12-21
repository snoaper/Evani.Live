import { useEffect, useRef, useState } from 'react'
import { openingPoll } from '../../../shared/openingPoll'

export function OpeningPoll({
  checked,
  kids,
  busy,
  onChange,
}: {
  checked: boolean
  kids: boolean
  busy?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label
      className="ev-opening-poll"
      title={kids ? 'Live chat is unavailable for this audience.' : openingPoll.options.join(' · ')}
    >
      <input
        type="checkbox"
        checked={!kids && checked}
        disabled={kids || busy}
        aria-label="Start stream with poll"
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>
        Start stream with poll
        <small>{kids ? 'Made for kids turns off live chat and polls.' : openingPoll.question}</small>
      </span>
    </label>
  )
}

export function WatchLink({ url, open }: { url: string; open?: () => void }) {
  const [copy, setCopy] = useState('Copy link')
  const timer = useRef(0)
  useEffect(() => {
    setCopy('Copy link')
    return () => clearTimeout(timer.current)
  }, [url])
  if (!/^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]+$/.test(url)) return null
  const label = (
    <>
      <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden="true">
        <rect width="22" height="16" rx="5" fill="#ff1939" />
        <path d="M9 4.5L15 8 9 11.5Z" fill="white" />
      </svg>
      Watch on YouTube <span aria-hidden="true">↗</span>
    </>
  )
  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(url)
      setCopy('Copied!')
    } catch {
      setCopy('Copy manually')
    }
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopy('Copy link'), 4000)
  }
  return (
    <div className="ev-watch" role="group" aria-label="Live YouTube link">
      {open ? (
        <button onClick={open} title={url}>
          {label}
        </button>
      ) : (
        <a href={url} target="_blank" rel="noopener noreferrer" title={url}>
          {label}
        </a>
      )}
      {copy === 'Copy manually' ? (
        <input
          readOnly
          aria-label="YouTube watch URL"
          autoFocus
          value={url}
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : (
        <button className="ev-copy" aria-live="polite" onClick={() => void copyUrl()}>
          {copy}
        </button>
      )}
    </div>
  )
}
