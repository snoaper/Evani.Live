import { useEffect, useState } from 'react'
import { api } from '../util'

export function ShowWindowSetup({ pid, locked, visible }: { pid: string; locked: boolean; visible: boolean }) {
  const [url, setURL] = useState('')
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!visible || !api.segmentWindow) return
    let current = true
    const refresh = () =>
      void api
        .segmentWindow('status')
        .then((s) => {
          if (current) {
            setOpen(s.open)
            if (!s.open) setNote('')
          }
        })
        .catch(() => {})
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      current = false
      window.removeEventListener('focus', refresh)
    }
  }, [visible])
  if (!api.segmentWindow) return null
  const run = async (action: 'prepare' | 'preview' | 'show' | 'close') => {
    if (locked || pending) return
    setPending(true)
    setNote('')
    try {
      const result = await api.segmentWindow(action, action === 'preview' ? url.trim() : undefined)
      setOpen(result.open)
      if (result.error) return setNote(result.error)
      const live = await api.liveRefresh(pid)
      if (!result.open) return setNote('Show window closed.')
      if (!result.id || !live.sources.some((s) => s.id === result.id))
        return setNote('Check that the show window is visible in the screen picker.')
      setNote('Ready. In Director, choose + Allow beside Show window before using it on air.')
    } catch {
      setNote('Could not refresh the show window. Try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="lsu-card lsu-wide" aria-label="Show window">
      <h3>Show window</h3>
      <p className="lsu-hint small muted">
        Prepare one window for games and web links before going live. Previews are muted. Only open pages you trust.
      </p>
      <div className="lsu-row">
        <label className="lsu-label" htmlFor="evani-show-link">
          Optional link
        </label>
        <input
          id="evani-show-link"
          type="url"
          disabled={locked || pending}
          placeholder="https://"
          value={url}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setURL(e.target.value)
            setNote('')
          }}
        />
        <button
          type="button"
          className="primary"
          disabled={locked || pending || (!url.trim() && open)}
          onClick={() => void run(url.trim() ? 'preview' : 'prepare')}
        >
          {pending ? 'Working…' : url.trim() ? 'Preview link' : open ? 'Prepared' : 'Prepare window'}
        </button>
      </div>
      {open && (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" disabled={locked || pending} onClick={() => void run('show')}>
            Bring forward
          </button>
          <button type="button" disabled={locked || pending} onClick={() => void run('close')}>
            Close window
          </button>
        </div>
      )}
      {note && (
        <span className="small" role="status">
          {note}
        </span>
      )}
    </section>
  )
}
