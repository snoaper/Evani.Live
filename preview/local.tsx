import {DynamicWorkspace} from '../src/renderer/src/components/DynamicWorkspace'
import { useProducer } from './Producer'
import { paintScreen, type PortraitLayout } from './portrait'
import { publishVertical } from './verticalUpload'
import { VerticalPreview, verticalDelivery } from './VerticalPreview'
import { formatName, isDual } from './Discovery'
import { FormatCheck } from './FormatCheck'
import { Replays } from './Replays'
import type { Vertical } from './preferences'
import { drawClosedScene, type ProgramMode } from './scenes'
import { useStudioScenes } from './useStudioScenes'
import { createProgramClock } from './programClock'
import { CalendarIcon, Schedules } from './Schedules'
import type { CalendarEvent } from './calendarTypes'
import { isEvent, type ReturnToCalendar } from './lineupCalendar'
import { CameraHandles, CameraLayoutPanel } from '../src/renderer/src/components/CameraFrame'
import type { CameraFrame } from '../src/shared/cameraFrame'
import { drawCamera, drawVideo, useCaptureHealth } from './captureHealth'
import { StudioWindow } from './StudioWindow'
import { senderName } from './windowId'
import { OutputSettings } from './OutputSettings'
import { useBanners } from './Banners'
import { useCameraBackgrounds } from './CameraBackground'
import { TwoCameras } from './TwoCameras'
import { cameraId, validCamera, type CameraSource } from './cameraPair'
import { ProducerKeySettings } from '../src/renderer/src/components/ProducerKeySettings'
import { studioKey } from './studioKey'
import { SpeakingSettings } from '../src/renderer/src/components/SpeakingSettings'
import { studioProfile } from './speakingClient'
import { outputKbps, openingBufferMs } from './output'
import { useMacScreens } from './macScreens'
import { wantsOpeningPoll } from '../src/shared/openingPoll'
import { frameHoldMs, screenSize, type ScreenFrame } from './linkFrames'
import { ScreenSources, LinkedScreen } from './ScreenSources'
import { Review } from './Review'
import { IntroVideo, useIntroLibrary } from './IntroVideo'
import { createIntroPlayer, introTime, introUrl, loadIntro, type IntroStatus } from './introPlayback'
import { YT_CATEGORIES, cleanTags } from '../src/shared/liveShow'
import type { StreamListing } from '../src/shared/liveSeo'
import { Chat, useChannel, request, publish } from './channel'
import { ConnectYouTube, YouTubeAccount } from './YouTubeAccount'
import { useLink } from './link'
import { useLinkSound } from './linkSound'
import { createMix, isLinkMicrophone, microphoneInput, missingSamples } from './audio'
import { chunks } from './recovery'
import { read, readDefaults, saveDefaults, saveDraft, saveVerticalLayout } from './preferences'
import type { LivePrivacy } from '../src/shared/liveStream'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StudioHome, type Destination } from '../src/renderer/src/components/StudioHome'
import { LevelMeter } from '../src/renderer/src/components/LevelMeter'
import { applyPreset, cleanLayout, presetOf, type LayoutBox, type LayoutPreset } from '../src/shared/liveLayout'
import sunrise from './sunrise.png'
import './demo.css'

type Input = 'mic' | 'camera'
type Source = { stream: MediaStream; video?: HTMLVideoElement }
type Inputs = { mic?: Source; camera?: CameraSource; second?: CameraSource }
const stop = (s?: Source) => s?.stream.getTracks().forEach((t) => t.stop())
function Studio() {
  const account = useChannel()
  const yt = account.channel
  const [sending, setSending] = useState(false)
  const [published, setPublished] = useState<StreamListing>()
  const [starting, setStarting] = useState(false)
  const [audience, setAudience] = useState('')
  const [startWithPoll, changePoll] = useState(true)
  const live = sending || !!yt?.phase
  const locked = live || starting
  const [info, setInfo] = useState(read)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [calendarFocus, setCalendarFocus] = useState<ReturnToCalendar>()
  const [calendarVisit, changeCalendarVisit]=useState(0)
  function showCalendar(result?:ReturnToCalendar) {
    setCalendarFocus(result)
    changeCalendarVisit(n=>n+1)
    setCalendarOpen(true)
  }
  const [replayOpen, setReplayOpen] = useState(false)
  // Keep the planned format while moving between studio panels.
  const [reviewFormat, setReviewFormat] = useState<Vertical>()
  function reviewEvent(event: CalendarEvent) {
    if (!yt?.accountRevision || !event.canUse || locked) return
    selectEvent({ event, revision: yt.accountRevision })
    setCalendarOpen(false)
    setNotice('')
    setAudience(event.madeForKids ? 'kids' : 'general')
    setPanel('review')
  }
  const [selection, selectEvent] = useState<{ event: CalendarEvent; revision: string }>()
  const scheduled = selection?.event
  function detach() {
    selectEvent(undefined)
    setAudience('')
  }
  useEffect(() => {
    if (!selection || !yt?.accountRevision || selection.revision === yt.accountRevision || locked) return
    detach()
    setPanel('')
    setNotice('YouTube connection changed. Choose the scheduled stream again.')
  }, [selection, yt?.accountRevision, locked])
  const [panel, setPanel] = useState('')
  useEffect(() => {
    if (yt?.pending || yt?.channel) setPanel((current) => (current === 'connect' ? '' : current))
  }, [yt?.pending, yt?.channel])
  const [activeFormat, setActiveFormat] = useState<Vertical>()
  const format = activeFormat ?? reviewFormat ?? info.vertical
  const lastVertical = useRef<Exclude<Vertical, 'off'>>(info.vertical === 'off' ? 'custom' : info.vertical)
  useEffect(() => {
    if (format !== 'off') lastVertical.current = format
  }, [format])
  const custom = format === 'custom' || format === 'portrait'
  const [portraitCanvas] = useState(() => document.createElement('canvas'))
  const portraitRef = useRef(portraitCanvas)
  const screenAspect = useRef(16 / 9)
  const [movingPortrait, setMovingPortrait] = useState<PortraitLayout>()
  const portrait = movingPortrait ?? info.portrait
  const portraitFrame = useRef(portrait)
  portraitFrame.current = portrait
  function changePortrait(value: PortraitLayout, commit: boolean) {
    if (!commit) return setMovingPortrait(value)
    setMovingPortrait(undefined)
    setInfo((old) => ({ ...old, portrait: value }))
  }

  const panelRef = useRef<HTMLElement>(null)
  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: 'nearest' })
  }, [panel])
  const [queue, setQueue] = useState('')
  const [notice, setNotice] = useState('')
  const reviewedAccount = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (panel !== 'review') {
      reviewedAccount.current = undefined
      return
    }
    if (!yt?.accountRevision) return
    if (reviewedAccount.current && reviewedAccount.current !== yt.accountRevision) {
      setPanel('')
      setAudience('')
      setNotice('YouTube connection changed. Check the channel and review again.')
    }
    reviewedAccount.current = yt.accountRevision
  }, [panel, yt?.accountRevision])
  const [sources, setSources] = useState<Inputs>({})
  const inputs = useRef<Inputs>({})
  const [layout, setLayout] = useState(cleanLayout({ camera: { on: false } }))
  const [dragFrame, setDragFrame] = useState<CameraFrame>()
  const [pan, setPan] = useState(false)
  const frame = dragFrame ?? info.frame
  const cameraFrame = useRef(frame)
  cameraFrame.current = frame
  const changeFrame = (value: CameraFrame, commit: boolean) => {
    if (commit) {
      setInfo((old) => ({ ...old, frame: value }))
      setDragFrame(undefined)
    } else setDragFrame(value)
  }
  useEffect(() => {
    if (panel !== 'layout') {
      setPan(false)
      setDragFrame(undefined)
    }
  }, [panel])
  const [mode, setMode] = useState<ProgramMode>('normal')
  const cameraOnly = mode === 'cameraOnly'
  const twoCameras = mode === 'twoCameras'
  const [picture, setPicture] = useState<HTMLImageElement>()
  const [level, setLevel] = useState<number | null>(null)
  const [bypass, setBypass] = useState(false)
  const [audioStats, setAudioStats] = useState('')
  const [pending, setPending] = useState<Partial<Record<Input, boolean>>>({})
  const [recording, setRecording] = useState(false)
  const intro = useIntroLibrary(locked || recording)
  const [opening, setOpening] = useState<IntroStatus | null>(null)
  const repaint = useRef<() => void>(() => {})
  const [clock] = useState(() => createProgramClock(() => repaint.current()))
  const [sample] = useState(() => {
    const img = new Image()
    img.src = sunrise
    return img
  })
  const [player] = useState(() => createIntroPlayer(setOpening, () => repaint.current(), setNotice))
  const previewing = opening?.phase === 'preview'
  const onProgram = !!opening && !previewing
  const previousIntro = useRef(intro.clip?.id)
  useEffect(() => {
    const changed = previousIntro.current !== intro.clip?.id
    previousIntro.current = intro.clip?.id
    if (previewing && (locked || panel === 'review' || changed)) player.stop()
    if (changed && panel === 'review' && !locked) {
      setPanel('')
      setNotice('Intro video changed. Check the selection and review again.')
    }
  }, [intro.clip?.id, locked, panel, player, previewing])
  useEffect(() => {
    if (sending && yt?.phase === 'Live') player.live()
  }, [sending, yt?.phase, player])
  useEffect(() => () => player.stop(), [player])
  const [download, setDownload] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const liveUpload = useRef<ReturnType<typeof publish> | null>(null)
  useEffect(() => () => liveUpload.current?.dispose(), [])
  useEffect(() => {
    if (yt?.phase === 'Live' && yt.encoderLastProgressAt) liveUpload.current?.recovered(yt.encoderLastProgressAt)
  }, [yt?.phase, yt?.encoderLastProgressAt])
  const mix = useRef<ReturnType<typeof createMix> | null>(null)
  const device = info.device
  const setDevice = (id: string) => setInfo((old) => ({ ...old, device: id }))
  const [saved, setSaved] = useState(readDefaults)
  const verticalSaved = saved?.vertical === format && JSON.stringify(saved.portrait) === JSON.stringify(portrait)
  function savePortrait() {
    const next = { ...info, vertical: format, portrait }
    try {
      setSaved(saveVerticalLayout(next))
      setInfo(next)
      setReviewFormat(undefined)
      setNotice('')
      return true
    } catch {
      setNotice('Could not save the vertical layout. Check available browser storage.')
      return false
    }
  }
  useEffect(() => {
    const refresh = () => setSaved(readDefaults())
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deskLevel, setDeskLevel] = useState<number | null>(null)
  const [active, setActive] = useState('sample')
  const [fileName, setFileName] = useState('')
  const link = useLink(active.startsWith('link:') ? active.slice(5) : '')
  const [guidedSound,setGuidedSound] = useState<string>()
  const mac = useMacScreens(guidedSound ?? active, (id) => setActive((old) => (old === id ? 'sample' : old)), setNotice)
  const macSource = mac.screens.find((s) => s.id === active)
  const { painted, ...cadence } = useCaptureHealth(sources.camera?.video, macSource?.video)
  const linked = guidedSound === undefined && active.startsWith('link:')
  const pc = useLinkSound(link.watch, mix.current, linked && !mac.muted)
  const desktop = linked ? pc.connected : !!mac.audio
  function desktopState() {
    if (desktop && info.desktopGain === 0) return { short: 'Gain is zero', detail: 'Desktop gain is zero' }
    if (linked) return pc
    if (mac.audio) {
      if (mac.trackMuted) return { short: 'Paused', detail: 'Screen audio paused' }
      return { short: 'Mac sound', detail: 'Screen audio · ' + mac.audio.name }
    }
    if (mac.selected) return { short: 'Muted', detail: 'Desktop muted' }
    if (macSource)
      return { short: 'No screen audio', detail: 'No audio track. Share the screen again with Share audio if offered.' }
    return { short: mac.muted ? 'Muted' : 'No screen', detail: '' }
  }
  const { short: desktopLabel, detail: desktopStatus } = desktopState()
  function screenPanel() {
    setPanel('screens')
  }
  async function pickMac() {
    if (mac.sound) audio()
    const id = await mac.add()
    if (id) {
      choose(id)
      setPanel('')
    }
  }
  const source = macSource
    ? macSource.name
    : active === 'image'
      ? fileName
      : active === 'sample'
        ? 'Sunrise test picture'
        : 'Evani Link · ' + (link.peers.find((p) => p.id === active.slice(5))?.name ?? 'Reconnecting')
  const [extension, setExtension] = useState('webm')
  const restore = async () => {
    const parts = await chunks('read')
    if (!parts.length) return
    const type = parts[0].type
    setExtension(type.includes('mp4') ? 'mp4' : 'webm')
    setDownload(URL.createObjectURL(new Blob(parts, { type })))
  }
  useEffect(() => {
    void restore().catch(() => setNotice('Recording storage unavailable.'))
  }, [])
  useEffect(() => {
    const refresh = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((list) =>
          setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')),
        )
        .catch(() => {})
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    const visible = () => {
      if (!document.hidden) {
        refresh()
        void mix.current?.ctx.resume().catch(() => {})
        for (const s of mac.screens) void s.video.play().catch(() => {})
        for (const s of Object.values(inputs.current)) void s?.video?.play().catch(() => {})
      }
    }
    const leaving = (event: BeforeUnloadEvent) => {
      if (liveUpload.current || recorder.current?.state === 'recording' || starting) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('beforeunload', leaving)
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', refresh)
      window.removeEventListener('beforeunload', leaving)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [starting, mac.screens])
  const mic = !!sources.mic
  const camera = !!sources.camera
  const forCamera = useCameraBackgrounds(
    [sources.camera, sources.second].flatMap((source) => source ? [source.video] : []),
  )
  const background = forCamera(sources.camera?.video, twoCameras ? 'Camera 1 background' : undefined)
  const secondBackground = forCamera(sources.second?.video, 'Camera 2 background')
  const banners = useBanners(yt?.channel || '', locked || recording, format === 'center')
  const producer = useProducer({
    booking:{
      channelName:yt?.channel,channelId:yt?.channelId||'',accountRevision:yt?.accountRevision,
      selected:scheduled,studio:info,
      updateStudio:(title,description)=>setInfo(old=>({...old,title,description})),
      finish:(result)=>{
        const {item}=result
        if(isEvent(item)&&item.id===scheduled?.id){
          if(!item.canUse || !yt?.accountRevision)detach()
          else selectEvent({event:item,revision:yt.accountRevision})
        }
        setPanel('')
        showCalendar(result)
      }
    },
    program: canvas, portrait: custom ? portraitRef : undefined, setupLocked: locked || recording || !!opening,
    sound:setGuidedSound, channel:yt?.channelId || '', background:background.video,
    shareWindow: async () => { if (mac.sound) audio(); return mac.add() },
    mix, canvas: format === 'portrait' ? portraitRef : canvas,
    onAir:sending, live:sending && yt?.phase === 'Live',
    mic:mic && info.gain > 0 && !pending.mic, hold:onProgram?'Paused · intro':mode==='break'?'Paused · break':'',
    share: macSource?.id, eventId: scheduled?.id,
    title:published?.title ?? scheduled?.title ?? info.title, accountRevision:yt?.accountRevision,
    camera:sources.camera?.video, screens:mac.screens,
  })
  // Warn about the routing, never a quiet moment in a working audio feed.
  const noStreamAudio = (!mic || info.gain === 0) && (!desktop || mac.trackMuted || info.desktopGain === 0)
  const audioWarning = 'No stream audio. Check mic or desktop.'
  const quality = info.height + 'p · 30 fps'
  const kbps = outputKbps(info.height, info.rate)
  const scene = mode !== 'normal' ? mode : camera ? 'cameraCorner' : 'full'
  const programName = twoCameras ? 'Two cameras' : cameraOnly ? 'Camera only' : mode === 'break' ? 'Break' : source
  useEffect(() => {
    try {
      saveDraft(info)
    } catch {
      setNotice('Storage full. Changes apply to this session only.')
    }
  }, [info])
  useEffect(
    () => () => {
      for (const input of Object.values(inputs.current)) stop(input)
      void mix.current?.ctx.close()
    },
    [],
  )
  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download)
    },
    [download],
  )
  function audio() {
    if (!mix.current) {
      mix.current = createMix()
      mix.current.settings(info.voice, info.gain, info.desktopGain, bypass)
    }
    void mix.current.ctx.resume().catch(() => setNotice('Resume audio by clicking a device.'))
    return mix.current
  }
  useEffect(() => {
    if (sources.mic) return audio().attach(sources.mic.stream, 'mic')
  }, [sources.mic])
  useEffect(() => {
    const input = sources.mic?.stream.getAudioTracks()[0]
    const output = mix.current?.out.stream.getAudioTracks()[0]
    setAudioStats('')
    if (!input || !output) return
    const update = () => {
      const capture = missingSamples(input)
      const program = missingSamples(output)
      const parts = []
      if (capture !== null) parts.push('Mic ' + capture.toLocaleString())
      if (program !== null) parts.push('Mix ' + program.toLocaleString())
      setAudioStats(parts.length ? 'Missing samples · ' + parts.join(' · ') : '')
    }
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [sources.mic])
  useLayoutEffect(() => {
    if (mac.audio) return audio().attach(mac.audio.stream, 'desktop')
  }, [mac.audio])
  useEffect(() => {
    if (!mic && !desktop) {
      setLevel(null)
      setDeskLevel(null)
      mix.current?.tick(false)
      return
    }
    const graph = audio()
    graph.settings(info.voice, info.gain, info.desktopGain, bypass)
    let showMeter = false
    const timer = setInterval(() => {
      const meters = graph.tick(info.duck && mic && desktop)
      // Ducking still runs every 50 ms. Limit whole-studio updates to 10 Hz.
      showMeter = !showMeter
      if (!showMeter) return
      setLevel(mic ? meters.voice : null)
      setDeskLevel(desktop ? meters.desktop : null)
    }, 50)
    return () => clearInterval(timer)
  }, [info.voice, info.gain, info.desktopGain, info.duck, mic, desktop, bypass])
  function choose(id: string) {
    producer.manual()
    if (id.startsWith('link:') && !mac.muted) {
      try {
        audio()
      } catch {
        mac.setMuted(true)
        setNotice('PC sound is unavailable. The picture can still be used.')
      }
    }
    setNotice((old) => {
      if (old.startsWith('No new Mac screen')) return ''
      if (!id.startsWith('mac:') && old.startsWith('No audio was included.')) return ''
      return old
    })
    setActive(id)
    setMode('normal')
  }
  function toggleDesktop() {
    if (mac.muted && (linked || mac.selected)) audio()
    mac.setMuted(!mac.muted)
  }
  function release(kind: keyof Inputs) {
    stop(inputs.current[kind])
    delete inputs.current[kind]
    setSources({ ...inputs.current })
    if (kind === 'camera') {
      setLayout((l) => applyPreset(l, 'full'))
      setMode((old) => (old === 'cameraOnly' || old === 'twoCameras' ? 'break' : old))
    } else if (kind === 'second') {
      setMode((old) => (old === 'twoCameras' ? 'cameraOnly' : old))
    }
  }
  // Camera 2 belongs only to the split scene. Never persist its device or
  // implicitly authorize it as another source for Director.
  useLayoutEffect(() => {
    if (!twoCameras && inputs.current.second) release('second')
  }, [twoCameras])
  function showPair(first: CameraSource, second: CameraSource) {
    producer.manual()
    inputs.current.camera = first
    inputs.current.second = second
    setSources({ ...inputs.current })
    setLayout((old) => cleanLayout({ camera: { on: true } }, old))
    setNotice('')
    setMode('twoCameras')
    setPanel('')
  }
  useLayoutEffect(() => {
    if (!sources.camera) return
    const first = sources.camera
    const other = twoCameras ? sources.second : undefined
    const firstId = cameraId(first.stream) ?? ''
    const otherId = cameraId(other?.stream) ?? ''
    function check() {
      if (inputs.current.camera !== first) return
      if (!other) {
        release('camera')
        return
      }
      if (inputs.current.second !== other) return
      if (!validCamera(first, firstId)) {
        release('camera')
        setNotice('Camera 1 disconnected. Switched to Break.')
      } else if (!validCamera(other, otherId)) {
        release('second')
        setNotice('Camera 2 disconnected. Showing camera 1 only.')
      }
    }
    const tracks = [...first.stream.getVideoTracks(), ...(other?.stream.getVideoTracks() ?? [])]
    for (const track of tracks) track.addEventListener('ended', check)
    const timer = other ? setInterval(check, 500) : undefined
    return () => {
      for (const track of tracks) track.removeEventListener('ended', check)
      clearInterval(timer)
    }
  }, [twoCameras, sources.camera, sources.second])
  async function enable(kind: Input, micId = device) {
    if (pending[kind]) return false
    setNotice('')
    setPending((old) => ({ ...old, [kind]: true }))
    let stream: MediaStream | undefined
    try {
      const md = navigator.mediaDevices
      if (!md?.getUserMedia) throw Error('Capture is unavailable in this Codex browser. Use a local image instead.')
      if (kind === 'mic') audio()
      const label = devices.find((d) => d.deviceId === micId)?.label ?? ''
      stream = await md.getUserMedia({
        video:
          kind === 'camera'
            ? { frameRate: { ideal: 30, max: 30 }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : false,
        audio: kind === 'mic' ? microphoneInput(micId, label) : false,
      })
      const mainTrack = kind === 'mic' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0]
      if (!mainTrack) throw Error('No matching track was returned.')
      // Browser permissions can hide device names until the track opens.
      // Match the actual track before changing a default input.
      if (kind === 'mic' && !isLinkMicrophone(label) && isLinkMicrophone(mainTrack.label)) {
        const constraints = microphoneInput(micId, mainTrack.label)
        if (constraints !== true) await mainTrack.applyConstraints(constraints)
      }
      const input: Source = { stream }
      if (kind !== 'mic') {
        const v = document.createElement('video')
        v.muted = true
        v.playsInline = true
        v.srcObject = stream
        await v.play()
        input.video = v
      }
      if (!stream.active) throw Error('The device stopped.')
      stop(inputs.current[kind])
      if (input.video) inputs.current.camera = { stream, video: input.video }
      else inputs.current.mic = input
      setSources({ ...inputs.current })
      if (kind === 'mic') {
        setDevice(micId)
        void md
          .enumerateDevices()
          .then((list) =>
            setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')),
          )
          .catch(() => {})
        mainTrack.onended = () => {
          if (inputs.current.mic === input) release('mic')
        }
      }
      return true
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop())
      setNotice(kind + ' unavailable · ' + (e instanceof Error ? e.message : 'Check permissions.'))
      return false
    } finally {
      setPending((old) => ({ ...old, [kind]: false }))
    }
  }
  async function toggleCamera() {
    if (panel === 'twoCameras') setPanel('')
    producer.manual()
    if (camera) release('camera')
    else if (await enable('camera')) {
      setLayout((l) => cleanLayout({ camera: { on: true } }, l))
      setMode('normal')
    }
  }
  const library = useStudioScenes({
    setup: { kind: scene, screenBox: layout.screen.box, frame, portrait },
    active, sourceName: source, picture, peers: link.peers, screens: mac.screens,
    camera: sources.camera, second: sources.second, panel, setPanel,
    busy: !!pending.camera,
    override: !!(producer.shot || producer.poster || opening),
    apply(saved, screen, feeds) {
      setNotice('')
      if (screen) choose(screen)
      else producer.manual()
      // Break, like its built-in, keeps the primary camera ready behind the slate.
      if (saved.kind !== 'break') {
        for (const old of [inputs.current.camera, inputs.current.second]) {
          if (old && !feeds.includes(old)) stop(old)
        }
        inputs.current.camera = feeds[0]
        inputs.current.second = feeds[1]
        setSources({ ...inputs.current })
      }
      setDragFrame(undefined)
      setMovingPortrait(undefined)
      setInfo((old) => ({ ...old, frame: saved.frame, portrait: saved.portrait }))
      const on = !!inputs.current.camera
      setLayout((old) => cleanLayout({
        screen: { box: saved.screenBox },
        camera: { on, box: saved.frame.box, crop: saved.frame.crop },
      }, old))
      setMode(saved.kind === 'full' || saved.kind === 'cameraCorner' ? 'normal' : saved.kind)
    },
  })
  const namedScene = library.selected !== scene && !opening && !producer.shot && !producer.poster
    ? library.list.find((item) => item.id === library.selected)?.name
    : undefined
  function previewName() {
    if (opening) return 'Intro → ' + programName
    if (producer.poster) return 'Today’s agenda'
    if (producer.shotName) return (producer.guided ? 'Lineup · ' : 'Director · ') + producer.shotName
    if (mode !== 'normal') return (namedScene || programName) + (desktop ? ' · Desktop audio on' : '')
    const label = namedScene ? namedScene + ' · ' + source : source
    return active.startsWith('link:') && link.signalInfo ? label + ' · ' + link.signalInfo : label
  }
  async function pickScene(id: string) {
    if (library.pick(id)) return
    if (id === 'twoCameras') {
      if (twoCameras) producer.manual()
      setPanel('twoCameras')
      return
    }
    if (panel === 'twoCameras' || (twoCameras && panel === 'layout')) setPanel('')
    producer.manual()
    if (id === 'break') {
      setMode('break')
      return
    }
    if (id === 'full') {
      await arrange('full')
      return
    }
    if (!['cameraOnly', 'cameraCorner'].includes(id)) return
    if (!camera && !(await enable('camera'))) return
    // Scene switching never overwrites the editable picture-in-picture geometry.
    setLayout((l) => (l.camera.on ? l : cleanLayout({ camera: { on: true } }, l)))
    setMode(id === 'cameraOnly' ? 'cameraOnly' : 'normal')
    if (panel === 'layout') setPanel('')
  }
  async function arrange(id: LayoutPreset) {
    producer.manual()
    if (id === 'full') release('camera')
    else if (!camera && !(await enable('camera'))) return
    const next = applyPreset(layout, id)
    if (id !== 'full')
      changeFrame({ box: next.camera.box, crop: { ...frame.crop, zoom: 1, focusX: 0.5, focusY: 0.5 } }, true)
    setLayout(next)
    setMode('normal')
  }
  useLayoutEffect(() => {
    const el = canvas.current!,
      ctx = el.getContext('2d')!,
      w = el.width,
      h = el.height
    const vertical = custom ? portraitCanvas.getContext('2d', { alpha: false }) : null
    if (vertical && (portraitCanvas.width !== h || portraitCanvas.height !== w)) {
      portraitCanvas.width = h
      portraitCanvas.height = w
    }
    function draw(media: HTMLVideoElement | HTMLImageElement | ScreenFrame, box: LayoutBox | null) {
      const { width: vw, height: vh } =
        media instanceof HTMLVideoElement
          ? { width: media.videoWidth, height: media.videoHeight }
          : media instanceof HTMLImageElement
            ? { width: media.naturalWidth, height: media.naturalHeight }
            : screenSize(media)
      if (!vw || !vh) return
      screenAspect.current = vw / vh
      // Render from the raw screen, before it is letterboxed or overlaid with the wide camera.
      if (vertical && !player.video) paintScreen(vertical, media, screenAspect.current, portraitFrame.current)
      const { x, y, w: bw, h: bh } = box ?? { x: 0, y: 0, w: 1, h: 1 }
      const scale = Math.min((bw * w) / vw, (bh * h) / vh)
      ctx.drawImage(media, x * w + (bw * w - vw * scale) / 2, y * h + (bh * h - vh * scale) / 2, vw * scale, vh * scale)
    }
    function paintBanner() {
      banners.paint(ctx, w, h)
      if (vertical) banners.paint(vertical, h, w)
    }
    function composite() {
      ctx.fillStyle = '#101821'
      ctx.fillRect(0, 0, w, h)
      if (vertical) {
        vertical.fillStyle = '#101821'
        vertical.fillRect(0, 0, h, w)
      }
      const video = player.video
      if (video) {
        drawVideo(video, (ready) => draw(ready, null))
        if (vertical) paintScreen(vertical, el, w / h, { ...portraitFrame.current, crop: 0, x: 0.5, y: 0.5 })
        return
      }
      // A directed take only substitutes pixels. The selected desktop sound,
      // microphone, manual layout and camera framing stay exactly as they were.
      if (mode!=='break' && producer.poster) {
        ctx.drawImage(producer.poster.wide,0,0,w,h)
        if(vertical)vertical.drawImage(producer.poster.vertical,0,0,h,w)
        return
      }
      if(mode!=='break' && producer.shot){
        const {kind,video}=producer.shot
        if(kind==='camera') {
          drawClosedScene(ctx,'cameraOnly',video,w,h)
          if(vertical)drawClosedScene(vertical,'cameraOnly',video,h,w)
        } else drawVideo(video,ready=>draw(ready,null))
        paintBanner()
        return
      }
      if (drawClosedScene(ctx, mode, background.video, w, h, secondBackground.video)) {
        if (vertical) drawClosedScene(vertical, mode, background.video, h, w, secondBackground.video)
        if (mode === 'cameraOnly' || mode === 'twoCameras') paintBanner()
        return
      }
      if (active.startsWith('link:')) {
        const latest = link.frame.current
        if (latest && latest.id === active.slice(5) && performance.now() - latest.at < frameHoldMs)
          draw(latest.image, layout.screen.box)
        else {
          ctx.fillStyle = 'white'
          ctx.textAlign = 'center'
          ctx.font = '500 ' + h / 20 + 'px system-ui'
          ctx.fillText('Screen paused', w / 2, h / 2)
          if (vertical) paintScreen(vertical, el, w / h, { ...portraitFrame.current, crop: 0, x: 0.5, y: 0.5 })
        }
      } else if (macSource) {
        drawVideo(macSource.video, (ready) => draw(ready, layout.screen.box))
      } else draw((active === 'image' ? picture : null) ?? sample, layout.screen.box)
      drawCamera(ctx, background.video, cameraFrame.current, w, h)
      if (vertical)
        drawCamera(
          vertical,
          background.video,
          { box: portraitFrame.current.camera, crop: cameraFrame.current.crop },
          h,
          w,
        )
      paintBanner()
    }
    function frame() {
      composite()
      painted()
    }
    repaint.current = frame
    // Hide the last desktop frame before the browser paints the new
    // Camera only or Break label. The encoder still follows its 30 fps clock.
    if ((mode !== 'normal' || producer.shot || producer.poster) && !player.video) composite()
  }, [producer.shot, producer.poster, background.video, secondBackground.video, banners.paint, layout, sources, picture, mode, info.height, active, macSource, player, painted, sample, custom, portraitCanvas])
  useLayoutEffect(() => {
    clock.start()
    return () => clock.stop()
  }, [clock])
  async function goLive(listing: StreamListing, playIntro: boolean, verticalStreamId?: string) {
    if (
      !yt?.channel ||
      yt.pending ||
      !audience ||
      !listing.title.trim() ||
      locked ||
      recording ||
      account.busy ||
      intro.busy ||
      intro.clip === undefined
    )
      return
    banners.hide()
    setStarting(true)
    setNotice('')
    player.stop()
    let stream: MediaStream | undefined,
      secondary: MediaRecorder | undefined,
      id = ''
    setActiveFormat(format)
    try {
      if (isDual(format) && !scheduled) throw Error('Use Find stream to select the event in YouTube Studio.')
      if (format === 'custom' && !verticalStreamId)
        throw Error('Choose and confirm the separate vertical key in Review.')
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/mp4'].find((t) => window.MediaRecorder?.isTypeSupported(t))
      if (!mimeType) throw Error('This browser cannot encode video for YouTube.')
      const mixer = audio()
      // Check and paint the opening frame, and gate all live sound, before
      // capturing anything or creating an event at YouTube.
      if (playIntro && intro.clip?.enabled) {
        const video = await loadIntro(introUrl(intro.clip.id)).catch(() => {
          throw Error('Intro could not be played. Replace or disable it before going live.')
        })
        player.prepare(video, mixer)
      }
      if (custom && !portraitCanvas.getContext('2d'))
        throw Error('Vertical canvas unavailable. Check your output format.')
      repaint.current()
      const sound = mixer.out.stream.getAudioTracks()[0]
      const settings = { mimeType, videoBitsPerSecond: kbps * 1000, audioBitsPerSecond: 160000 }
      let secondaryStream: MediaStream | undefined
      if (format === 'custom') {
        const pair = clock.captureDual(canvas.current!, portraitCanvas, sound)
        stream = pair.wide
        secondaryStream = pair.portrait
        try {
          secondary = new MediaRecorder(secondaryStream, settings)
        } catch {
          throw Error('Cannot encode the 9:16 feed. Try 720p or use a YouTube Fit or Crop layout.')
        }
      } else {
        stream = clock.capture(format === 'portrait' ? portraitCanvas : canvas.current!)
        stream.addTrack(sound)
      }
      const primaryStream = stream
      const renew = () => new MediaRecorder(primaryStream, settings)
      const r = renew()
      const result = await request('start', {
        confirm: 'GO LIVE',
        ...(secondary && { verticalStreamId, confirmVertical: 'USE VERTICAL ENCODER' }),
        senderName: senderName(),
        latency: info.latency,
        rate: info.rate,
        accountRevision: reviewedAccount.current,
        introId: intro.clip?.id ?? null,
        mp4: mimeType === 'video/mp4',
        title: listing.title,
        description: listing.description,
        tags: listing.tags.join(', '),
        scheduled: scheduled ? { id: scheduled.id, version: scheduled.version } : undefined,
        useAssignedStream: scheduled?.bound === true,
        categoryId: scheduled ? '' : info.categoryId,
        thumbnail: scheduled ? '' : info.thumbnail,
        height: info.height,
        privacy: scheduled?.privacy ?? info.visibility,
        madeForKids: audience === 'kids',
        openingPoll: wantsOpeningPoll(startWithPoll, audience !== 'general'),
      })
      id = result.id
      if (secondary && result.vertical !== true)
        throw Error('Vertical encoder unavailable. Check Vertical canvas → Encoder in Studio, then refresh the event.')
      liveUpload.current = publish({
        recorder: r,
        renew,
        id,
        generation: result.generation ?? 0,
        vertical: !!secondary && result.vertical === true,
        startVertical: (generation) => {
          try {
            const next = generation === 0 ? secondary : secondaryStream && new MediaRecorder(secondaryStream, settings)
            if (next) return publishVertical(next, id, setNotice, openingBufferMs, generation, true)
          } catch {
            void request('verticalStop', { id, generation }).catch(() => {})
            setNotice('Vertical output could not reconnect. Widescreen is still running.')
          }
        },
        finish: (error) => {
          liveUpload.current = null
          setActiveFormat(undefined)
          player.stop()
          if (stream) clock.release(stream)
          changePoll(true)
          setSending(false)
          setPublished(undefined)
          if (scheduled) detach()
          setReviewFormat(undefined)
          setNotice(error)
        },
        status: setQueue,
        startupMs: openingBufferMs,
      })
      player.encoding()
      setPublished(listing)
      setSending(true)
      setPanel('')
    } catch (e) {
      setActiveFormat(undefined)
      player.stop()
      if (stream) clock.release(stream)
      if (id) void request('stop', { id }).catch(() => {})
      setNotice(e instanceof Error ? e.message : 'Could not start YouTube.')
    } finally {
      setStarting(false)
    }
  }
  function record() {
    banners.hide()
    player.stop()
    setPanel('')
    setNotice('')
    let take: MediaStream | undefined
    try {
      if (custom && !portraitCanvas.getContext('2d'))
        throw Error('Vertical canvas unavailable. Check your output format.')
      repaint.current()
      const stream = (take = clock.capture(custom ? portraitCanvas : canvas.current!))
      stream.addTrack(audio().out.stream.getAudioTracks()[0])
      const type = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) =>
        MediaRecorder.isTypeSupported(t),
      )
      if (!type) throw Error('Recording is unavailable in this browser.')
      const r = new MediaRecorder(stream, {
        mimeType: type,
        videoBitsPerSecond: kbps * 1000,
        audioBitsPerSecond: 160000,
      })
      void chunks('clear').catch(() => setNotice('Storage unavailable.'))
      setDownload('')
      r.ondataavailable = (e) => {
        if (e.data.size)
          void chunks('write', e.data).catch(() => {
            setNotice('Recording storage full. Save your take.')
            if (r.state === 'recording') r.stop()
          })
      }
      r.onstop = () => {
        clock.release(stream)
        void restore().catch(() => setNotice('Could not restore the recording.'))
        setActiveFormat(undefined)
        setRecording(false)
      }
      r.onerror = () => setNotice('Recording interrupted. Check browser support.')
      r.start(1000)
      recorder.current = r
      setActiveFormat(format)
      setRecording(true)
    } catch (e) {
      if (take) clock.release(take)
      setNotice(e instanceof Error ? e.message : 'Recording unavailable.')
    }
  }
  function navigate(to: Destination) {
    if (scheduled && to === 'details' && !locked) {
      showCalendar()
      setPanel('')
      return
    }
    if (live && to === 'details') {
      setNotice('Stream details are locked for this broadcast.')
      return
    }
    if (to === 'fullPreview') {
      void canvas.current?.requestFullscreen().catch(() => setNotice('Full screen unavailable.'))
      return
    }
    setPanel(to === 'settings' && panel === 'settings' ? '' : to)
  }
  async function image(file?: File, thumbnail = false) {
    if (!file) return
    const url = URL.createObjectURL(file)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      if (thumbnail) {
        const c = document.createElement('canvas')
        c.width = 1280
        c.height = 720
        const scale = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight)
        const w = img.naturalWidth * scale,
          h = img.naturalHeight * scale
        const ctx = c.getContext('2d')!
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h)
        const jpeg = c.toDataURL('image/jpeg', 0.93)
        setInfo((old) => ({ ...old, thumbnail: jpeg }))
      } else {
        choose('image')
        setFileName(file.name)
        setPicture(img)
        setMode('normal')
      }
    } catch {
      setNotice('Cannot open this image. Choose a PNG or JPEG.')
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  const banner = (
    <>
      <YouTubeAccount account={account} locked={locked || recording} open={() => setPanel('connect')} />{' '}
      {opening && (
        <span className="ev-intro-now">
          {opening.phase === 'interrupted' ? (
            <strong role="alert">Intro stopped · Live inputs held</strong>
          ) : opening.phase === 'preparing' || opening.phase === 'waiting' ? (
            <span>Intro ready · Waiting for YouTube</span>
          ) : (
            <span>
              {previewing ? 'Intro preview' : 'Intro'} · {introTime(opening.remaining)} left
            </span>
          )}
          {!starting && (
            <button type="button" onClick={player.stop}>
              {previewing ? 'Stop preview' : opening.phase === 'interrupted' ? 'Cut to stream' : 'Skip intro'}
            </button>
          )}
        </span>
      )}
      {sending && yt?.phase === 'Live' && yt.dvr != null && <span> · DVR {yt.dvr ? 'on' : 'off'}</span>}
      {activeFormat === 'portrait' && <span> · 9:16 only</span>}
      {activeFormat === 'custom' && (
        <span role="status">
          {' '}· {recording ? '9:16 recording' : starting ? 'Preparing both feeds' : verticalDelivery(yt)}
        </span>
      )}
      {(activeFormat === 'fit' || activeFormat === 'center') && (
        <span> · {recording ? 'Widescreen recording' : 'Widescreen feed · Check 9:16 in YouTube Studio'}</span>
      )}
      {yt?.verticalIssue && <span role="alert"> · {yt.verticalIssue}</span>}
      {queue && <span role="status"> · {queue}</span>}
      {yt?.phase === 'Live' && yt.deliveryIssue && <span role="alert"> · {yt.deliveryIssue}</span>}
      {sending && !onProgram && noStreamAudio && (
        <span className="ev-audio-status" role="status">
          {' '}
          · {audioWarning}
        </span>
      )}
      {yt?.error && yt.error !== notice && yt.error !== yt.connectionNotice && <span role="alert">{yt.error}</span>}{' '}
      {download && (
        <a style={{ color: '#7fffd4' }} href={download} download={'Evani Live.' + extension}>
          Save recording
        </a>
      )}{' '}
      {link.hint && (
        <span role="status" className="ev-link-help">
          {link.hint} <button onClick={link.reconnect}>Retry</button>
        </span>
      )}
      {notice && (
        <span role="alert" onClick={() => setNotice('')}>
          {notice}
        </span>
      )}
    </>
  )
  return (
    <>
      <StudioHome
        watchUrl={sending && yt?.watchUrl ? yt.watchUrl : null}
        chat={<Chat key={live ? 'broadcast' : 'offline'} state={yt ?? undefined} />}
        subscribers={yt?.subscribers}
        viewers={yt?.viewers}
        inline={
          panel &&
          !library.editor && !['review', 'screens', 'layout', 'settings', 'twoCameras'].includes(panel) && (
            <section className="ev-sheet ev-inline" ref={panelRef}>
              <div>
                <header>
                  <strong>
                    {
                      {
                        settings: 'Output quality',
                        details: 'Stream details',
                        guests: 'Guests',
                        mixer: 'Audio mixer',
                        connect: 'Connect YouTube',
                      }[panel]
                    }
                  </strong>
                  <button aria-label="Close" onClick={() => setPanel('')}>
                    ×
                  </button>
                </header>
                {panel === 'connect' && <ConnectYouTube account={account} locked={locked || recording} />}
                {panel === 'details' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      const data = new FormData(e.currentTarget)
                      setInfo({
                        ...info,
                        title: String(data.get('title')),
                        description: String(data.get('description')),
                        tags: cleanTags(data.get('tags')).join(', '),
                        categoryId: String(data.get('categoryId') || ''),
                      })
                      setPanel('')
                    }}
                  >
                    <label>
                      Title
                      <input name="title" defaultValue={info.title} maxLength={100} />
                    </label>
                    <label>
                      Description
                      <textarea name="description" rows={4} defaultValue={info.description} maxLength={5000} />
                    </label>
                    <label>
                      YouTube tags
                      <input
                        name="tags"
                        defaultValue={info.tags}
                        placeholder="Separate keywords with commas"
                        maxLength={500}
                      />
                    </label>
                    <label className="ev-line">
                      Category
                      <select name="categoryId" defaultValue={info.categoryId}>
                        <option value="">Default</option>
                        {YT_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {yt && !yt.videoTags && (
                      <small>
                        Tags and category are saved locally. This server session sends the title, description and
                        thumbnail only.
                      </small>
                    )}
                    <label>
                      Set local thumbnail
                      <input
                        type="file"
                        accept="image/png,image/jpeg"
                        onChange={(e) => void image(e.target.files?.[0], true)}
                      />
                    </label>
                    <button>Save details</button>
                  </form>
                )}
                {panel === 'guests' && (
                  <p>Guest rooms require the Windows Group Studio. No invitations have been sent.</p>
                )}
                {panel === 'mixer' && (
                  <label>
                    Mic gain · {Math.round(info.gain * 100)}%
                    <input
                      type="range"
                      min="0"
                      max="2"
                      step=".05"
                      value={info.gain}
                      onChange={(e) => setInfo({ ...info, gain: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
            </section>
          )
        }
        defaults={{
          busy: locked || recording || !!pending.mic,
          saved: !!saved,
          save: () => {
            try {
              const next = { ...info, vertical: format }
              saveDefaults(next)
              setInfo(next)
              setReviewFormat(undefined)
              setSaved(next)
              setNotice('Defaults saved for new studio tabs.')
            } catch {
              setNotice('Could not save defaults. Check available browser storage.')
            }
          },
          restore: () => {
            const next = readDefaults()
            if (!next) return setNotice('Saved defaults are unavailable.')
            const keepMic = mic && next.device !== device
            setBypass(false)
            setReviewFormat(undefined)
            setInfo(keepMic ? { ...next, device } : next)
            setNotice(keepMic ? 'Defaults restored. Your active microphone was kept.' : 'Defaults restored.')
          },
        }}
        local={{
          producer,
          formatName: formatName[format],
          overrideName: opening
            ? 'Intro'
            : producer.poster
              ? 'Today’s agenda'
              : producer.shotName || (library.hiddenName ? library.hiddenName + ' (shortcut hidden)' : undefined),
          wallpaper:sunrise,
          banner,
          verticalToggle: (
            <button
              type="button"
              className="ev-vertical-toggle"
              aria-pressed={format !== 'off'}
              disabled={locked || recording || calendarOpen || replayOpen}
              title={
                format === 'off'
                  ? 'Activate a vertical layout'
                  : custom
                    ? 'Custom layout selected. Confirm the output in Review. Click to turn it off.'
                    : 'YouTube creates 9:16 from widescreen. Confirm Vertical canvas in Studio. Click to turn it off.'
              }
              onClick={() => setReviewFormat(format === 'off' ? lastVertical.current : 'off')}
            >
              {format === 'off'
                ? 'Activate vertical'
                : format === 'custom'
                  ? 'Dual output'
                  : format === 'portrait'
                    ? '9:16 only'
                    : 'YouTube 9:16'}
            </button>
          ),
          verticalPreview: format !== 'off' && !calendarOpen && !replayOpen && (
            <VerticalPreview
              canvas={custom ? portraitRef : canvas}
              mode={format === 'center' ? 'center' : 'fit'}
              customize={!custom && !locked && !recording ? () => setReviewFormat('custom') : undefined}
              editor={
                custom
                  ? {
                      layout: portrait,
                      aspect: screenAspect,
                      camera,
                      enabled: !opening && !producer.shot && !producer.poster && mode === 'normal',
                      change: changePortrait,
                      save: locked || recording ? undefined : savePortrait,
                      saveDisabled: !!movingPortrait,
                      saved: verticalSaved,
                    }
                  : undefined
              }
            />
          ),
          scheduled: !!scheduled,
          scheduleButton: !live && (
            <>
              <div className="ev-show-pages">
                <button
                  type="button"
                  className="ev-open-schedules"
                  disabled={locked || recording || !!intro.busy}
                  onClick={() => {
                    player.stop()
                    setPanel('')
                    showCalendar()
                  }}
                >
                  <CalendarIcon /> Schedules
                </button>
                <button
                  type="button"
                  className="ev-open-schedules"
                  disabled={locked || recording || !!intro.busy}
                  onClick={() => {
                    player.stop()
                    if (!yt?.channel) {
                      setPanel('connect')
                      return
                    }
                    setPanel('')
                    setReplayOpen(true)
                  }}
                >
                  <svg
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path d="M3 11a9 9 0 1 1 2 7M3 5v6h6" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M11 8l6 4-6 4Z" fill="currentColor" stroke="none" />
                  </svg>
                  Replays
                </button>
              </div>
              {scheduled && (
                <div className="ev-selected-stream">
                  {scheduled.instant
                    ? 'Stream now · ' + scheduled.title
                    : 'Scheduled · ' + new Date(scheduled.start).toLocaleString()}
                  <button onClick={detach} disabled={locked}>
                    Deselect
                  </button>
                </div>
              )}
            </>
          ),
          schedules:
            replayOpen && yt?.channel && yt.accountRevision && !locked && !recording ? (
              <Replays
                key={yt.accountRevision}
                back={() => setReplayOpen(false)}
                allowed={!!yt.captionsGranted}
                channel={yt.channel}
                accountRevision={yt.accountRevision}
                upgrade={() => {
                  setReplayOpen(false)
                  if (!yt.pending && !account.busy) void account.manage('upgradeCaptions')
                }}
              />
            ) : (
              calendarOpen &&
              !locked &&
              !recording && (
                <Schedules
                  key={calendarVisit}
                  channelId={yt?.channelId}
                  focus={calendarFocus}
                  openLineup={producer.openLineup}
                  revision={yt?.calendarRevision}
                  accountRevision={yt?.accountRevision}
                  channel={yt?.channel}
                  details={info}
                  selection={scheduled}
                  back={(events) => {
                    if (scheduled && events) {
                      const updated = events.find((event) => event.id === scheduled.id)
                      if (!updated?.canUse || !yt?.accountRevision) {
                        detach()
                        setNotice('The selected event is unavailable. Check Schedules before going live.')
                      } else {
                        selectEvent({ event: updated, revision: yt.accountRevision })
                        setAudience(updated.madeForKids ? 'kids' : 'general')
                      }
                    }
                    setCalendarOpen(false)
                  }}
                  review={reviewEvent}
                />
              )
            ),
          output: panel === 'settings' && (
            <>
            <ProducerKeySettings request={studioKey} locked={locked || recording} />
            <SpeakingSettings request={studioProfile} mac revision={yt?.accountRevision} channel={yt?.channel} locked={locked || recording} />
            <OutputSettings
              options={{ ...info, vertical: format }}
              scheduled={scheduled}
              update={(patch) => {
                if (patch.vertical !== undefined) setReviewFormat(undefined)
                setInfo((old) => ({ ...old, ...patch }))
              }}
              disabled={recording || locked}
              channel={yt}
              cadence={cadence}
              link={linked ? link.signalInfo : ''}
            />
            </>
          ),
          recording,
          introActive: onProgram,
          back: () => setPanel(''),
          sidePanel:
            library.editor ? library.editor : panel === 'screens' ? (
              <ScreenSources
                peers={link.peers}
                status={link.status}
                active={mode === 'normal' ? active : ''}
                live={live}
                pending={mac.pending}
                screens={mac.screens}
                sound={mac.sound}
                includeSound={mac.setSound}
                stop={mac.remove}
                choose={(id) => {
                  choose(id)
                  setPanel('')
                }}
                back={() => setPanel('')}
                localPicker={() => void pickMac()}
              />
            ) : panel === 'twoCameras' || (panel === 'layout' && twoCameras) ? (
              <TwoCameras
                key={sources.camera?.stream.id ?? 'new'}
                primary={sources.camera}
                second={twoCameras ? sources.second : undefined}
                portrait={custom}
                live={live}
                onReady={showPair}
                onSingle={() => void pickScene('cameraOnly')}
                onClose={() => setPanel('')}
              />
            ) : panel === 'layout' ? (
              cameraOnly ? (
                <aside className="ev-checkout ev-layout" aria-label="Camera layout">
                  <header>
                    <h2>Camera only</h2>
                    <button aria-label="Close layout" onClick={() => setPanel('')}>
                      ×
                    </button>
                  </header>
                  <p>Your camera fills the picture. Your screen stays hidden. The audio mix stays the same.</p>
                  <button className="ev-record-local" onClick={() => void pickScene('cameraCorner')}>
                    Show screen + camera
                  </button>
                </aside>
              ) : (
                <CameraLayoutPanel
                  frame={frame}
                  active={camera}
                  pan={pan}
                  setPan={setPan}
                  live={live}
                  close={() => setPanel('')}
                  change={changeFrame}
                  busy={!!pending.camera}
                  toggleCamera={() => void toggleCamera()}
                  arrange={(id) => void arrange(id)}
                />
              )
            ) : (
              panel === 'review' && (
                <Review
                  lineup={producer.preflight()}
                  categoryId={info.categoryId}
                  formatCheck={format === 'custom' && (
                    <FormatCheck key={info.height+'-'+kbps} wide={canvas} portrait={portraitRef}
                      disabled={locked || recording || !!opening} bitrate={kbps * 1000} />
                  )}
                  discovery={{
                    mode: format,
                    change: setReviewFormat,
                    channelId: yt?.channelId,
                    accountRevision: yt?.accountRevision,
                    select: reviewEvent,
                  }}
                  scheduled={scheduled}
                  onDetach={detach}
                  channel={yt?.channel}
                  intro={intro.clip}
                  original={{ title: info.title, description: info.description, tags: cleanTags(info.tags) }}
                  localWriter={yt?.localWriter}
                  thumbnail={info.thumbnail}
                  privacy={info.visibility}
                  changePrivacy={(visibility) => setInfo((old) => ({ ...old, visibility }))}
                  audience={audience}
                  setAudience={setAudience}
                  startWithPoll={startWithPoll}
                  changePoll={changePoll}
                  source={namedScene || programName}
                  quality={quality}
                  latency={info.latency}
                  mic={mic}
                  desktop={desktop}
                  camera={camera}
                  micLevel={level}
                  desktopLevel={deskLevel}
                  desktopStatus={noStreamAudio ? audioWarning : desktopStatus}
                  busy={locked || recording || account.busy || !!intro.busy || !!yt?.pending}
                  starting={starting}
                  onBack={() => setPanel('')}
                  onEdit={() => setPanel('details')}
                  onConnect={() => setPanel('connect')}
                  onRecord={record}
                  onGoLive={(listing, first, verticalStreamId) => void goLive(listing, first, verticalStreamId)}
                />
              )
            ),
        }}
        title={published?.title ?? scheduled?.title ?? info.title}
        description={published?.description ?? scheduled?.description ?? info.description}
        thumbnail={scheduled ? undefined : info.thumbnail}
        privacy={scheduled?.privacy ?? info.visibility}
        quality={quality}
        bitrate={
          live && yt && (yt.encoderFps || yt.deliveryIssue)
            ? yt.encoderFps + ' fps encoded · ' + yt.encoderKbps + ' kbps'
            : format === 'custom' ? kbps + ' kbps per feed · ' + (kbps * 2) + ' total' : kbps + ' kbps target'
        }
        chooseLayout={() => setPanel(panel === 'layout' ? '' : 'layout')}
        chooseScreen={() => (panel === 'screens' ? setPanel('') : screenPanel())}
        rail={{
          intro: (
            <>
            {twoCameras ? (
              <div className="ev-pair-backgrounds">
                {background.panel}
                {secondBackground.panel}
              </div>
            ) : camera && background.panel}
            {banners.panel}
            <IntroVideo
              library={intro}
              locked={locked || recording}
              preview={(video) => player.prepare(video)}
              stop={player.stop}
              previewing={previewing}
            />
            </>
          ),
          visibility: scheduled?.privacy ?? info.visibility,
          setVisibility: locked || scheduled ? undefined : (visibility) => setInfo({ ...info, visibility }),
          devices: [
            { id: '', name: 'System default' },
            ...(device && !devices.some((d) => d.deviceId === device)
              ? [{ id: device, name: 'Saved mic · unavailable' }]
              : []),
            ...devices.map((d, i) => ({ id: d.deviceId, name: d.label || 'Mic ' + (i + 1) })),
          ],
          micId: device,
          selectMic: (id) => (mic ? void enable('mic', id) : setDevice(id)),
          voice: info.voice,
          voiceCheck: { bypass, toggle: () => setBypass((current) => !current), audioStats },
          setVoice: (patch) => setInfo((old) => ({ ...old, voice: { ...old.voice, ...patch } })),
          micGain: info.gain,
          desktopGain: info.desktopGain,
          setGain: (which, value) => setInfo((old) => ({ ...old, [which === 'mic' ? 'gain' : 'desktopGain']: value })),
          desktop: !mac.muted,
          desktopTitle: desktopStatus || 'Audio follows the selected screen',
          desktopSource: <small className="ev-follow">Follow screen</small>,
          toggleDesktop,
          duck: info.duck,
          toggleDuck: () => setInfo({ ...info, duck: !info.duck }),
          desktopMeter: (
            <>
              <LevelMeter level={deskLevel} label="Desktop level" test="desktop-meter" />
              <small role="status" title={desktopStatus}>
                {desktopLabel}
              </small>
              {linked && pc.retrySound && (
                <button
                  className="ev-sound-retry"
                  title="Check PC sound again without restarting the picture"
                  onClick={() => {
                    audio()
                    pc.retrySound?.()
                  }}
                >
                  Retry sound
                </button>
              )}
            </>
          ),
          sources: (
            <>
              {link.peers.length === 0 && (
                <small title="Enable Share this screen on the paired computer">
                  Evani Link ·{' '}
                  {link.status === 'No shared screens' ? 'Share from Screens on the other PC' : link.status}
                </small>
              )}
              {link.peers.map((peer) => (
                <LinkedScreen
                  key={peer.id}
                  peer={peer}
                  selected={mode === 'normal' && active === 'link:' + peer.id}
                  pick={() => choose('link:' + peer.id)}
                />
              ))}
              {mac.screens.map((s) => (
                <div className="ev-mac-choice" key={s.id}>
                  <button
                    aria-label={s.name}
                    aria-pressed={mode === 'normal' && active === s.id}
                    onClick={() => choose(s.id)}
                    title={s.name}
                  >
                    {s.name}
                  </button>
                  <button aria-label={'Stop sharing ' + s.name} onClick={() => mac.remove(s.id)}>
                    Stop sharing
                  </button>
                </div>
              ))}
              <button disabled={mac.pending} onClick={() => screenPanel()}>
                + Mac screen
              </button>
              <button aria-pressed={mode === 'normal' && active === 'sample'} onClick={() => choose('sample')}>
                Test picture
              </button>
              {picture && (
                <button aria-pressed={mode === 'normal' && active === 'image'} onClick={() => choose('image')}>
                  {fileName}
                </button>
              )}
              <button onClick={() => document.getElementById('ev-image')?.click()}>+ Local image</button>
              <input
                id="ev-image"
                hidden
                type="file"
                accept="image/png,image/jpeg"
                onChange={(e) => void image(e.target.files?.[0])}
              />
            </>
          ),
        }}
        meter={
          <>
            <LevelMeter level={level} test="local-meter" />
            <small>{level === null ? (mic ? 'Reading input…' : 'Off') : (level * 60 - 60).toFixed(1) + ' dBFS'}</small>
          </>
        }
        preview={
          <>
            <canvas
              ref={canvas}
              style={{ width: '100%', display: 'block' }}
              width={(info.height * 16) / 9}
              height={info.height}
            />
            {!opening && !producer.shot && !producer.poster && mode === 'normal' && (camera || panel === 'layout') && (
              <CameraHandles
                frame={frame}
                edit={panel === 'layout'}
                active={camera}
                aspect={(sources.camera?.video?.videoWidth || 16) / (sources.camera?.video?.videoHeight || 9)}
                pan={pan}
                change={changeFrame}
                onEdit={() => setPanel('layout')}
              />
            )}
          </>
        }
        status={
          sending
            ? yt?.phase || 'Sending'
            : locked
              ? starting
                ? 'Starting'
                : 'Finishing'
              : recording
                ? 'Recording'
                : 'Offline'
        }
        onAir={sending}
        stopping={starting || yt?.phase === 'Ending' || yt?.phase === 'Preparing'}
        mic={mic}
        muted={false}
        camera={camera}
        source={previewName()}
        scene={library.selected}
        cameraPair={twoCameras}
        scenes={library.list}
        sceneTools={library.tools}
        busy={{
          scene: !!pending.camera || library.switching,
          review: locked || !!intro.busy,
          'set:mic': pending.mic,
          'layout:cameraOn': pending.camera,
        }}
        ready
        toggleMic={() => (mic ? release('mic') : void enable('mic'))}
        toggleCamera={() => void toggleCamera()}
        navigate={navigate}
        pick={(id) => void pickScene(id)}
        preset={presetOf(layout)}
        arrange={arrange}
        review={() => (recording ? recorder.current?.stop() : setPanel(panel === 'review' ? '' : 'review'))}
        end={() => {
          if (sending) liveUpload.current?.stop()
        }}
      />
    </>
  )
}
function LocalPreview(){
  const [demo, setDemo] = useState(location.hash === '#dynamic-demo')
  if(demo)return <DynamicWorkspace wallpaper={sunrise} close={()=>{
    history.replaceState(null, '', '/')
    setDemo(false)
  }}/>
  return <StudioWindow><Studio /></StudioWindow>
}
createRoot(document.getElementById('root')!).render(<LocalPreview/>)
