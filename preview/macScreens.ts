import { useEffect, useRef, useState } from 'react'

export interface MacScreen {
  id: string
  name: string
  stream: MediaStream
  video: HTMLVideoElement
}
// An approved but hidden window must never become an audio fallback.
export function screenAudio(screens: MacScreen[], active: string) {
  return screens.find((s) => s.id === active && s.stream.getAudioTracks().some((t) => t.readyState === 'live'))
}
// Chromium may expose a private capture handle as the track label. Keep
// source IDs internal and distinguish approved tabs even after one closes.
export function screenName(label: string, screens: Pick<MacScreen, 'name'>[]) {
  const raw = label.trim()
  let base = raw || 'Mac screen'
  if (/^web-contents-media-stream:/i.test(raw)) base = 'Mac tab'
  else if (/^screen:[\d:-]+$/i.test(raw)) base = 'Mac screen'
  else if (/^window:[\d:-]+$/i.test(raw)) base = 'Mac window'
  const taken = new Set(screens.map((s) => s.name))
  let name = base
  for (let n = 2; taken.has(name); n++) name = base + ' (' + n + ')'
  return name
}
function close(s: MacScreen) {
  s.stream.getTracks().forEach((t) => t.stop())
  s.video.pause()
  s.video.srcObject = null
}

// A browser picker is required for a NEW capture. Switching what is shown
// reuses the already-approved tracks. No device ID or permission is stored.
export function useMacScreens(active: string, ended: (id: string) => void, notice: (text: string) => void) {
  const [screens, setScreens] = useState<MacScreen[]>([])
  const [muted, setMuted] = useState(false)
  const [pending, setPending] = useState(false)
  const [sound, setSound] = useState(true)
  const session = useRef(new Map<string, MacScreen>())
  const next = useRef(0)
  const selecting = useRef(false)
  useEffect(() => {
    const list = session.current
    return () => {
      list.forEach(close)
      list.clear()
    }
  }, [])

  function remove(id: string) {
    const source = session.current.get(id)
    if (!source) return
    session.current.delete(id)
    close(source)
    setScreens([...session.current.values()])
    ended(id)
  }
  async function add() {
    if (selecting.current) return
    selecting.current = true
    setPending(true)
    notice('')
    let stream: MediaStream | undefined
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) throw Error('Screen sharing is unavailable in this browser.')
      const includeAudio = sound
      const options = {
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: includeAudio,
        systemAudio: includeAudio ? ('include' as const) : ('exclude' as const),
        windowAudio: includeAudio ? ('window' as const) : ('exclude' as const),
      }
      stream = await navigator.mediaDevices.getDisplayMedia(options)
      const main = stream.getVideoTracks()[0]
      if (!main || main.readyState !== 'live') throw Error('This share has ended.')
      if (!includeAudio) stream.getAudioTracks().forEach((t) => t.stop())
      const track = stream.getAudioTracks().find((t) => t.readyState === 'live')
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      await video.play()
      if (!stream.active || main.readyState !== 'live') throw Error('This share has ended.')
      const id = 'mac:' + ++next.current
      const screen = {
        id,
        name: screenName(main.label, [...session.current.values()]),
        stream,
        video,
      }
      session.current.set(id, screen)
      main.onended = () => remove(id)
      if (includeAudio && track) {
        const refresh = () => setScreens([...session.current.values()])
        track.onended = refresh
        track.onmute = refresh
        track.onunmute = refresh
      } else if (includeAudio) notice('No audio was included. Choose a tab or screen with Share audio enabled.')
      setScreens([...session.current.values()])
      return id
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop())
      if (error instanceof Error && !['AbortError', 'NotAllowedError'].includes(error.name)) notice(error.message)
      else notice('No new Mac screen was shared. Your previous source is unchanged.')
    } finally {
      selecting.current = false
      setPending(false)
    }
  }
  const selected = screenAudio(screens, active)
  const trackMuted = !!selected?.stream.getAudioTracks()[0]?.muted
  return {
    screens,
    pending,
    add,
    remove,
    sound,
    setSound,
    audio: muted ? undefined : selected,
    selected,
    muted,
    setMuted,
    trackMuted,
  }
}
