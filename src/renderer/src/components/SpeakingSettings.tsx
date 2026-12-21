import { useEffect, useRef, useState } from 'react'
import {
  cleanSpeakingProfile,
  notesLimit,
  type ProfileRequest,
  type SpeakingRequest,
  type SpeakingProfile,
} from '../../../shared/speakingProfile'
import './speakingSettings.css'

type Props = { request: ProfileRequest; locked: boolean; mac?: boolean; revision?: string; channel?: string }

export function SpeakingSettings(props: Props) {
  return <Editor key={props.revision || 'local'} {...props} />
}
function Editor({ request, locked, mac, revision, channel }: Props) {
  const [saved, setSaved] = useState<SpeakingProfile>()
  const [style, setStyle] = useState<SpeakingProfile['style']>()
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [confirm, ask] = useState(false)
  const [open, show] = useState(false)
  const seq = useRef(0)
  const needsChannel = mac && (!revision || !channel)
  const disabled = !!busy || !!needsChannel || locked
  const examples = style
    ? [...style.leadIns.slice(0, 2), ...style.transitions.slice(0, 2), ...style.phrasing.slice(0, 2)]
    : []
  const changed = notes.trim() !== (saved?.notes ?? '') || style !== saved?.style
  async function act(action: SpeakingRequest['action']) {
    const token = ++seq.current
    setBusy(action)
    setStatus('')
    ask(false)
    try {
      const data = await request({
        action,
        revision,
        ...(action === 'save' && { style, notes }),
        ...(action === 'build' && { notes }),
      })
      if (token !== seq.current || data.cancelled) return
      if (data.error) {
        setStatus(data.error)
        return
      }
      setStyle(data.profile?.style)
      if (action === 'build') {
        setStatus('Review the style below and save it when ready.')
        return
      }
      setSaved(data.profile)
      setNotes(data.profile?.notes || '')
      if (action === 'save') setStatus('Saved. Choose Speak like me when editing a script.')
      if (action === 'remove') setStatus('Profile removed. Your transcripts are unchanged.')
    } catch {
      if (token === seq.current) setStatus('Could not open this profile. Reopen Settings to retry.')
    } finally {
      if (token === seq.current) setBusy('')
    }
  }
  useEffect(() => {
    if (!needsChannel) void act('status')
    return () => {
      ++seq.current
    }
  }, [needsChannel])
  return (
    <section className="ev-speak" aria-label="Speaking profile">
      <button type="button" className="esp-title" aria-expanded={open} onClick={() => show(!open)}>
        <strong>Speak like me</strong>
        <span>
          {saved?.style
            ? saved.style.streams + (saved.style.streams === 1 ? ' stream' : ' streams')
            : saved
              ? 'Saved'
              : 'Set up'}{' '}
          {open ? '⌃' : '⌄'}
        </span>
      </button>
      {open &&
        (needsChannel ? (
          <p>Connect YouTube to save a profile for your channel.</p>
        ) : (
          <div className="esp-body">
            <p>
              {mac
                ? 'Learn from saved replays for ' + channel + '.'
                : 'Choose past stream transcripts in TXT, SRT or VTT format.'}{' '}
              Analysis stays on this computer.
            </p>
            <button type="button" disabled={disabled} onClick={() => void act('build')}>
              {busy === 'build' ? 'Analyzing…' : mac ? 'Build from replays' : 'Choose transcripts'}
            </button>
            {style && (
              <div className="esp-style">
                <strong>
                  {style.streams} {style.streams === 1 ? 'stream' : 'streams'}
                  {style.sentenceWords ? ' · About ' + style.sentenceWords + ' words per sentence' : ''}
                </strong>
                {!!examples.length && (
                  <p>
                    Common phrases include{' '}
                    {[...new Set(examples)]
                      .slice(0, 4)
                      .map((s) => '“' + s + '”')
                      .join(', ')}
                    .
                  </p>
                )}
              </div>
            )}
            <label>
              Your speaking style
              <textarea
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value)
                  ask(false)
                  setStatus('')
                }}
                disabled={disabled}
                maxLength={notesLimit}
                rows={6}
                spellCheck={false}
                placeholder="How do you open a show? What words would you never use?"
              />
            </label>
            <p>Try asking Codex “Set up my Evani Live speaking profile.” Reopen Settings to see the saved guide.</p>
            {confirm ? (
              <>
                <p>Remove this speaking profile? Saved replays stay on this computer.</p>
                <div>
                  <button type="button" disabled={disabled} onClick={() => void act('remove')}>
                    Remove profile
                  </button>{' '}
                  <button type="button" onClick={() => ask(false)}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <div>
                <button
                  type="button"
                  className="esp-primary"
                  disabled={disabled || !changed || !cleanSpeakingProfile({ notes, style })}
                  onClick={() => void act('save')}
                >
                  Save profile
                </button>
                {saved && (
                  <button type="button" disabled={disabled} onClick={() => ask(true)}>
                    Remove
                  </button>
                )}
              </div>
            )}
            {changed && notes.trim() && !cleanSpeakingProfile({ notes, style }) && (
              <p>Remove secrets or unsupported control characters.</p>
            )}
            {(status || locked) && <p role="status">{locked ? 'Edit your profile off air.' : status}</p>}
          </div>
        ))}
    </section>
  )
}
