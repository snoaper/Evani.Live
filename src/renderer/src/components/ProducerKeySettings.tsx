import { useEffect, useRef, useState } from 'react'
import './producerKeySettings.css'

type Status = { configured: boolean; saved: boolean; error?: string }
export type KeyRequest = (action: 'status' | 'save' | 'remove', value?: string) => Promise<Status>

// Only the host can read a stored key. Even a replacement starts with an
// empty field. Keep pasted input out of React state, drafts and templates.
export function ProducerKeySettings({ request, locked }: { request: KeyRequest; locked: boolean }) {
  const [status, setStatus] = useState<Status>()
  const [edit, setEdit] = useState<'save' | 'remove'>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let active = true
    Promise.resolve()
      .then(() => request('status'))
      .then(
        (result) => {
          if (active) setStatus(result)
        },
        () => {
          if (active) setMessage('Could not check the key. Reopen Settings to retry.')
        },
      )
    return () => {
      active = false
    }
  }, [request])
  useEffect(() => {
    if (locked) setEdit(undefined)
  }, [locked])
  async function change() {
    if (!edit || busy || locked) return
    const input = field.current
    const value = input?.value.trim()
    if (input) input.value = ''
    setMessage('')
    setBusy(true)
    try {
      const result = await request(edit, value)
      setStatus(result)
      if (result.error) return
      setMessage(edit === 'save' ? 'Saved on this computer.' : 'Saved key removed.')
      setEdit(undefined)
      window.dispatchEvent(new Event('evani-key-changed'))
    } catch {
      setMessage('Could not confirm the change. Reopen Settings to check.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="ev-key" aria-label="OpenAI API key">
      <div className="ek-head">
        <strong>OpenAI API key</strong>
        <span data-ok={!!status?.configured}>
          {status ? (status.configured ? 'Configured' : 'Not set') : message ? 'Unavailable' : 'Checking…'}
        </span>
      </div>
      {status && !locked && !edit && (
        <div className="ek-actions">
          <button
            type="button"
            onClick={() => {
              setMessage('')
              setEdit('save')
            }}
          >
            {status.configured ? 'Change key' : 'Add key'}
          </button>
          {status.saved && (
            <button
              type="button"
              onClick={() => {
                setMessage('')
                setEdit('remove')
              }}
            >
              Remove
            </button>
          )}
        </div>
      )}
      {status && !locked && edit && (
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            void change()
          }}
        >
          {edit === 'save' ? (
            <input
              ref={field}
              aria-label="New OpenAI API key"
              placeholder="Paste your API key"
              type="password"
              autoFocus
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="none"
              disabled={busy}
              required
            />
          ) : (
            <p>Remove the saved key from this computer? Any key configured outside Settings will still work.</p>
          )}
          <div className="ek-actions">
            <button type="submit" className="ek-save" disabled={busy}>
              {busy ? 'Working…' : edit === 'save' ? 'Save key' : 'Remove saved key'}
            </button>
            <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {status && (
        <small>
          {locked
            ? 'You can change this key off air.'
            : status.configured && !status.saved && !edit
              ? 'Producer uses the key already configured on this computer.'
              : 'Used by Producer on this computer. Saved separately from templates.'}
        </small>
      )}
      {(message || status?.error) && <small role="status">{message || status?.error}</small>}
    </section>
  )
}
