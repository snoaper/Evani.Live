import type { createMix } from './audio'

export const introFormatError = 'Choose a playable video, such as an H.264 MP4 or WebM.'
export const introUrl = (id: string) => '/intro/media/' + encodeURIComponent(id)

export function introTime(duration: number) {
  const seconds = Math.max(0, Math.ceil(duration))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const pair = (n: number) => String(n).padStart(2, '0')
  return (hours ? hours + ':' + pair(minutes) : String(minutes)) + ':' + pair(seconds % 60)
}

function release(video: HTMLVideoElement) {
  video.pause()
  video.removeAttribute('src')
  video.load()
}

// Resolve only when the browser has actually decoded the first frame.
// Selection, preview and live startup all use the same decoder.
export function loadIntro(url: string, signal?: AbortSignal): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.playsInline = true
    video.preload = 'auto'
    video.loop = false
    const timeout = setTimeout(fail, 15000)
    function clean() {
      clearTimeout(timeout)
      video.onloadeddata = video.onerror = video.onseeked = null
      signal?.removeEventListener('abort', fail)
    }
    function fail() {
      clean()
      release(video)
      reject(Error(introFormatError))
    }
    if (signal?.aborted) return fail()
    signal?.addEventListener('abort', fail, { once: true })
    function ready() {
      if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0)
        return fail()
      clean()
      resolve(video)
    }
    video.onloadeddata = () => {
      if (video.duration !== Infinity) return ready()
      // Some browser-recorded WebM files lack a duration header. Seek to
      // the end to read the final timestamp, then decode frame zero again.
      video.onseeked = () => {
        if (!Number.isFinite(video.duration)) return fail()
        video.onseeked = ready
        video.currentTime = 0
      }
      video.currentTime = 1e10
    }
    video.onerror = fail
    video.src = url
    video.load()
  })
}

export async function inspectIntro(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const video = await loadIntro(url)
    const duration = video.duration
    release(video)
    return duration
  } finally {
    URL.revokeObjectURL(url)
  }
}

export type IntroStatus = {
  phase: 'preparing' | 'waiting' | 'preview' | 'playing' | 'interrupted'
  remaining: number
}

type IntroMix = Pick<ReturnType<typeof createMix>, 'intro'>
type Run = {
  video: HTMLVideoElement
  phase: IntroStatus['phase']
  restore?: () => void
  timer?: ReturnType<typeof setTimeout>
  remaining: number
}

// The same canvas and outgoing audio track stay connected throughout. The
// active clip is an overlay, so changing sources behind it never restarts it.
export function createIntroPlayer(
  update: (status: IntroStatus | null) => void,
  repaint: () => void,
  report: (message: string) => void,
) {
  let run: Run | undefined

  function status(item: Run, phase: Run['phase']) {
    if (run !== item) return
    const remaining = Math.ceil(Math.max(0, item.video.duration - item.video.currentTime))
    if (item.remaining === remaining && item.phase === phase) return
    item.phase = phase
    item.remaining = remaining
    update({ phase, remaining })
  }

  function stop() {
    const item = run
    if (!item) return
    run = undefined
    clearTimeout(item.timer)
    const { video } = item
    video.onended = video.onerror = video.ontimeupdate = null
    video.pause()
    // Put the next picture on the canvas before opening the normal audio bus.
    try {
      repaint()
    } finally {
      item.restore?.()
      release(video)
      update(null)
    }
  }

  function interrupted(item: Run) {
    if (item !== run) return
    clearTimeout(item.timer)
    if (!item.restore) {
      stop()
      report('Could not play the intro. Check the video or replace it.')
      return
    }
    // A decoder error is not permission to reveal a live scene or mic early.
    item.video.pause()
    status(item, 'interrupted')
  }

  function play(item: Run) {
    if (item !== run || item.phase === 'playing') return
    clearTimeout(item.timer)
    const { video } = item
    const phase = item.restore ? 'playing' : 'preview'
    status(item, phase)
    let last = -1
    function progress() {
      if (run !== item || item.phase !== phase || video.currentTime === last) return
      last = video.currentTime
      status(item, phase)
      clearTimeout(item.timer)
      // Detect a decoder that stops advancing. The clip has no time limit.
      item.timer = setTimeout(() => interrupted(item), 10000)
    }
    video.ontimeupdate = progress
    progress()
    void video.play().catch(() => interrupted(item))
  }

  function prepare(video: HTMLVideoElement, mix?: IntroMix) {
    stop()
    let restore: (() => void) | undefined
    try {
      restore = mix?.intro(video)
    } catch {
      release(video)
      throw Error('Could not route intro audio. Check the video and try again.')
    }
    const item: Run = { video, phase: 'preparing', remaining: -1, restore }
    run = item
    video.onended = () => {
      if (item === run && (item.phase === 'preview' || item.phase === 'playing')) stop()
    }
    video.onerror = () => interrupted(item)
    status(item, 'preparing')
    repaint()
    if (!restore) play(item)
  }

  function encoding() {
    if (!run || run.phase !== 'preparing' || !run.restore) return
    const item = run
    // YouTube auto-start needs incoming video. Send the first frame in
    // silence until it reports Live, so viewers don't miss short intros.
    status(item, 'waiting')
    item.timer = setTimeout(() => play(item), 15000)
  }
  return {
    prepare,
    encoding,
    live() {
      if (run?.phase === 'waiting') play(run)
    },
    stop,
    get video() {
      return run?.video
    },
  }
}
