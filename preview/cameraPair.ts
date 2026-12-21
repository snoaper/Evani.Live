import { cameraKey } from './cameraPresets'

export type CameraSource = { stream: MediaStream; video: HTMLVideoElement }

export function cameraId(stream?: MediaStream) {
  const track = stream?.getVideoTracks()[0]
  return track && cameraKey(track)
}

export function cameraOptions(devices: MediaDeviceInfo[]) {
  const ids = new Set<string>()
  return devices.filter(({ kind, deviceId, label }) => {
    if (kind !== 'videoinput' || !label || !deviceId || deviceId === 'default' || ids.has(deviceId)) return false
    ids.add(deviceId)
    return true
  })
}

export function validCamera({ stream, video }: CameraSource, id: string) {
  const tracks = stream.getTracks()
  const track = tracks[0]
  return (
    tracks.length === 1 &&
    track.kind === 'video' &&
    track.readyState === 'live' &&
    track.enabled &&
    !track.muted &&
    video.srcObject === stream &&
    !!id &&
    cameraKey(track) === id
  )
}

// Keep new inputs out of the program and the audio graph until both cameras
// are ready. A permission prompt can resolve after the setup panel is gone.
export function cameraPairSetup() {
  const owned = new Set<MediaStream>()
  let closed = false
  function release() {
    for (const stream of owned) for (const track of stream.getTracks()) track.stop()
    owned.clear()
  }
  function check() {
    if (closed) throw Error('Camera setup closed.')
  }
  async function capture(id?: string) {
    check()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(id ? { deviceId: { exact: id } } : {}),
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
    })
    owned.add(stream)
    check()
    const tracks = stream.getTracks()
    if (tracks.length !== 1 || tracks[0].kind !== 'video' || (id && cameraId(stream) !== id))
      throw Error('The selected camera is unavailable.')
    return stream
  }
  async function start(id: string) {
    const stream = await capture(id)
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    check()
    return { stream, video }
  }
  return {
    // A saved scene can reopen only the exact camera used this session.
    async single(id: string) {
      try {
        if (!id || id === 'default') throw Error('Choose a camera.')
        const source = await start(id)
        if (!validCamera(source, id)) throw Error('The saved camera is unavailable.')
        return source
      } catch (e) {
        release()
        throw e
      }
    },
    async find() {
      try {
        await capture()
        return await navigator.mediaDevices.enumerateDevices()
      } finally {
        release()
      }
    },
    async open(
      primary: CameraSource | undefined,
      firstId: string,
      secondId: string,
    ): Promise<[CameraSource, CameraSource]> {
      try {
        check()
        if (!firstId || !secondId || firstId === secondId || firstId === 'default' || secondId === 'default')
          throw Error('Choose two different cameras.')
        const first = primary ?? (await start(firstId))
        if (!validCamera(first, firstId)) throw Error('The first camera is unavailable.')
        const second = await start(secondId)
        if (!validCamera(first, firstId) || !validCamera(second, secondId)) throw Error('A camera stopped.')
        return [first, second]
      } catch (e) {
        release()
        throw e
      }
    },
    commit() {
      check()
      owned.clear()
      closed = true
    },
    cancel() {
      closed = true
      release()
    },
  }
}
