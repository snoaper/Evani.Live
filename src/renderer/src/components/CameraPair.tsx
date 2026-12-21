import { useState } from 'react'
import { PAIR_SCENE_ID, SCENES_MAX } from '../../../shared/liveLayout'
import type { LiveSceneView, LiveView } from '../../../shared/liveStream'
import { isWebcamSourceId } from '../../../shared/phoneCam'
import './cameraPair.css'

// Keep even an incomplete pair closed to the desktop while devices reconnect.
export function isCameraPair(scene?: LiveSceneView) {
  return scene?.sceneId === PAIR_SCENE_ID || scene?.layout.camera.secondId !== undefined
}

export function pairNames(scene: LiveSceneView) {
  const { sourceId, secondId } = scene.layout.camera
  return [sourceId, secondId].map((id, i) => scene.cameras.find(c => c.id === id)?.title ?? `Camera ${i + 1} unavailable`)
}

// Opening the picker and selecting a device are local. Only the explicit
// action below can create/switch the saved scene and start camera two.
export function CameraPairSetup({ view, disabled, choose }: {
  view: LiveView
  disabled?: boolean
  choose: (secondId: string) => void
}) {
  const [picked, setPicked] = useState('')
  const sc = view.scene
  if (!sc) return null
  const { sourceId, secondId } = sc.layout.camera
  const primaryId = sourceId ?? view.show?.extras.camera?.id ?? view.settings.cameraId
  const cameras = sc.cameras.filter(c => isWebcamSourceId(c.id))
  const primary = cameras.find(c => c.id === primaryId)
  const choices = cameras.filter(c => c.id !== primaryId)
  const current = choices.find(c => c.id === (picked || secondId))
  const exists = sc.scenes.some(s => s.id === PAIR_SCENE_ID)
  const locked = disabled || !!view.lockedBy || !!view.confirm || view.phase === 'starting' || view.phase === 'stopping'
  const problem = !exists && sc.scenes.length >= SCENES_MAX
    ? 'Remove a scene first. You can save up to nine.'
    : !primary ? 'Choose a connected webcam as your main camera in Computer Setup.'
    : !choices.length ? 'Connect a second webcam to this computer.'
    : null
  return (
    <details className="ls-camera-pair" data-test="camera-pair-setup">
      <summary>{exists ? 'Change second camera' : 'Set up two cameras'}</summary>
      {problem ? <small>{problem}</small> : (
        <>
          <small>{primary?.title} on the left. Both cameras share your stream mic. Your screen stays hidden.</small>
          <div>
            <select aria-label="Second camera" value={current?.id ?? ''} disabled={locked}
              onChange={event => setPicked(event.currentTarget.value)}>
              <option value="" disabled>Choose second camera</option>
              {choices.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            <button type="button" className="small primary" disabled={locked || !current || current.id === secondId}
              onClick={() => current && choose(current.id)}>
              {view.phase === 'live' ? 'Show both live' : 'Use both cameras'}
            </button>
          </div>
        </>
      )}
    </details>
  )
}
