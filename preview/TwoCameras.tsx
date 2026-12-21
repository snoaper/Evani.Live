import { useLayoutEffect, useRef, useState } from 'react'
import { cameraId, cameraOptions, cameraPairSetup, type CameraSource } from './cameraPair'
import './twoCameras.css'

interface Props {
  primary?: CameraSource
  second?: CameraSource
  live: boolean
  portrait: boolean
  onClose: () => void
  onReady: (first: CameraSource, second: CameraSource) => void
  onSingle: () => void
}

export function TwoCameras({ primary, second, live, portrait, onClose, onReady, onSingle }: Props) {
  const [options, setOptions] = useState<MediaDeviceInfo[]>()
  const [first, setFirst] = useState('')
  const [other, setOther] = useState('')
  const [busy, setBusy] = useState('')
  const [warning, setWarning] = useState('')
  const setup = useRef<ReturnType<typeof cameraPairSetup> | undefined>(undefined)
  const active = !!second
  const locked = active || !!busy

  useLayoutEffect(() => {
    const media = navigator.mediaDevices
    setBusy('')
    setWarning('')
    let revision = 0
    async function refresh() {
      const request = ++revision
      try {
        const devices = await media.enumerateDevices()
        if (request === revision) setOptions(cameraOptions(devices))
      } catch {
        if (request === revision) setOptions([])
      }
    }
    if (!active) {
      void refresh()
      media?.addEventListener('devicechange', refresh)
    }
    return () => {
      revision++
      media?.removeEventListener('devicechange', refresh)
      setup.current?.cancel()
      setup.current = undefined
    }
  }, [active, primary])

  const list = options ?? []
  const primaryId = primary ? cameraId(primary.stream) : first || list[0]?.deviceId
  const others = list.filter((d) => d.deviceId !== primaryId)
  const otherId = second ? cameraId(second.stream) : other || (others.length === 1 ? others[0].deviceId : '')
  const canShow =
    !!primaryId && (primary || list.some((d) => d.deviceId === primaryId)) && others.some((d) => d.deviceId === otherId)
  async function prepare(find: boolean) {
    if (locked || setup.current) return
    const attempt = cameraPairSetup()
    setup.current = attempt
    setBusy(find ? 'Looking for cameras…' : 'Opening cameras…')
    setWarning('')
    try {
      if (find) {
        const devices = cameraOptions(await attempt.find())
        if (setup.current !== attempt) return
        setOptions(devices)
        if (!devices.length) setWarning('No camera names available. Check camera access and try again.')
      } else if (canShow && primaryId && otherId) {
        const pair = await attempt.open(primary, primaryId, otherId)
        if (setup.current !== attempt) return
        attempt.commit()
        onReady(...pair)
      }
    } catch {
      if (setup.current === attempt)
        setWarning('Check camera permissions and close other apps using these cameras. Your picture hasn’t changed.')
    } finally {
      attempt.cancel()
      if (setup.current === attempt) {
        setup.current = undefined
        setBusy('')
      }
    }
  }
  const choice = (device: MediaDeviceInfo) => (
    <option key={device.deviceId} value={device.deviceId}>
      {device.label}
      {list.filter((d) => d.label === device.label).length > 1 && ' · ' + (list.indexOf(device) + 1)}
    </option>
  )
  return (
    <aside className="ev-checkout ev-layout ev-camera-pair" aria-label="Two cameras">
      <header>
        <h2>Two cameras</h2>
        <button aria-label="Close camera setup" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ev-pair-plan" aria-hidden="true">
        <span>
          <b>1</b>
          <b>2</b>
        </span>
        {portrait && (
          <span>
            <b>1</b>
            <b>2</b>
          </span>
        )}
      </div>
      <p>
        Side by side in widescreen{portrait && ', stacked in portrait'}. Your screen stays hidden. Audio stays the same.
      </p>
      {primary ? (
        <div>
          <strong>Camera 1</strong>
          <p>{primary.stream.getVideoTracks()[0]?.label || 'Studio camera'}</p>
        </div>
      ) : (
        list.length > 0 && (
          <label>
            Camera 1
            <select
              value={primaryId}
              disabled={locked}
              onChange={(e) => {
                setFirst(e.target.value)
                setOther('')
              }}
            >
              {!list.some((d) => d.deviceId === primaryId) && <option value="">Choose a camera</option>}
              {list.map(choice)}
            </select>
          </label>
        )
      )}
      {second ? (
        <>
          <div>
            <strong>Camera 2</strong>
            <p>{second.stream.getVideoTracks()[0]?.label}</p>
          </div>
          <button className="ev-record-local" onClick={onSingle}>
            Use camera 1 only
          </button>
        </>
      ) : options === undefined ? (
        <p role="status">Looking for cameras…</p>
      ) : !list.length && !primary ? (
        <>
          <p>Allow camera access to see the list. This won’t change what viewers see.</p>
          <button className="ev-yt-connect" disabled={locked} onClick={() => void prepare(true)}>
            Find cameras
          </button>
        </>
      ) : !primaryId && primary ? (
        <p role="alert">Evani can’t identify the first camera. Check camera access and try again.</p>
      ) : !others.length ? (
        <p role="status">Connect a second camera to use this scene.</p>
      ) : (
        <>
          <label>
            Camera 2
            <select value={otherId} disabled={locked} onChange={(e) => setOther(e.target.value)}>
              <option value="" disabled>
                Choose a camera
              </option>
              {others.map(choice)}
            </select>
          </label>
          <button className="ev-yt-connect" disabled={!canShow || locked} onClick={() => void prepare(false)}>
            {live ? 'Show both on stream' : 'Show both cameras'}
          </button>
        </>
      )}
      {busy && <p role="status">{busy}</p>}
      {warning && <p role="alert">{warning}</p>}
    </aside>
  )
}
