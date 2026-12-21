import { Fragment, useLayoutEffect, useReducer, useState } from 'react'
import { useCameraBackgrounds } from './CameraBackground'

type Screen = { id: string; name: string; video: HTMLVideoElement }
type Inputs = { enabled: boolean; camera?: HTMLVideoElement; screens: Screen[] }
type Kind = 'camera' | 'screen'
type Feed = {
  kind: Kind
  slot: number
  video: HTMLVideoElement
  valid: () => boolean
  cameraAt?: () => number
}
const noFeeds: Feed[] = []
type Choice = {
  key: string
  kind: Kind
  name: string
  device: string
  source?: HTMLVideoElement
  stream?: MediaStream
  track?: MediaStreamTrack
}
type Approval = {
  choice: Choice
  slot: number
  release?: () => void
  valid?: () => boolean
  feed?: Feed
}

function live(track?: MediaStreamTrack): track is MediaStreamTrack {
  return !!track && track.readyState === 'live' && track.enabled && !track.muted
}

// Ask for at most one frame notification per private preview. A live track
// and an advancing playback clock alone do not prove a camera is updating.
function observeCamera(video: HTMLVideoElement) {
  let pending: number | undefined
  let previous: number | undefined
  let at = -Infinity
  function read() {
    if (typeof video.requestVideoFrameCallback === 'function') {
      try {
        pending ??= video.requestVideoFrameCallback(() => {
          pending = undefined
          at = Date.now()
        })
        return at
      } catch {
        // Fall back to the presented frame counter when callbacks are unsupported.
      }
    }
    try {
      const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality()
      const shown = totalVideoFrames - droppedVideoFrames
      if (previous !== undefined && shown > previous) at = Date.now()
      previous = shown
    } catch {
      // Voice cuts remain available even if presentation cannot be verified.
    }
    return at
  }
  function stop() {
    if (pending !== undefined) video.cancelVideoFrameCallback?.(pending)
  }
  return { read, stop }
}

// Each studio input is a loan of one particular video track. A screen name,
// CSS slot or camera device ID alone cannot authorize a replacement.
function choices(camera: HTMLVideoElement | undefined, screens: Screen[], devices: MediaDeviceInfo[]) {
  const list: Choice[] = []
  function borrow(key: string, name: string, kind: Kind, source: HTMLVideoElement) {
    const stream = source.srcObject
    if (!stream || !('getVideoTracks' in stream)) return
    const tracks = stream.getVideoTracks()
    const track = tracks[0]
    if (tracks.length !== 1 || !live(track) || list.some((c) => c.key === key || c.track === track)) return
    if (kind === 'camera' && track.label) name += ' · ' + track.label
    list.push({ key, kind, name, device: track.getSettings().deviceId || '', source, stream, track })
  }
  if (camera) borrow('studio', 'Studio camera', 'camera', camera)
  // An unidentified primary could also be any one of the enumerated inputs.
  if (!camera || list[0]?.device) {
    for (const { kind, label, deviceId } of devices) {
      if (
        kind !== 'videoinput' ||
        !label ||
        !deviceId ||
        deviceId === 'default' ||
        list.some((c) => c.device === deviceId)
      )
        continue
      list.push({ key: 'camera:' + deviceId, kind: 'camera', name: label, device: deviceId })
    }
  }
  for (const screen of screens) borrow('screen:' + screen.id, screen.name, 'screen', screen.video)
  return list
}

function same(a: Choice, b: Choice) {
  return (
    a.key === b.key &&
    a.device === b.device &&
    a.source === b.source &&
    a.stream === b.stream &&
    a.track === b.track &&
    a.name === b.name
  )
}

// No stored grants or automatic capture. A pending permission prompt reserves
// its slot so out-of-order results can never promote a camera to the host.
export function directorSession(changed: () => void) {
  let options: Choice[] = []
  let feeds: Feed[] = []
  const approvals = new Map<string, Approval>()
  let notice = ''
  function publish() {
    feeds = [...approvals.values()].flatMap((a) => (a.feed ? [a.feed] : []))
    changed()
  }
  function revoke(a: Approval, message = '') {
    if (approvals.get(a.choice.key) !== a) return
    approvals.delete(a.choice.key)
    a.release?.()
    notice = message
    publish()
  }
  function reset() {
    for (const a of approvals.values()) a.release?.()
    approvals.clear()
    options = []
    feeds = []
    notice = ''
  }
  function reconcile(camera: HTMLVideoElement | undefined, screens: Screen[], devices: MediaDeviceInfo[]) {
    const next = choices(camera, screens, devices)
    const different = next.length !== options.length || next.some((o, i) => !same(o, options[i]))
    if (different) options = next
    for (const a of approvals.values()) {
      if (!next.some((c) => same(c, a.choice)) || (a.valid && !a.valid()))
        revoke(a, 'A source changed or stopped. Choose it again to allow it.')
    }
    if (different) changed()
  }
  function free(kind: Kind) {
    return [1, 2, 3, 4].find((slot) => ![...approvals.values()].some((a) => a.choice.kind === kind && a.slot === slot))
  }
  async function toggle(choice: Choice, allow: boolean) {
    const existing = approvals.get(choice.key)
    if (!allow) return existing && revoke(existing)
    const { key, kind, device } = choice
    const slot = free(kind)
    if (existing || !slot || !options.includes(choice)) return
    const a: Approval = { choice, slot }
    approvals.set(key, a)
    notice = ''
    changed()
    const current = () => approvals.get(key) === a
    const lost = () => revoke(a, 'A source stopped. Choose it again to allow it.')
    try {
      let track = choice.track
      if (!track) {
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            deviceId: { exact: device },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 30 },
          },
        })
        const owned = acquired.getTracks()
        const stop = () => owned.forEach((t) => t.stop())
        if (!current()) return stop()
        a.release = stop
        if (owned.length !== 1 || owned[0].kind !== 'video') throw Error()
        track = owned[0]
      }
      // Some cameras stay muted until playback delivers the first frame.
      if (track.readyState !== 'live' || !track.enabled || (track.getSettings().deviceId || '') !== device)
        throw Error()
      const original = track
      const label = original.label
      const stream = new MediaStream([original])
      const video = document.createElement('video')
      const camera = kind === 'camera' ? observeCamera(video) : undefined
      const stop = a.release
      a.release = () => {
        camera?.stop()
        original.removeEventListener('ended', lost)
        original.removeEventListener('mute', lost)
        original.removeEventListener('capturehandlechange', lost)
        video.pause()
        video.srcObject = null
        stop?.()
      }
      original.addEventListener('ended', lost)
      original.addEventListener('mute', lost)
      original.addEventListener('capturehandlechange', lost)
      video.muted = true
      video.playsInline = true
      // Pin the original track, without screen audio. A studio replacement
      // can't enter the director canvas even between reconciliation passes.
      video.srcObject = stream
      a.valid = () => {
        try {
          return (
            live(original) &&
            original.label === label &&
            (original.getSettings().deviceId || '') === device &&
            video.srcObject === stream &&
            stream.getVideoTracks().length === 1 &&
            stream.getVideoTracks()[0] === original &&
            (!choice.source ||
              (choice.source.srcObject === choice.stream && choice.stream?.getVideoTracks()[0] === original))
          )
        } catch {
          return false
        }
      }
      await video.play()
      if (!current()) return
      if (!a.valid()) return lost()
      a.feed = { kind, slot, video, valid: a.valid, cameraAt: camera?.read }
      publish()
    } catch {
      revoke(a, 'Could not open that source. Check access and choose it again.')
    }
  }
  return {
    reconcile,
    reset,
    toggle,
    free,
    approvals,
    get options() {
      return options
    },
    get feeds() {
      return feeds
    },
    get notice() {
      return notice
    },
  }
}

export function useDirectorSources({ enabled, camera, screens }: Inputs) {
  const [, redraw] = useReducer((n) => n + 1, 0)
  const [session] = useState(() => directorSession(redraw))
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useLayoutEffect(() => {
    if (!enabled) return
    const media = navigator.mediaDevices
    let generation = 0
    async function refresh() {
      const id = ++generation
      try {
        const next = await media.enumerateDevices()
        if (id === generation) setDevices(next)
      } catch {
        if (id === generation) setDevices([])
      }
    }
    media?.addEventListener('devicechange', refresh)
    void refresh()
    return () => {
      generation++
      media?.removeEventListener('devicechange', refresh)
    }
  }, [enabled, camera])
  useLayoutEffect(() => {
    if (!enabled) return
    function clear() {
      session.reset()
      redraw()
    }
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      session.reset()
    }
  }, [session, enabled])
  useLayoutEffect(() => {
    if (!enabled) return
    const check = () => session.reconcile(camera, screens, devices)
    check()
    // Calling track.stop() directly doesn't fire an ended event.
    const safety = setInterval(check, 500)
    return () => clearInterval(safety)
  }, [session, enabled, camera, screens, devices])

  const raw = enabled ? session.feeds : noFeeds
  const background = useCameraBackgrounds(raw.filter((f) => f.kind === 'camera').map((f) => f.video))
  const [pictures] = useState(() => new WeakMap<Feed, Feed>())
  const feeds = raw.flatMap((feed) => {
    if (feed.kind === 'screen') return [feed]
    const video = background(feed.video).video
    if (!video) return []
    let presented = pictures.get(feed)
    if (presented?.video !== video) {
      presented = { ...feed, video }
      pictures.set(feed, presented)
    }
    return [presented]
  })
  const panel = enabled && (
    <section className="ep-sources" aria-label="Director sources">
      <b>Director sources</b>
      <p>
        Choose your host first (Camera 1). Checked sources can go on air and be sent to OpenAI. Keep private windows out
        of view.
      </p>
      {session.options.map((choice) => {
        const approval = session.approvals.get(choice.key)
        const camera = choice.kind === 'camera'
        return (
          <Fragment key={choice.key}>
            <label>
              <input
                type="checkbox"
                checked={!!approval}
                disabled={!approval && !session.free(choice.kind)}
                onChange={(e) => void session.toggle(choice, e.currentTarget.checked)}
              />
              {approval && (
                <strong>
                  {camera ? 'Camera' : 'Screen'} {approval.slot}
                  {camera && approval.slot === 1 && ' · Host'}
                </strong>
              )}
              <span>
                {choice.name}
                {!camera && ' · I confirm Evani and my private notes are outside this capture.'}
              </span>
              {approval && !approval.feed && ' · Opening…'}
            </label>
            {camera && approval?.feed && background(approval.feed.video).panel}
          </Fragment>
        )
      })}
      {!session.options.some((o) => o.kind === 'camera') && <p>Turn on the studio camera to see available cameras.</p>}
      {!screens.length && <p>Add a Mac screen in Screens, then approve it here.</p>}
      {session.notice && <p role="status">{session.notice}</p>}
    </section>
  )
  return {
    panel,
    feeds,
    changingBackground: (feed: Feed) =>
      feed.kind === 'camera' &&
      !feeds.includes(feed) &&
      raw.some((source) => source.valid === feed.valid && source.valid()),
  }
}
