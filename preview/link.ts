import { studioHeaders } from './windowId'
import { useEffect, useRef, useState } from 'react'
import { frameHoldMs, screenSize, screenDecoder, type ScreenFrame, linkRetryMs, Pictures } from './linkFrames'
export type Peer = { id: string; name: string }
const request = (path: string, signal: AbortSignal, format?: string) =>
  fetch(path, {
    method: 'POST',
    headers: { ...studioHeaders, ...(format ? { 'X-Evani-Video': format } : {}) },
    signal,
  })

export function useLink(id: string) {
  const [peers, setPeers] = useState<Peer[]>([])
  const [status, setStatus] = useState('Checking…')
  const [signalInfo, setSignalInfo] = useState('')
  const [watch, setWatch] = useState<{ id: string; view: string }>()
  const [hint, setHint] = useState('')
  const [retry, setRetry] = useState(0)
  const frame = useRef<{ id: string; image: ScreenFrame; at: number } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer = 0
    async function refresh() {
      try {
        const response = await request('/sources', AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]))
        if (!response.ok) throw Error()
        const sources: Peer[] = await response.json()
        if (controller.signal.aborted) return
        setPeers(sources)
        setStatus(sources.length ? 'Ready' : 'No shared screens')
      } catch {
        // Discovery can time out while the existing video connection works.
        if (!controller.signal.aborted) setStatus('Unavailable')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000)
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [])

  const missing = !!id && status !== 'Checking…' && status !== 'Unavailable' && !peers.some((p) => p.id === id)
  useEffect(() => {
    setHint('')
    setSignalInfo(id ? 'Connecting…' : '')
    if (!id) return
    if (missing) {
      setSignalInfo('Sharing stopped')
      setHint('Share this screen in Evani Link on the other computer to resume.')
      return
    }
    let stopped = false,
      failures = 0,
      timer = 0,
      frames = 0,
      lastSample = performance.now(),
      lastReceived = lastSample
    let attempt: AbortController | undefined
    let otherTab = false,
      paused = false,
      codecName = '',
      dropped: number | undefined,
      latency: number | undefined
    let h264 = typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined'
    function signalText(image: ScreenFrame, fps?: number) {
      const { width, height } = screenSize(image)
      return (
        width +
        ' × ' +
        height +
        (fps ? ' · ' + fps + ' fps' : '') +
        ' · ' +
        codecName +
        (latency !== undefined ? ' · ' + latency + ' ms' : '') +
        (dropped !== undefined ? ' · ' + dropped.toFixed(1) + '% dropped' : '')
      )
    }
    const clear = () => {
      frame.current?.image.close()
      frame.current = null
    }
    const health = window.setInterval(() => {
      const now = performance.now(),
        latest = frame.current
      const elapsed = now - lastSample,
        gap = now - lastReceived
      if (otherTab || paused) return
      if (latest?.id === id && gap < 2000) {
        const fps = Math.round((frames * 1000) / elapsed)
        setSignalInfo(signalText(latest.image, fps))
        setHint('')
      } else if (gap >= 2000) {
        setSignalInfo(latest ? 'Picture paused · Reconnecting…' : 'Reconnecting…')
        if (gap >= 5000)
          setHint('Check that the PC is still sharing in Evani Link. Retrying the picture automatically.')
        if (gap >= frameHoldMs) clear()
      }
      frames = 0
      lastSample = now
    }, 1000)
    async function watch() {
      if (stopped) return
      const connection = (attempt = new AbortController())
      const { signal } = connection
      const readerTimeout = window.setInterval(() => {
        // Link handles short stalls on the same watch. Only replace a dead watch
        // once its own recovery window has expired.
        if (performance.now() - progress > 33000) connection.abort()
      }, 1000)
      let progress = performance.now()
      const pictures = new Pictures()
      let view = '',
        attached = false
      dropped = latency = undefined
      const decoder = screenDecoder(
        signal,
        (image, codec) => {
          codecName = codec
          frames++
          failures = 0
          progress = lastReceived = performance.now()
          if (!attached && view) {
            setWatch({ id, view })
            attached = true
          }
          if (!frame.current) {
            setSignalInfo(signalText(image))
            setHint('')
          }
          clear()
          frame.current = { id, image, at: lastReceived }
        },
        () => {
          h264 = false
          connection.abort()
        },
        (why) => {
          paused = true
          clear()
          setSignalInfo(why === 'stopped' ? 'Sharing stopped' : 'Screen unavailable')
          setHint('Check Share this screen in Evani Link on the other computer, then retry.')
          connection.abort()
        },
        (ms, loss) => {
          dropped = loss
          latency = ms
        },
      )
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      try {
        const response = await request('/watch/' + id, signal, h264 ? 'annexb' : 'jpeg')
        if (response.status === 409) {
          otherTab = true
          setSignalInfo('Already in use')
          setHint('Another Live viewer is using this screen. Close it to resume here.')
          return
        }
        if (response.status === 404) clear()
        if (!response.ok || !response.body) return
        view = response.headers.get('x-evani-view') || ''
        reader = response.body.getReader()
        const framed = response.headers.get('content-type') === 'application/x-evani-studio-frames'
        while (!signal.aborted) {
          const chunk = await reader.read()
          if (chunk.done) {
            await decoder.flush()
            return
          }
          if (framed) pictures.push(chunk.value, decoder.read)
          else {
            const picture = pictures.push(chunk.value)
            if (picture) decoder.legacy(picture)
          }
        }
      } catch {
        // Retry only after releasing this reader and its lock.
      } finally {
        if (attached) setWatch((old) => (old?.view === view ? undefined : old))
        clearInterval(readerTimeout)
        connection.abort()
        await reader?.cancel().catch(() => {})
      }
    }
    async function acquire() {
      if (stopped) return
      if (navigator.locks) {
        try {
          await navigator.locks.request('evani-link:' + id, { ifAvailable: true }, async (lock) => {
            if (stopped) return
            otherTab = !lock
            if (lock) {
              setHint('')
              await watch()
            } else {
              clear()
              setSignalInfo('In use')
              setHint('This screen is in another Live tab. Switch its source or close that tab to resume here.')
            }
          })
        } catch {
          if (!stopped) setSignalInfo('Reconnecting…')
        }
      } else await watch()
      if (!stopped && !paused) timer = window.setTimeout(acquire, otherTab ? 3000 : linkRetryMs(failures++))
    }
    void acquire()
    return () => {
      stopped = true
      attempt?.abort()
      clearInterval(health)
      clearTimeout(timer)
      clear()
    }
  }, [id, missing, retry])
  return {
    peers,
    status,
    frame,
    signalInfo,
    hint,
    watch: watch?.id === id && !missing ? watch : undefined,
    reconnect: () => setRetry((n) => n + 1),
  }
}
