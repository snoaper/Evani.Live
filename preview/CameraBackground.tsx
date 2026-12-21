import { useLayoutEffect, useReducer, useRef, useState } from 'react'
import { startComposite } from './cameraComposite'
import { activeMedia, addPreset, cameraKey, cameraProfile, type CameraProfile } from './cameraPresets'

// The primary camera can be borrowed by the Director. Both presentations of
// the very same track share one model, one loop and one preset selection.
export function cameraSession(track: MediaStreamTrack) {
  const key = cameraKey(track)
  const listeners = new Set<() => void>()
  const localId = crypto.randomUUID()
  let generation = 0
  let stop: (() => void) | undefined
  let profile: CameraProfile = { active: 'off', presets: [] }
  let processed: HTMLVideoElement | undefined
  let busy = false,
    blocked = true,
    unavailable = false,
    problem = ''
  function notify() {
    listeners.forEach((f) => f())
  }
  function hide() {
    generation++
    stop?.()
    stop = undefined
    processed = undefined
    blocked = true
  }
  async function load(next?: CameraProfile) {
    hide()
    const turn = generation
    busy = true
    problem = ''
    notify()
    let readingStorage = !next
    try {
      const current = key && !unavailable ? await cameraProfile(key, next) : (next ?? profile)
      readingStorage = false
      if (turn !== generation) return
      profile = current
      if (current.active === 'off') {
        blocked = false
        busy = false
        notify()
        return
      }
      stop = startComposite(
        track,
        activeMedia(current),
        (video) => {
          if (turn !== generation) return
          processed = video
          blocked = false
          busy = false
          notify()
        },
        () => {
          if (turn !== generation) return
          blocked = true
          processed = undefined
          busy = false
          problem = 'Camera hidden. Could not play this background. Retry or choose another.'
          notify()
        },
      )
    } catch {
      if (turn !== generation) return
      busy = false
      if (readingStorage) unavailable = true
      problem = next
        ? 'Camera hidden. Could not save this background. Check local storage.'
        : 'Camera hidden. Could not load this background.'
      notify()
    }
  }
  function subscribe(redraw: () => void) {
    listeners.add(redraw)
    if (listeners.size === 1) void load()
    return () => {
      listeners.delete(redraw)
      if (!listeners.size) hide()
    }
  }
  return {
    id: localId,
    subscribe,
    video(raw: HTMLVideoElement) {
      if (blocked) return undefined
      return profile.active === 'off' ? raw : processed
    },
    get state() {
      return { profile, busy, problem, temporary: !key || unavailable }
    },
    apply(next: CameraProfile) {
      if (!busy) void load(next)
    },
  }
}

type Session = ReturnType<typeof cameraSession>
const sessions = new WeakMap<MediaStreamTrack, Session>()
function forVideo(video: HTMLVideoElement) {
  const stream = video.srcObject
  if (!stream || !('getVideoTracks' in stream)) return
  const tracks = stream.getVideoTracks()
  const track = tracks[0]
  if (tracks.length !== 1 || track.readyState !== 'live') return
  let session = sessions.get(track)
  if (!session) {
    session = cameraSession(track)
    sessions.set(track, session)
  }
  return session
}

export function useCameraBackgrounds(cameras: HTMLVideoElement[]) {
  const [watch] = useState(() => new Map<Session, () => void>())
  const [, redraw] = useReducer((n) => n + 1, 0)
  const inputs = new Map(cameras.map((video) => [video, forVideo(video)]))
  useLayoutEffect(() => {
    const next = new Set(inputs.values())
    for (const [session, release] of watch) {
      if (!next.has(session)) {
        release()
        watch.delete(session)
      }
    }
    for (const session of next) if (session && !watch.has(session)) watch.set(session, session.subscribe(redraw))
  }, [watch, inputs])
  useLayoutEffect(
    () => () => {
      watch.forEach((release) => release())
      watch.clear()
    },
    [watch],
  )
  return (raw?: HTMLVideoElement) => {
    const session = raw && inputs.get(raw)
    return {
      video: raw && session?.video(raw),
      panel: session ? <BackgroundPanel key={session.id} session={session} /> : null,
    }
  }
}

export function useCameraBackground(video?: HTMLVideoElement) {
  return useCameraBackgrounds(video ? [video] : [])(video)
}

function BackgroundPanel({ session }: { session: Session }) {
  const { profile, problem, busy, temporary } = session.state
  const { active, presets } = profile
  const picker = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const chosen = presets.find((p) => p.id === active)
  function save() {
    if (!file || busy) return
    try {
      session.apply(addPreset(profile, name, file))
      setFile(undefined)
      setNote('')
    } catch (e) {
      setNote((e as Error).message)
    }
  }
  return (
    <section aria-label="Camera background" style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <strong>Camera background</strong>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <select
          aria-label="Camera background preset"
          disabled={busy}
          style={{ minWidth: 0, flex: '1 1 100px' }}
          value={active}
          onChange={(e) => session.apply({ ...profile, active: e.currentTarget.value })}
        >
          <option value="off">Off</option>
          <option value="blur">Blur</option>
          {!chosen && active !== 'off' && active !== 'blur' && (
            <option value={active} disabled>
              Missing background
            </option>
          )}
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="button" disabled={busy} onClick={() => picker.current?.click()}>
          Add image or video
        </button>
      </div>
      <input
        ref={picker}
        type="file"
        style={{ display: 'none' }}
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
        onChange={(e) => {
          const chosen = e.currentTarget.files?.[0]
          if (!chosen) return
          setFile(chosen)
          setName(chosen.name.replace(/\.[^.]+$/, '').slice(0, 50))
          setNote('')
          e.currentTarget.value = ''
        }}
      />
      {file && (
        <>
          <input
            aria-label="Background name"
            placeholder="Background name"
            maxLength={50}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <div>
            <button type="button" disabled={busy || !name.trim()} onClick={save}>
              Save and use
            </button>
            <button
              type="button"
              onClick={() => {
                setFile(undefined)
                setNote('')
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}
      {chosen && !file && (
        <button
          type="button"
          disabled={busy}
          onClick={() => session.apply({ active: 'blur', presets: presets.filter((p) => p.id !== active) })}
        >
          Remove “{chosen.name}” and blur
        </button>
      )}
      {busy && <small role="status">Preparing background…</small>}
      {note && <small role="alert">{note}</small>}
      {problem && (
        <>
          <small role="alert">{problem}</small>
          <button type="button" onClick={() => session.apply(profile)}>
            {active === 'off' ? 'Show camera without a background' : 'Retry'}
          </button>
        </>
      )}
      <small>{temporary ? 'This session only.' : 'Saved locally for this camera.'} Videos loop silently.</small>
    </section>
  )
}
