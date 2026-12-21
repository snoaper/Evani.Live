import { studioHeaders } from './windowId'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { IntroClip } from './introStore'
import { IntroTemplates } from '../src/renderer/src/components/IntroTemplates'
import type { IntroTemplate, IntroTemplateAction } from '../src/shared/introTemplates'
import { inspectIntro, introFormatError, introTime, introUrl, loadIntro } from './introPlayback'
import './introVideo.css'

const supported: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mov: 'video/quicktime',
}

class IntroError extends Error {}

type IntroState = { clip: IntroClip | null; templates?: IntroTemplate[] }

async function introRequest(action: 'state' | 'save' | 'config' | 'remove' | 'template', body?: BodyInit, headers = {}) {
  const result = await fetch('/intro/' + action, {
    method: 'POST',
    headers: { ...studioHeaders, ...headers },
    body: body ?? '{}',
    signal: action === 'save' ? undefined : AbortSignal.timeout(6000),
  })
  if (action === 'template' && result.status === 404) throw new IntroError('Video unavailable. Pick the original file again.')
  if (action === 'template' && result.status === 400) throw new IntroError('Choose a different template name.')
  if (result.status === 409) throw new IntroError('Intro changed in another window. Check the saved clip.')
  if (result.status === 423) throw new IntroError('Finish the stream or the other edit first.')
  if (result.status === 415) throw new IntroError(introFormatError)
  if (result.status === 507) throw new IntroError('Not enough space on this Mac to save the intro.')
  if (!result.ok) throw Error()
  const data = await result.json()
  if (!Object.hasOwn(data, 'clip')) throw Error()
  return data as IntroState
}

async function saveVideo(file: File, previous?: string) {
  const type = supported[file.name.split('.').pop()?.toLowerCase() ?? '']
  if (!type || !file.size) throw new IntroError(introFormatError)
  const duration = await inspectIntro(file).catch(() => {
    throw new IntroError(introFormatError)
  })
  return introRequest('save', file, {
    'Content-Type': type,
    'X-Evani-Previous': previous ?? 'none',
    'X-Evani-Name': encodeURIComponent(file.name),
    'X-Evani-Duration': String(duration),
  })
}

// Store only public metadata in the renderer. The file stays in the studio's
// private media directory even if the original moves or the browser closes.
export function useIntroLibrary(locked: boolean) {
  const [state, setState] = useState<IntroState>()
  const clip = state?.clip
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const version = useRef(0)
  const editing = useRef(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const refresh = useCallback(async () => {
    if (editing.current) return
    const request = ++version.current
    try {
      const current = await introRequest('state')
      if (request === version.current) {
        setState(current)
        setProblem((old) => (old === 'Cannot read the saved intro.' ? '' : old))
      }
    } catch {
      if (request === version.current) setProblem('Cannot read the saved intro.')
    }
  }, [])

  useEffect(() => {
    if (locked) return
    const wake = () => {
      if (!document.hidden) void refresh()
    }
    try {
      channel.current = new BroadcastChannel('evani-intro')
      channel.current.onmessage = wake
    } catch {
      // A detached window with separate browser storage also checks on focus.
    }
    void refresh()
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      ++version.current
      channel.current?.close()
      channel.current = null
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [locked, refresh])

  async function edit(message: string, commit: () => Promise<IntroState>) {
    if (locked || editing.current || !state) return false
    ++version.current
    editing.current = true
    setBusy(message)
    setProblem('')
    try {
      setState(await commit())
      channel.current?.postMessage('updated')
      return true
    } catch (error) {
      setProblem(error instanceof IntroError ? error.message : 'Could not save this intro. Check the local studio.')
      editing.current = false
      void refresh()
      return false
    } finally {
      editing.current = false
      setBusy('')
    }
  }
  return {
    clip,
    templates: state?.templates,
    template: (action: IntroTemplateAction) =>
      edit('Updating templates…', () => introRequest('template', JSON.stringify({ ...action, id: clip?.id ?? 'none' }))),
    busy,
    problem,
    refresh,
    choose: (file: File) => edit('Saving video…', () => saveVideo(file, clip?.id)),
    toggle: () =>
      edit('Saving…', () => introRequest('config', JSON.stringify({ id: clip?.id, enabled: !clip?.enabled }))),
    remove: () => edit('Removing…', () => introRequest('remove', JSON.stringify({ id: clip?.id }))),
  }
}

type Library = ReturnType<typeof useIntroLibrary>

export function IntroVideo({
  library,
  locked,
  preview,
  stop,
  previewing,
}: {
  library: Library
  locked: boolean
  preview: (video: HTMLVideoElement) => void
  stop: () => void
  previewing: boolean
}) {
  const { clip, problem, busy } = library
  const picker = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const disabled = locked || !!busy || loading
  useEffect(() => {
    setConfirm(false)
    setPreviewError('')
    setLoading(false)
    return () => pending.current?.abort()
  }, [clip?.id, locked])

  async function play() {
    if (previewing) return stop()
    if (!clip || disabled) return
    const cancel = (pending.current = new AbortController())
    setLoading(true)
    setPreviewError('')
    try {
      const video = await loadIntro(introUrl(clip.id), cancel.signal)
      if (!cancel.signal.aborted) preview(video)
    } catch {
      if (!cancel.signal.aborted) setPreviewError('Could not preview the video. Try replacing it.')
    } finally {
      if (!cancel.signal.aborted) setLoading(false)
    }
  }
  const error = problem || previewError || (clip?.unavailable && 'Video unavailable. Replace it or turn it off.')
  return (
    <section className="ev-intro" aria-label="Intro video">
      <input
        hidden
        type="file"
        ref={picker}
        aria-label="Choose intro video"
        accept=".mp4,.webm,.mov,.m4v"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (!file) return
          stop()
          setPreviewError('')
          setConfirm(false)
          void library.choose(file)
        }}
      />
      <div className="ev-intro-line ev-line">
        {clip ? (
          <>
            <button
              type="button"
              className="ev-intro-open"
              title={clip.name}
              aria-expanded={open}
              onClick={() => {
                setOpen(!open)
                setConfirm(false)
              }}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="m6 3 5 5-5 5"
                  stroke="currentColor"
                  strokeWidth="2"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Intro video
              <span>{busy || (clip.enabled ? introTime(clip.duration) : 'Off')}</span>
            </button>
            <input
              type="checkbox"
              role="switch"
              aria-label="Start streams with intro"
              checked={clip.enabled}
              disabled={disabled || (clip.unavailable && !clip.enabled)}
              onChange={() => {
                stop()
                void library.toggle()
              }}
            />
          </>
        ) : (
          <>
            <strong>Intro video</strong>
            {clip === undefined ? (
              problem ? (
                <button type="button" onClick={() => void library.refresh()}>
                  Retry
                </button>
              ) : (
                <small>Checking…</small>
              )
            ) : (
              <button
                type="button"
                className="ev-intro-add"
                onClick={() => picker.current?.click()}
                disabled={disabled}
              >
                {busy || '+ Add video'}
              </button>
            )}
          </>
        )}
      </div>
      {clip && open && (
        <div className="ev-intro-body">
          <div className="ev-intro-title">
            <strong title={clip.name}>{clip.name}</strong>
            <span>{clip.enabled ? 'Saved on Mac' : introTime(clip.duration)}</span>
          </div>
          {confirm ? (
            <>
              <small>Remove the current intro? Saved templates and the original file stay in place.</small>
              <div>
                <button type="button" onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    stop()
                    void library.remove()
                  }}
                >
                  Remove intro
                </button>
              </div>
            </>
          ) : (
            <>
              <small>
                {clip.enabled
                  ? 'Plays once, then switches to your scene. Mic and desktop audio wait until it ends.'
                  : 'Saved on this Mac. Turn it on to start streams with this clip.'}
              </small>
              <div>
                <button
                  type="button"
                  disabled={disabled || clip.unavailable}
                  title="Preview with sound in the studio"
                  onClick={() => void play()}
                >
                  {loading ? 'Loading…' : previewing ? 'Stop preview' : 'Preview'}
                </button>
                <button type="button" disabled={disabled} onClick={() => picker.current?.click()}>
                  Replace
                </button>
                <button type="button" disabled={disabled} onClick={() => setConfirm(true)}>
                  Remove
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {!locked && (
        <IntroTemplates
          templates={library.templates}
          canSave={!!clip && !clip.unavailable}
          disabled={disabled}
          edit={action => {
            if (action.kind === 'useTemplate') stop()
            return library.template(action)
          }}
        />
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}
