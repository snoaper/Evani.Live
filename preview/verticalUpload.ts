import { studioHeaders } from './windowId'

const maxChunk = 1024 * 1024
const timeout = 10_000

// The recorders share a mix. The primary owns the event and closes both
// encoders on normal shutdown. Only a separate portrait failure needs a POST.
export function publishVertical(
  recorder: MediaRecorder,
  id: string,
  report: (message: string) => void,
  delayMs: number,
  generation = 0,
  keepTrack = false,
): () => void {
  const path = '/youtube/verticalChunk/' + id + (generation ? '/' + generation : '')
  const started = performance.now()
  const queue: { data: Blob; at: number }[] = []
  const controller = new AbortController()
  const [video] = recorder.stream.getVideoTracks()
  const [audio] = recorder.stream.getAudioTracks()
  let bytes = 0
  let lastData = started
  let sending = false
  let closed = false
  let startup: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined

  function release() {
    if (closed) return
    closed = true
    clearTimeout(watchdog)
    clearTimeout(startup)
    controller.abort()
    queue.length = 0
    video?.removeEventListener('ended', lostTrack)
    audio?.removeEventListener('ended', lostTrack)
    recorder.ondataavailable = recorder.onerror = recorder.onstop = null
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        // A failing recorder can already be shutting down.
      }
    }
    if (!keepTrack) for (const track of recorder.stream.getVideoTracks()) track.stop()
  }

  // A MediaRecorder can continue to emit audio-only blobs after the canvas
  // track ends. That is not a working portrait feed, even if uploads succeed.
  function lostTrack() {
    fail('The browser lost the vertical picture or its audio mix.')
  }

  function fail(reason: string) {
    if (closed) return
    release()
    void fetch('/youtube/verticalStop', {
      method: 'POST',
      headers: studioHeaders,
      body: JSON.stringify(generation ? { id, generation } : { id }),
      signal: AbortSignal.timeout(timeout),
    }).catch(() => {})
    report('Vertical stream stopped. ' + reason)
  }

  // Include the in-flight bytes until acknowledged. If the recorder goes
  // silent there may be no more events to wake the uploader.
  function checkDeadline() {
    if (closed) return
    if (!video || !audio || video.readyState === 'ended' || audio.readyState === 'ended') return lostTrack()
    const age = performance.now() - (queue[0]?.at ?? lastData)
    if (age >= timeout) {
      fail(queue.length ? 'The encoder fell 10 seconds behind.' : 'No video arrived for 10 seconds.')
      return
    }
    clearTimeout(watchdog)
    watchdog = setTimeout(checkDeadline, timeout - age)
  }

  async function drain() {
    sending = true
    try {
      while (!closed && queue.length) {
        let count = 1
        let size = queue[0].data.size
        while (count < queue.length && size + queue[count].data.size <= maxChunk) {
          size += queue[count++].data.size
        }
        const body = count === 1 ? queue[0].data : new Blob(queue.slice(0, count).map((part) => part.data))
        const response = await fetch(path, {
          method: 'POST',
          headers: studioHeaders,
          body,
          signal: controller.signal,
        })
        if (closed) return
        if (!response.ok) return fail('The local encoder stopped accepting video.')
        await response.json()
        checkDeadline()
        if (closed) return
        queue.splice(0, count)
        bytes -= size
      }
    } catch {
      fail('Lost the connection to the local encoder.')
    } finally {
      sending = false
    }
  }

  recorder.onerror = () => fail('The browser stopped supplying video.')
  recorder.onstop = () => fail('The recorder stopped unexpectedly.')
  recorder.ondataavailable = ({ data }) => {
    if (closed || !data.size) return
    checkDeadline()
    if (closed) return
    if (bytes + data.size > 8 * maxChunk || queue.length + Math.ceil(data.size / maxChunk) > 256)
      return fail('The encoder input buffer filled.')
    lastData = performance.now()
    for (let off = 0; off < data.size; off += maxChunk)
      queue.push({ data: data.slice(off, off + maxChunk), at: lastData })
    bytes += data.size
    if (sending || startup !== undefined) return
    const remaining = started + delayMs - performance.now()
    if (remaining > 0) {
      startup = setTimeout(() => {
        startup = undefined
        void drain()
      }, remaining)
    } else void drain()
  }
  video?.addEventListener('ended', lostTrack)
  audio?.addEventListener('ended', lostTrack)
  checkDeadline()
  try {
    if (!closed) recorder.start(250)
  } catch {
    fail('The browser could not start the recorder.')
  }
  return release
}
