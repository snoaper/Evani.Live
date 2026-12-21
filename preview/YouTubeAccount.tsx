import { useEffect, useState } from 'react'
import { youtubeHint } from '../src/renderer/src/components/StudioHome'
import type { useChannel } from './channel'

type Props = { account: ReturnType<typeof useChannel>; locked: boolean }

export function YouTubeAccount({ account, locked, open }: Props & { open: () => void }) {
  const { channel: yt, manage, busy, problem } = account
  const [confirm, setConfirm] = useState<string>()
  const status = yt?.connection
  useEffect(
    () => setConfirm(undefined),
    [status, yt?.accountRevision, yt?.channel, yt?.remembered, yt?.canReconnect, locked],
  )
  if (yt === undefined || status === 'checking') return <span role="status">Checking YouTube connection…</span>
  if (!yt) return <span role="alert">Local YouTube bridge unavailable</span>
  if (status === 'forgetting') return <span role="status">Disconnecting YouTube on this Mac…</span>

  const pending = yt.pending || status === 'authorizing'
  const canDisconnect =
    !locked &&
    !pending &&
    (status !== 'blocked' || yt.canReset) &&
    !!(yt.channel || yt.remembered || yt.canReconnect || yt.canReset || status === 'client_error')
  const accountId = yt.accountRevision ?? 'legacy'
  if (canDisconnect && confirm === accountId)
    return (
      <>
        <span role="status">
          Disconnect YouTube in all Evani Live windows on this Mac?
          {yt.canReset
            ? ' This removes the damaged Keychain item.'
            : yt.remembered
              ? ' This removes the saved sign-in.'
              : (yt.canReconnect || status === 'client_error') && ' This also forgets the Desktop client.'}
        </span>
        <button onClick={() => setConfirm(undefined)}>Cancel</button>
        <button
          disabled={busy}
          onClick={() => {
            setConfirm(undefined)
            void manage('disconnect')
          }}
        >
          Disconnect all windows
        </button>
      </>
    )

  const disabled = locked || busy
  const retry = status === 'blocked' || status === 'retrying'
  const reconnect = yt.canReconnect && status !== 'client_error'
  return (
    <>
      {pending ? (
        <>
          <span role="status">
            {yt.upgradingCaptions ? 'Allow replay captions on ' + yt.channel : 'Waiting for Google approval'}
          </span>{' '}
          {yt.authorize && (
            <a href={yt.authorize} target="_blank" rel="noopener noreferrer">
              Approve with Google
            </a>
          )}
          <button disabled={disabled} onClick={() => void manage(status ? 'cancel' : 'disconnect')}>
            Cancel
          </button>
        </>
      ) : retry ? (
        <>
          <span role="status">
            {yt.connectionNotice ||
              (status === 'retrying'
                ? 'Reconnecting to YouTube automatically…'
                : 'Cannot access the saved YouTube connection.')}
          </span>
          <button disabled={disabled} onClick={() => void manage('retry')}>
            Retry now
          </button>
        </>
      ) : yt.channel ? (
        <>
          <span role="status">
            YouTube · {yt.channel}
            {yt.remembered ? ' · Saved on this Mac' : yt.remembered === false ? ' · Session only' : ''}
          </span>
          {yt.remembered === false && yt.keychainAvailable && (
            <button disabled={disabled} onClick={() => void manage('retry')}>
              Retry save
            </button>
          )}
        </>
      ) : reconnect ? (
        <button disabled={disabled} onClick={() => void manage('reconnect')}>
          Reconnect YouTube
        </button>
      ) : (
        <button className="ev-connect-hint" title="Connect YouTube" disabled={disabled} onClick={open}>
          {status === 'client_error' ? 'Choose a new Desktop client' : youtubeHint}
        </button>
      )}
      {!retry && yt.connectionNotice && <span role="status"> · {yt.connectionNotice}</span>}
      {canDisconnect && (
        <button disabled={busy} onClick={() => setConfirm(accountId)}>
          Disconnect
        </button>
      )}
      {problem && <span role="alert"> · {problem}</span>}
    </>
  )
}

export function ConnectYouTube({ account, locked }: Props) {
  const { channel: yt, manage, busy } = account
  const [fileError, setFileError] = useState('')
  if (yt === undefined || yt?.connection === 'checking') return <p>Checking YouTube connection…</p>
  if (!yt) return <p>Local YouTube bridge unavailable.</p>
  if (yt.pending || yt.connection === 'authorizing') return <p>Use “Approve with Google” above to finish signing in.</p>
  if (yt.channel) return <p>Connected to {yt.channel}</p>
  if (yt.connection === 'retrying' || yt.connection === 'blocked' || yt.connection === 'forgetting')
    return <p>{yt.connectionNotice || 'Checking the saved YouTube connection…'}</p>
  const disabled = locked || busy
  const reconnect = yt.canReconnect && yt.connection !== 'client_error'
  return (
    <>
      <p>
        {yt.keychainAvailable
          ? 'Evani Live saves your Desktop client automatically in macOS Keychain when you continue. Approve once with Google to save your sign-in and reconnect all Evani Live windows under your Mac login.'
          : 'This connection lasts until you disconnect or restart the local server. Keychain saving is unavailable.'}
      </p>
      {reconnect ? (
        <button disabled={disabled} onClick={() => void manage('reconnect')}>
          Reconnect YouTube
        </button>
      ) : (
        <>
          <p>
            Use a Desktop app OAuth client with YouTube Data API v3 enabled. Enter credentials here only. Never paste
            them in chat.
          </p>
          <label>
            Desktop client JSON
            <input
              type="file"
              accept=".json"
              disabled={disabled}
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                setFileError('')
                try {
                  const client = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))?.installed
                  const client_id = client?.client_id ?? client?.clientId
                  const client_secret = client?.client_secret ?? client?.clientSecret
                  if (typeof client_id !== 'string' || typeof client_secret !== 'string') throw Error()
                  await manage('connect', { installed: { client_id, client_secret } })
                } catch {
                  setFileError('Select a valid Google Desktop OAuth JSON file.')
                }
              }}
            />
          </label>
          {fileError && <p role="alert">{fileError}</p>}
          <details>
            <summary>Use the Desktop client ID and secret instead</summary>
            <form
              autoComplete="off"
              method="post"
              onSubmit={(e) => {
                e.preventDefault()
                if (disabled) return
                const form = e.currentTarget
                const fields = new FormData(form)
                form.reset()
                setFileError('')
                void manage('connect', {
                  installed: { client_id: fields.get('client_id'), client_secret: fields.get('client_secret') },
                })
              }}
            >
              <label>
                Desktop client ID
                <input
                  type="password"
                  autoComplete="off"
                  name="client_id"
                  required
                  maxLength={240}
                  disabled={disabled}
                />
              </label>
              <label>
                Desktop client secret
                <input
                  type="password"
                  autoComplete="off"
                  name="client_secret"
                  required
                  maxLength={200}
                  disabled={disabled}
                />
              </label>
              <button disabled={disabled}>Continue to Google</button>
            </form>
          </details>
        </>
      )}
    </>
  )
}
