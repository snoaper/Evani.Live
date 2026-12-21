import { useCallback, useEffect, useRef, useState } from 'react'
import { cameraGeometry, type CameraFrame } from '../src/shared/cameraFrame'

function available(video: HTMLVideoElement) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.error) return false
  // The element itself is intentionally muted, independently of its source.
  const source = video.srcObject
  if (!source || !('getVideoTracks' in source)) return true
  try {
    const track = source.getVideoTracks()[0]
    return !!track && track.readyState === 'live' && track.enabled && !track.muted
  } catch {
    return false
  }
}

export function drawVideo(video: HTMLVideoElement | undefined, draw: (ready: HTMLVideoElement) => void) {
  try {
    if (!video || !available(video)) return false
    draw(video)
    return true
  } catch {
    // The device or underlying frame can disappear between checking and drawing.
    // Skip only this layer for this frame and retry on the next composite.
    return false
  }
}

export function drawCamera(
  ctx: CanvasRenderingContext2D,
  camera: HTMLVideoElement | undefined,
  frame: CameraFrame,
  w: number,
  h: number,
) {
  return drawVideo(camera, (video) => {
    const { box: b, crop } = frame
    const media = cameraGeometry(frame, video.videoWidth / video.videoHeight, w / h)
    const radius = (Math.min(b.w * w, b.h * h) * crop.radius) / 100
    ctx.save()
    try {
      ctx.beginPath()
      ctx.roundRect(b.x * w, b.y * h, b.w * w, b.h * h, radius)
      ctx.clip()
      ctx.drawImage(video, media.x * w, media.y * h, media.w * w, media.h * h)
    } finally {
      // A failed camera draw must never clip the screen or the next frame.
      ctx.restore()
    }
  })
}

function playbackCount(video: HTMLVideoElement) {
  try {
    if (typeof video.getVideoPlaybackQuality !== 'function') return
    const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality()
    const shown = totalVideoFrames - droppedVideoFrames
    if (Number.isSafeInteger(shown) && shown >= 0) return shown
  } catch {
    // Playback statistics aren't available on all MediaStream-backed videos.
  }
}

const fps = (frames: number, ms: number) => Math.round((frames * 1000) / ms) + ' fps'

function observe(video: HTMLVideoElement | undefined, name: string) {
  if (!video) return
  let stopped = false
  let handle: number | undefined
  let first = 0,
    latest = 0
  let previous = playbackCount(video)
  const next = () => {
    try {
      handle = video.requestVideoFrameCallback((_, { presentedFrames }) => {
        if (stopped) return
        // Count frames presented, even when the main thread missed callbacks.
        if (!latest || presentedFrames < latest) first = presentedFrames - 1
        latest = presentedFrames
        next()
      })
    } catch {
      handle = undefined
    }
  }
  if (typeof video.requestVideoFrameCallback === 'function') next()
  return {
    read(ms: number) {
      const current = playbackCount(video)
      let count: number | undefined
      if (current !== undefined && previous !== undefined && current >= previous) count = current - previous
      previous = current
      // Once callbacks are flowing, stay with the same clock through short
      // stalls. Switching to playback stats during a gap would count frames
      // again when the next presentedFrames counter catches up.
      if (handle !== undefined && latest > 0) count = latest - first
      first = latest
      if (video.paused || !available(video)) return name + ' paused'
      return name + (count === undefined ? ' fps unavailable' : ' ' + fps(count, ms))
    },
    stop() {
      stopped = true
      if (handle !== undefined) video.cancelVideoFrameCallback?.(handle)
    },
  }
}

// Sample only counters. Never capture pixels, clone tracks or start another stream.
export function captureCounters(camera?: HTMLVideoElement, screen?: HTMLVideoElement, now = performance.now()) {
  const cam = observe(camera, 'Camera')
  const mac = observe(screen, 'Mac')
  return {
    read(paints: number, at = performance.now()) {
      const ms = Math.max(1, at - now)
      now = at
      return { camera: cam?.read(ms) ?? '', screen: mac?.read(ms) ?? '', paint: 'Canvas ' + fps(paints, ms) }
    },
    stop() {
      cam?.stop()
      mac?.stop()
    },
  }
}

const empty = { camera: '', screen: '', paint: '' }

export function useCaptureHealth(camera?: HTMLVideoElement, screen?: HTMLVideoElement) {
  const [values, setValues] = useState(empty)
  const paints = useRef(0)
  const painted = useCallback(() => {
    paints.current++
  }, [])
  useEffect(() => {
    const counters = captureCounters(camera, screen)
    paints.current = 0
    setValues(empty)
    const timer = setInterval(() => {
      const result = counters.read(paints.current)
      paints.current = 0
      setValues((old) =>
        old.paint === result.paint && old.camera === result.camera && old.screen === result.screen ? old : result,
      )
    }, 1000)
    return () => {
      clearInterval(timer)
      counters.stop()
    }
  }, [camera, screen])
  return { ...values, painted }
}
