const frameMs = 1000 / 30

type ProgramOutput = {
  stream: MediaStream
  manual?: CanvasCaptureMediaStreamTrack
}

function openOutput(canvas: HTMLCanvasElement): ProgramOutput {
  // Probe the track, not a global constructor. Some browsers expose canvas
  // capture but reject a zero rate or don't support manual frame requests.
  let probe: MediaStream | undefined
  try {
    probe = canvas.captureStream(0)
    const track = probe.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
    if (typeof track?.requestFrame === 'function') return { stream: probe, manual: track }
  } catch {
    // Use browser-paced capture below.
  }
  probe?.getVideoTracks().forEach((track) => track.stop())
  return { stream: canvas.captureStream(30) }
}

export function createProgramClock(draw: () => void) {
  let output: ProgramOutput | undefined
  let portrait: ProgramOutput | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline = 0
  let running = false

  function frame() {
    if (!running) return
    const started = performance.now()
    // Preserve fractional deadlines through normal jitter. After a stall,
    // start a fresh interval instead of emitting a burst of overdue frames.
    if (started - deadline > frameMs / 2) deadline = started
    deadline += frameMs
    try {
      draw()
      const track = output?.manual
      if (track?.readyState === 'live') track.requestFrame()
      const secondary = portrait?.manual
      if (secondary?.readyState === 'live') secondary.requestFrame()
    } catch (error) {
      // An expired video frame can invalidate a draw. Never publish that
      // partial canvas, but keep the next scheduled frame alive.
      if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error
    } finally {
      const now = performance.now()
      if (deadline <= now) deadline = now + frameMs
      if (running) timer = setTimeout(frame, Math.max(1, Math.round(deadline - now)))
    }
  }

  function release(stream = output?.stream) {
    if (portrait?.stream === stream) portrait = undefined
    if (output?.stream === stream) {
      output = undefined
      if (portrait) release(portrait.stream)
    }
    // The audio track belongs to the mixer and may be reused next time.
    stream?.getVideoTracks().forEach((track) => track.stop())
  }

  return {
    start() {
      if (running) return
      running = true
      deadline = performance.now()
      frame()
    },
    stop() {
      running = false
      clearTimeout(timer)
      timer = undefined
      release()
    },
    capture(canvas: HTMLCanvasElement) {
      if (output) throw Error('A capture is already in progress.')
      output = openOutput(canvas)
      return output.stream
    },
    capturePortrait(canvas: HTMLCanvasElement) {
      if (!output || portrait) throw Error('A second canvas requires one active widescreen output.')
      portrait = openOutput(canvas)
      return portrait.stream
    },
    release,
  }
}
