import { useEffect, useRef, useState } from 'react'
import type { LiveSettings, LiveView } from '../../../shared/liveStream'
import type { CamSettings } from '../../../shared/phoneCam'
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

type Props = { view: LiveView; pid: string; act: Act; busy: Busy }
type Patch = Pick<CamSettings, 'background' | 'backgroundImage'>

export function CameraBackground({ view, pid, act, busy }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const { background = 'off', backgroundImage } = view.settings.cam
  const recording = view.camera?.test.state === 'recording' || !!busy.camTest
  const locked = recording || loading || !!busy['cam:background'] || !!view.lockedBy || !!view.confirm || view.phase === 'stopping'
  const version = useRef(0)
  useEffect(() => {
    setLoading(false)
    setError('')
    return () => {
      version.current++
    }
  }, [pid, !!view.confirm, !!view.lockedBy, view.phase, recording])

  function apply(cam: Patch) {
    setError('')
    // Main merges partial camera settings with the latest snapshot. Preserve
    // other controls even if a hotkey changed them during image decoding.
    act('cam:background', () => api.liveSetSettings(pid, { cam } as Partial<LiveSettings>))
  }
  async function pick(file: File) {
    const id = ++version.current
    setLoading(true)
    setError('')
    try {
      const jpeg = await backgroundPhoto(file)
      if (id === version.current) apply({ background: 'replace', backgroundImage: jpeg })
    } catch (e) {
      if (id === version.current) setError(e instanceof Error ? e.message : 'Try a different image.')
    } finally {
      if (id === version.current) setLoading(false)
    }
  }
  return (
    <div className="ev-camera-background" role="group" aria-label="Camera background" data-test="camera-background">
      <strong>Camera background</strong>
      <div className="ev-background-modes">
        {(['off', 'blur', 'replace'] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            disabled={locked}
            aria-pressed={background === mode}
            onClick={() =>
              mode === 'replace' && !backgroundImage ? input.current?.click() : apply({ background: mode })
            }
          >
            {{ off: 'Off', blur: 'Blur', replace: 'Replace' }[mode]}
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
          if (file) void pick(file)
        }}
      />
      {backgroundImage && (
        <div className="ev-background-photo">
          <img alt="Saved background" src={backgroundImage} />
          <button type="button" disabled={locked} onClick={() => input.current?.click()}>
            Change image
          </button>
          <button
            type="button"
            disabled={locked}
            aria-label="Remove saved background image"
            onClick={() => apply({ backgroundImage: '', background: background === 'replace' ? 'blur' : background })}
          >
            Remove
          </button>
        </div>
      )}
      {loading && <small role="status">Preparing image…</small>}
      {error && <small role="alert">{error}</small>}
      <small>
        {recording
          ? 'You can change the background when the test video finishes.'
          : view.phase === 'live' || view.phase === 'starting'
          ? 'Changes go on air immediately.'
          : 'Applies to all scenes on this PC.'}
      </small>
    </div>
  )
}
