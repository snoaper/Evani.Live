import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { outputKbps } from './output'
import './formatCheck.css'

type Result = { ok: boolean; message: string }
type Canvas = HTMLCanvasElement | null
const unavailable = 'This browser can’t run the local video test.'
const cancelled = 'Test cancelled.'
const sampleFrames = 12

// Independent canvas tracks let us verify that the studio is actually painting
// both outputs, even for a static scene. Discard encoded chunks immediately.
export function checkFormats(wide: Canvas, portrait: Canvas, signal: AbortSignal, bitrate?: number): Promise<Result> {
  return new Promise((resolve) => {
    const release: (() => void)[] = []
    let done = false
    const cancel = () => finish(cancelled)
    const timeout = setTimeout(
      () => finish('Both formats need fresh video. Keep the studio visible and try again.'),
      5000,
    )
    function finish(message: string, ok = false) {
      if (done) return
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      for (const close of release.reverse()) {
        try {
          close()
        } catch {
          // A failed encoder may already be closed. Still release both tracks.
        }
      }
      resolve({ ok, message })
    }
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel)
    if (
      !wide ||
      !portrait ||
      !wide.width ||
      wide.width * 9 !== wide.height * 16 ||
      portrait.width !== wide.height ||
      portrait.height !== wide.width
    )
      return finish('Check that the 16:9 and 9:16 previews have matching resolutions.')
    if (
      typeof VideoEncoder === 'undefined' ||
      typeof VideoEncoder.isConfigSupported !== 'function' ||
      typeof VideoFrame === 'undefined'
    )
      return finish(unavailable)
    const kbps = outputKbps(wide.height, 'economy')
    const inputs = [wide, portrait].map((canvas, i) => ({
      canvas,
      width: canvas.width,
      height: canvas.height,
      label: i ? '9:16' : '16:9',
    }))
    async function run() {
      // Prefer the studio's usual WebM video codec, then try H.264.
      const options = inputs.map(({ width, height }) => ({
        width,
        height,
        framerate: 30,
        bitrate: bitrate ?? kbps * 1000,
        latencyMode: 'realtime' as const,
      }))
      let codec = ''
      for (const choice of ['vp8', 'avc1.42E028']) {
        const support = await Promise.all(
          options.map((config) =>
            VideoEncoder.isConfigSupported({ ...config, codec: choice }).catch(() => ({ supported: false })),
          ),
        )
        if (done) return
        if (support.every((s) => s.supported)) {
          codec = choice
          break
        }
      }
      if (!codec) return finish(unavailable)
      const feeds = inputs.map(({ canvas, width, height, label }, i) => {
        const stream = canvas.captureStream(30)
        release.push(() => stream.getVideoTracks().forEach((track) => track.stop()))
        const [track] = stream.getVideoTracks()
        if (track?.readyState !== 'live') throw Error()
        const video = document.createElement('video')
        let handle: number | undefined
        release.push(() => {
          if (handle !== undefined) video.cancelVideoFrameCallback(handle)
          video.pause()
          video.srcObject = null
        })
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        const frames = new Set<number>()
        const encoder = new VideoEncoder({
          output(chunk) {
            if (chunk.byteLength) frames.add(chunk.timestamp)
          },
          error: () => finish(`The ${label} encoder stopped. Try a lower resolution.`),
        })
        release.push(() => encoder.close())
        encoder.configure({ ...options[i], codec })
        let last = 0
        const fresh = () =>
          new Promise<void>((ready) => {
            handle = video.requestVideoFrameCallback((_, frame) => {
              handle = undefined
              if (done) return
              if (
                frame.presentedFrames <= last ||
                track.readyState !== 'live' ||
                track.muted ||
                !track.enabled ||
                canvas.width !== width ||
                canvas.height !== height ||
                video.videoWidth !== width ||
                video.videoHeight !== height
              )
                return finish(`The ${label} picture stopped or changed size. Check its preview and try again.`)
              last = frame.presentedFrames
              ready()
            })
          })
        return { track, video, encoder, frames, fresh }
      })
      if (feeds[0].track === feeds[1].track) return finish('The two video tracks must be independent.')
      await Promise.all(feeds.map(({ video }) => video.play()))
      // Always submit a fresh pair together. No pixel comparisons, which
      // would reject a perfectly valid static slide or test picture.
      for (let n = 0; n < sampleFrames && !done; n++) {
        await Promise.all(feeds.map((feed) => feed.fresh()))
        if (done) return
        for (const { encoder, video } of feeds) {
          const frame = new VideoFrame(video, { timestamp: Math.round((n * 1e6) / 30) })
          try {
            encoder.encode(frame, { keyFrame: n === 0 })
          } finally {
            frame.close()
          }
        }
      }
      if (done) return
      await Promise.all(feeds.map(({ encoder }) => encoder.flush()))
      const [left, right] = feeds
      const pairs = [...left.frames].filter((timestamp) => right.frames.has(timestamp))
      // Realtime encoders may drop frames. Require matching timestamps
      // from both encoders on at least half the sample.
      if (pairs.length < sampleFrames / 2) return finish('Too few frames encoded together. Try a lower resolution.')
      finish('Encoded locally · ' + inputs.map(({ width, height }) => `${width} × ${height}`).join(' and '), true)
    }
    void run().catch(() => finish('Couldn’t encode both formats. Check both previews and try again.'))
  })
}

type Props = { wide: RefObject<Canvas>; portrait: RefObject<Canvas>; disabled: boolean; bitrate?: number }

export function FormatCheck({ wide, portrait, disabled, bitrate }: Props) {
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<Result | 'running'>()
  useLayoutEffect(() => {
    setResult(undefined)
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [wide, portrait, disabled, bitrate])

  async function toggle() {
    if (disabled) return
    if (active.current) return active.current.abort()
    const controller = (active.current = new AbortController())
    setResult('running')
    const outcome = await checkFormats(wide.current, portrait.current, controller.signal, bitrate)
    if (controller === active.current) {
      active.current = null
      setResult(outcome)
    }
  }
  return (
    <section className="ev-format-check" aria-label="Local video test">
      <button type="button" onClick={toggle} disabled={disabled}>
        {result === 'running' ? 'Cancel test' : 'Test both formats'}
      </button>
      <div
        role="status"
        data-passed={result && result !== 'running' && result.message !== cancelled ? result.ok : undefined}
      >
        {result === 'running' ? 'Testing 16:9 and 9:16 together…' : result?.message}
      </div>
      <small>Video only. Nothing saved. YouTube delivery is untested.</small>
    </section>
  )
}
