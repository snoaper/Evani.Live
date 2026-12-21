import { cameraId, cameraPairSetup, type CameraSource, validCamera } from './cameraPair'
import type { SceneKind, SceneSetup } from './sceneLibrary'
import type { MacScreen } from './macScreens'
import type { Peer } from './link'

export type StudioSources = {
  active: string
  picture?: HTMLImageElement
  screens: MacScreen[]
  peers: Peer[]
  camera?: CameraSource
  second?: CameraSource
}

// Session references only. Never retain a media stream or save these IDs to disk.
export type SceneSources = {
  screen?: string
  image?: WeakRef<HTMLImageElement>
  peerName?: string
  cameras: string[]
}

export function sourceKind(kind: SceneKind, active: string): SceneSetup['source'] {
  if (kind !== 'full' && kind !== 'cameraCorner') return null
  if (active === 'sample' || active === 'image') return active
  if (active.startsWith('mac:')) return 'mac'
  if (active.startsWith('link:')) return 'link'
  return null
}

function cameraCount(kind: SceneKind) {
  return kind === 'twoCameras' ? 2 : kind === 'cameraOnly' || kind === 'cameraCorner' ? 1 : 0
}

export function screenReady(scene: SceneSetup, saved: SceneSources, studio: StudioSources) {
  const { screen } = saved
  switch (scene.source) {
    case null:
      return !screen
    case 'sample':
      return screen === 'sample'
    case 'image':
      return screen === 'image' && !!studio.picture && saved.image?.deref() === studio.picture
    case 'link':
      return studio.peers.some((peer) => 'link:' + peer.id === screen && peer.name === saved.peerName)
    case 'mac': {
      const feed = studio.screens.find((s) => s.id === screen)
      const track = feed?.stream.getVideoTracks()[0]
      return (
        !!feed && feed.video.srcObject === feed.stream && track?.readyState === 'live' && track.enabled && !track.muted
      )
    }
  }
}

export function bindSources(scene: SceneSetup, studio: StudioSources): SceneSources {
  const saved: SceneSources = { cameras: [] }
  if (scene.source) {
    saved.screen = scene.source === 'sample' ? 'sample' : studio.active
    if (scene.source === 'image' && studio.picture) saved.image = new WeakRef(studio.picture)
    if (scene.source === 'link') saved.peerName = studio.peers.find((p) => 'link:' + p.id === studio.active)?.name
    if (!screenReady(scene, saved, studio)) {
      const next = {
        image: 'Load your picture',
        mac: 'Select a shared Mac screen',
        link: 'Select a connected Evani Link screen',
        sample: 'Select the test picture',
      }
      throw Error(next[scene.source] + ' first.')
    }
  }
  for (const camera of [studio.camera, studio.second].slice(0, cameraCount(scene.kind))) {
    const id = cameraId(camera?.stream)
    if (!camera || !id || saved.cameras.includes(id) || !validCamera(camera, id))
      throw Error(scene.kind === 'twoCameras' ? 'Set up Two cameras first.' : 'Turn on your studio camera first.')
    saved.cameras.push(id)
  }
  return saved
}

export function matchesSources(scene: SceneSetup, saved: SceneSources, studio: StudioSources) {
  return (
    (!saved.screen || saved.screen === studio.active) &&
    screenReady(scene, saved, studio) &&
    validIds(scene.kind, saved.cameras) &&
    saved.cameras.every((id, i) => {
      const current = i ? studio.second : studio.camera
      return !!current && validCamera(current, id)
    })
  )
}

function validIds(kind: SceneKind, ids: string[]) {
  return (
    ids.length === cameraCount(kind) && new Set(ids).size === ids.length && ids.every((id) => !!id && id !== 'default')
  )
}

// Reuse already-open feeds, including a reversed pair. Any fresh capture is
// video-only, exact-ID and owned by this transaction until all inputs are ready.
export function sceneCapture() {
  const capture = cameraPairSetup()
  return {
    cancel: capture.cancel,
    async prepare(scene: SceneSetup, saved: SceneSources, current: () => StudioSources) {
      try {
        if (!validIds(scene.kind, saved.cameras) || !screenReady(scene, saved, current()))
          throw Error('Check the sources for this scene.')
        const { camera, second } = current()
        const feeds: CameraSource[] = []
        for (const id of saved.cameras) {
          const existing = [camera, second].find((c) => c && cameraId(c.stream) === id)
          feeds.push(existing ?? (await capture.single(id)))
        }
        const latest = current()
        if (
          camera !== latest.camera ||
          second !== latest.second ||
          !screenReady(scene, saved, latest) ||
          !feeds.every((feed, i) => validCamera(feed, saved.cameras[i]))
        )
          throw Error('A source changed. Check the scene and try again.')
        return { feeds, commit: capture.commit }
      } catch (e) {
        capture.cancel()
        throw e
      }
    },
  }
}
