import { useEffect, useRef, useState } from 'react'
import type { LiveSettings, LiveView } from '../../../shared/liveStream'
import { cameraSettingsFor, isCameraSourceId, migrateCameraBackground } from '../../../shared/phoneCam'
import { assignedTemplate, editCameraLibrary } from '../../../shared/cameraBackgrounds'
import { cameraVideoUrl } from '../../../shared/cameraVideo'
import { checkCameraVideo } from '../cameraVideo'
import { api } from '../util'
import type { Act, Busy } from './LiveStudio'
import './cameraBackground.css'

// Keep only a resized JPEG in computer settings. The original, its path and
// its metadata stay out of both the project and the renderer/main bridge.
export async function backgroundPhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024)
    throw Error('Choose a JPG, PNG or WebP under 20 MB.')
  const image = await createImageBitmap(file).catch(() => null)
  if (!image) throw Error('Couldn’t open that picture. Try another image.')
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height), 900 / Math.min(image.width, image.height))
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw Error('Couldn’t prepare this image.')
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.86, 0.72, 0.55, 0.38]) {
      const jpeg = canvas.toDataURL('image/jpeg', quality)
      if (jpeg.startsWith('data:image/jpeg;base64,') && jpeg.length < 950_000) return jpeg
    }
    throw Error('Try a smaller picture.')
  } finally {
    image.close()
  }
}

type Props = { view: LiveView; pid: string; act: Act; busy: Busy; cameraId?: string }
type Edit = Parameters<typeof editCameraLibrary>[2]

// Picking an alternate camera here edits its preferences without taking it
// live. In Computer Setup the separate device picker already supplies the ID.
export function CameraBackground({ view, pid, act, busy, cameraId }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState('')
  const [error, setError] = useState('')
  const [target, setTarget] = useState('')
  const [name, setName] = useState('')
  const [template, setTemplate] = useState('')
  const [naming, setNaming] = useState(false)
  const choices = view.scene?.cameras ?? view.camera?.choices ?? []
  const primary = view.scene?.layout.camera.sourceId ?? view.show?.extras.camera?.id ?? view.settings.cameraId ?? ''
  const id = cameraId ?? (target || primary)
  const all = migrateCameraBackground(view.settings.cam, primary || id)
  const library = all.backgroundLibrary
  // The host can edit another camera while a file is being decoded.
  const latest = useRef(library)
  latest.current = library
  const templates = library?.templates ?? []
  const activeTemplate = assignedTemplate(library, id)
  const selected = templates.find((t) => t.name === template)
  const { background = 'off', backgroundImage, backgroundVideo } = cameraSettingsFor(all, id)
  const recording = view.camera?.test.state === 'recording' || !!busy.camTest
  const busyNow =
    recording || !!loading || !!busy['cam:background'] || !!view.lockedBy || !!view.confirm || view.phase === 'stopping'
  const locked = busyNow || !isCameraSourceId(id)
  const version = useRef(0)
  useEffect(() => {
    setTarget('')
  }, [pid, primary])
  useEffect(() => {
    setName('')
    setNaming(false)
    setTemplate('')
    setLoading('')
    setError('')
    return () => {
      version.current++
    }
  }, [pid, id, !!view.confirm, !!view.lockedBy, view.phase, recording])

  function change(edit: Edit) {
    if (!isCameraSourceId(id)) return
    setError('')
    try {
      const backgroundLibrary = editCameraLibrary(latest.current, id, edit)
      act('cam:background', () => api.liveSetSettings(pid, { cam: { backgroundLibrary } } as Partial<LiveSettings>))
      if ('save' in edit) {
        setNaming(false)
        setName('')
        setTemplate(backgroundLibrary.templates.at(-1)?.name ?? '')
      }
      if ('remove' in edit) setTemplate('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the background.')
    }
  }

  async function prepare(label: string, get: () => Promise<Edit | null>) {
    const current = ++version.current
    setLoading(label)
    setError('')
    try {
      const edit = await get()
      if (current !== version.current || !edit) return
      if ('apply' in edit && latest.current) {
        const now = latest.current.templates.find((t) => t.name === edit.apply)
        if (
          !now ||
          !selected ||
          latest.current.styles[now.index].backgroundVideo !== library?.styles[selected.index].backgroundVideo
        )
          throw Error('This template changed. Choose it again.')
      }
      change(edit)
    } catch (e) {
      if (current === version.current) setError(e instanceof Error ? e.message : 'Try a different background.')
    } finally {
      if (current === version.current) setLoading('')
    }
  }
  function video(existing?: string) {
    void prepare('Checking video…', async () => {
      const clip = existing ?? (await api.liveBackgroundVideo())?.id
      if (!clip) return null
      await checkCameraVideo(clip)
      return { set: { background: 'replace', backgroundVideo: clip } }
    })
  }
  const active = background === 'replace' && backgroundVideo ? 'video' : background
  return (
    <div className="ev-camera-background" role="group" aria-label="Camera background" data-test="camera-background">
      <strong>Camera background</strong>
      {cameraId === undefined && choices.length > 0 && (
        <select
          aria-label="Edit background for camera"
          value={id}
          disabled={busyNow}
          onChange={(e) => setTarget(e.target.value)}
        >
          {!id && <option value="">Choose a camera</option>}
          {id && !choices.some((c) => c.id === id) && <option value={id}>Disconnected camera</option>}
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      )}
      <div className="ev-background-modes">
        {(['off', 'blur', 'replace', 'video'] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            disabled={locked}
            title={
              mode === 'replace'
                ? 'Replace with an image'
                : mode === 'video'
                  ? 'Loop a silent background video'
                  : undefined
            }
            aria-pressed={active === mode}
            onClick={() => {
              if (mode === 'video') return video(backgroundVideo)
              if (mode === 'replace' && !backgroundImage) return input.current?.click()
              change({ set: { background: mode } })
            }}
          >
            {{ off: 'Off', blur: 'Blur', replace: 'Replace', video: 'Video' }[mode]}
          </button>
        ))}
      </div>
      <input
        ref={input}
        hidden
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label="Choose a background image"
        disabled={locked}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file)
            void prepare('Preparing image…', async () => ({
              set: { background: 'replace', backgroundImage: await backgroundPhoto(file) },
            }))
        }}
      />
      {(backgroundImage || backgroundVideo) && (
        <div className="ev-background-photo">
          {backgroundVideo ? (
            <video
              key={backgroundVideo}
              aria-label="Saved silent video"
              muted
              playsInline
              loop
              crossOrigin="anonymous"
              preload="metadata"
              src={cameraVideoUrl(backgroundVideo)}
            />
          ) : (
            <img alt="Saved background" src={backgroundImage} />
          )}
          <button type="button" disabled={locked} onClick={() => (backgroundVideo ? video() : input.current?.click())}>
            {backgroundVideo ? 'Change video' : 'Change image'}
          </button>
          <button
            type="button"
            disabled={locked}
            aria-label={backgroundVideo ? 'Remove saved background video' : 'Remove saved background image'}
            onClick={() =>
              change({
                set: {
                  backgroundImage: '',
                  backgroundVideo: '',
                  background: background === 'replace' ? 'blur' : background,
                },
              })
            }
          >
            Remove
          </button>
        </div>
      )}
      {activeTemplate && <small>Current template · {activeTemplate}</small>}
      {templates.length > 0 && (
        <div className="ev-background-row">
          <select
            aria-label="Background template"
            disabled={locked}
            value={selected?.name ?? ''}
            onChange={(e) => setTemplate(e.target.value)}
          >
            <option value="">Templates</option>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={locked || !selected}
            onClick={() => {
              if (!selected) return
              const clip = library?.styles[selected.index]?.backgroundVideo
              if (clip)
                void prepare('Checking video…', async () => {
                  await checkCameraVideo(clip)
                  return { apply: selected.name }
                })
              else change({ apply: selected.name })
            }}
          >
            Apply
          </button>
          <button
            type="button"
            disabled={locked || !selected}
            title="Remove template and keep existing camera assignments"
            onClick={() => change({ remove: template })}
          >
            Delete
          </button>
        </div>
      )}
      {naming ? (
        <div className="ev-background-row">
          <input
            type="text"
            maxLength={40}
            aria-label="Template name"
            placeholder="Template name"
            value={name}
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                change({ save: name })
              } else if (e.key === 'Escape') setNaming(false)
            }}
          />
          <button type="button" disabled={locked || !name.trim()} onClick={() => change({ save: name })}>
            Save
          </button>
          <button type="button" onClick={() => setNaming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        background !== 'off' && (
          <button type="button" disabled={locked} onClick={() => setNaming(true)}>
            Save as template
          </button>
        )
      )}
      {loading && <small role="status">{loading}</small>}
      {error && <small role="alert">{error}</small>}
      <small>
        {recording
          ? 'You can change the background when the test video finishes.'
          : view.phase === 'live' || view.phase === 'starting'
            ? 'Changes to the live camera go on air immediately.'
            : !id
              ? 'Choose a camera to edit its background.'
              : 'Saved for this camera across projects. Videos loop silently.'}
      </small>
    </div>
  )
}
