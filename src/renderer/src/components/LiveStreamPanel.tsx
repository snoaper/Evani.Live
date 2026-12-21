// The standalone Evani Live panel hosts the three original studio views.
// Stream a screen, window or game to YouTube Live. Main side:
// src/main/liveStream.ts; shapes and plain words: src/shared/liveStream.ts.
//
// Three tabs (the owner, 2026-12-07): Live Studio (per project: the preview, the controls, the scenes,
// This stream and Readiness, or while live Chat and Health: LiveStudio.tsx), Project Setup (saved for the
// project) and Computer Setup (one for every project on this computer: LiveSetup.tsx). Going live always
// goes through the Review stream step, and ending through a confirm; only the owner's click answers.
// The helpers here (Dynamic screen streaming, the stream size, the screen size, the YouTube sign-in and
// the streaming tool) are used by the setup tabs.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { Project } from '../../../shared/types'
import {
  LATENCY_LABEL,
  LIVE_LATENCIES,
  LIVE_PRIVACIES,
  PRIVACY_HELP,
  PRIVACY_LABEL,
  PRIVACY_NAME,
  PRIVACY_ORDER,
  TAGLINE_MAX,
  TITLE_MAX,
  delayWords,
  phaseWords,
  uptimeWords,
  type LiveConfirm,
  type LiveLatency,
  type LiveLockView,
  type LivePrivacy,
  type LiveResult,
  type LiveScreenSize,
  type LiveSettings,
  type LiveSource,
  type LiveView
} from '../../../shared/liveStream'
import { api, errorText } from '../util'
import { MIC_DEFAULT_ACTION, MIC_MUTE_ACTION, TEST_ACTION, actionForCombo, comboOfKey } from '../../../shared/phoneCam'
import { hiddenCameraIds } from '../../../shared/liveHiddenCameras'
import { presetById } from '../../../shared/liveQuality'
const startTour = () => window.studio.guide()
import { watchLinkText } from '../../../shared/liveWatchLink'
import { isLiveStep } from '../../../shared/liveGoLive'
import { isTypingTarget } from '../../../shared/liveDevices'
const goToProject = () => window.focus()
import type { Destination } from './StudioHome'
import LiveStudio, { EditDetails, EndConfirm, ReviewModal, clockWords, type Act, type Busy, type LiveTab } from './LiveStudio'
import { VerticalStatus } from './WindowsVertical'
import LiveGroup from './LiveGroup'
import { ComputerSetup, ProjectSetup } from './LiveSetup'
import { introCall } from './LiveIntroVideo'
import { musicEngine } from '../liveMusicEngine'
import '../evaniDev.css'
import '../live.css'
import '../liveStudio.css'

/** The stream's watch address in the top bar: click opens the computer's default browser (main's shell.openExternal, never the in-app Browser tab); Copy link copies it. */
function LiveWatchLink({ url, onOpen }: { url: string; onOpen: () => void }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const text = watchLinkText(url) ?? url
  const copy = () => {
    navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1500)
      },
      () => {}
    )
  }
  return (
    <span className="live-watch" data-test="live-watch-wrap">
      <button type="button" className="live-watch-link" onClick={onOpen} title={`${url}\nOpens in your web browser`} data-test="live-watch">
        {text}
      </button>
      <button type="button" className="text-button live-watch-copy" onClick={copy} data-test="live-watch-copy">
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </span>
  )
}

let lastTab: LiveTab = 'studio' // the tab on show stays on show as projects are switched

const TABS: { id: LiveTab; label: string; icon: string }[] = [
  { id: 'studio', label: 'Live Studio', icon: '((•))' },
  { id: 'project', label: 'Project Setup', icon: '⚙' },
  { id: 'computer', label: 'Computer Setup', icon: '🖥' },
  { id: 'group', label: 'Group Studio', icon: '◉' }
]

export default function LiveStreamPanel({ project, visible }: { project: Project; visible: boolean }) {
  const pid = project.id
  const [view, setView] = useState<LiveView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState<Busy>({})
  const got = useRef(Date.now()) // when the last view arrived (the uptime counts on from it)
  const [, tick] = useState(0)
  const [advanced, setAdvanced] = useState(false)
  const [tab, setTabState] = useState<LiveTab>(lastTab)
  // Seed the shared list once, regardless of whether the host opens Setup or Studio first.
  const sceneInit = useRef<string | null>(null)
  useEffect(() => {
    if (!visible || !view?.scene || view.projectId !== pid || view.lockedBy || view.scene.scenesReady || sceneInit.current === pid) return
    sceneInit.current = pid
    void api.liveScene(pid, { op: 'standard' }).catch(() => { sceneInit.current = null })
  }, [pid, visible, view?.scene?.scenesReady, !!view?.scene, !!view?.lockedBy, view?.projectId])
  const setTab = (t: LiveTab) => {
    lastTab = t
    setTabState(t)
  }

  // Both the chat tool and the readiness button lead to the same controls.
  const [locateGoogle, setLocateGoogle] = useState(false)
  const [locateKey, setLocateKey] = useState(false)
  useEffect(() => {
    if (!locateKey || !view || tab !== 'computer') return
    const panel = document.querySelector<HTMLDetailsElement>('[data-test="public-key-panel"]')
    if (panel) {
      panel.open = true
      panel.scrollIntoView({block:'center'})
      setLocateKey(false)
    }
  }, [locateKey, view, tab])
  useEffect(() => api.onGoogleSetup(() => {
    setTab('computer')
    setLocateGoogle(true)
  }), [])
  useEffect(() => {
    if (!locateGoogle || !view || tab !== 'computer') return
    const section = document.querySelector<HTMLElement>('[data-test="lsu-youtube"]')
    if (section) {
      section.scrollIntoView({ block: 'center' })
      setLocateGoogle(false)
    }
  }, [locateGoogle, view, tab])

  const [review, setReview] = useState(false)
  const [ending, setEnding] = useState(false)
  const [details, setDetails] = useState(false)
  const [previewBreak, setPreviewBreak] = useState(false)
  const [ask, setAsk] = useState<{ what: 'share' | 'mic' | 'camera' | 'mixer' | 'health' | 'chat' | 'studio' | 'fullPreview'; n: number } | undefined>(undefined)
  const [projectPage, setProjectPage] = useState<{n:number; sub:'setup'|'planner'|'scripts'; sheet?:'branding'|'scenes'|'deck'|'intro'}>()
  useEffect(() => {
    musicEngine.attach(pid)
    const refresh = () => { void introCall({ kind: 'get' }).catch(() => undefined) }
    const unsubscribe = api.onIntroChanged(refresh)
    refresh()
    return unsubscribe
  }, [pid])
  useEffect(() => api.onNavigate(page => {
    if (page === 'guests') { setTab('group'); return }
    if (page === 'advanced') { setAsk(undefined); setAdvanced(true); setTab('studio'); return }
    if (page === 'studio') setAdvanced(false)
    if (page === 'help') { setAdvanced(true); void startTour(); return }
    if (['focus','minimize','maximize','restore'].includes(page)) return
    if (['mic','camera','mixer','health','chat','share'].includes(page)) setAdvanced(true)
    if (page === 'apiKey') setLocateKey(true)
    if (page === 'computer' || page === 'youtube' || page === 'apiKey') {
      setTab('computer')
      setLocateGoogle(page === 'youtube')
      return
    }
    if (page === 'details') { setDetails(true); return }
    if (page === 'project' || page === 'planner' || page === 'scripts' || page === 'branding' || page === 'scenes' || page === 'deck' || page === 'intro') {
      setProjectPage(prev => ({n:(prev?.n ?? 0)+1, sub:page === 'planner' || page === 'scripts' ? page : 'setup',
        sheet:page === 'branding' || page === 'scenes' || page === 'deck' || page === 'intro' ? page : undefined}))
      setTab('project')
      return
    }
    if (page === 'breakPreview' || page === 'endPreview') {
      setTab('studio')
      setPreviewBreak(page === 'breakPreview')
      return
    }
    if (page === 'studio' || page === 'fullPreview' || page === 'share' || page === 'mic' || page === 'camera' || page === 'mixer' || page === 'health' || page === 'chat') {
      setTab('studio')
      setAsk(prev => ({what:page, n:(prev?.n ?? 0)+1}))
    }
  }), [])
  useEffect(() => {
    if (tab !== 'project') setProjectPage(undefined)
    if (tab !== 'studio') setAsk(undefined)
  }, [tab])
  const [narrow, setNarrow] = useState(false)
  // The sticky bar's own height, handed to the panel as --live-head-h (live.css scroll-padding-top / scroll-margin-top): on a
  // narrow panel the bar wraps to several rows, and a button focused or scrolled to must come out from under it, not
  // stay hidden behind it. Measured from the bar itself (it changes with the panel's width and what the bar shows).
  const headWatch = useRef<ResizeObserver | null>(null)
  const headRef = useCallback((head: HTMLElement | null) => {
    headWatch.current?.disconnect()
    headWatch.current = null
    const panel = head?.parentElement
    if (!head || !panel) return
    const set = () => panel.style.setProperty('--live-head-h', `${Math.ceil(head.getBoundingClientRect().height)}px`)
    set()
    headWatch.current = new ResizeObserver(set)
    headWatch.current.observe(head)
  }, [])
  // Narrow (a half-snapped window, about 700 px): sized by the panel's own width, not the window's.
  const panelWatch = useRef<ResizeObserver | null>(null)
  const panelRef = useCallback((el: HTMLDivElement | null) => {
    panelWatch.current?.disconnect()
    panelWatch.current = null
    if (!el) return
    const set = () => setNarrow(el.clientWidth < 900)
    set()
    panelWatch.current = new ResizeObserver(set)
    panelWatch.current.observe(el)
  }, [])
  useEffect(() => setPreviewBreak(false), [pid])
  // The "How to set up" tour points into the Live Studio.
  useEffect(() => {
    const on = (e: Event) => {
      if (isLiveStep((e as CustomEvent).detail)) setTab('studio')
    }
    window.addEventListener('evani:live-step', on)
    return () => window.removeEventListener('evani:live-step', on)
  }, [])

  useEffect(() => {
    let on = true
    setView(null)
    setLoadError('')
    api.liveView(pid).then(
      (v) => {
        if (!on) return
        got.current = Date.now()
        setView(v)
      },
      (e) => on && setLoadError(errorText(e))
    )
    const off = api.onLiveStreamUpdate((v) => {
      if (v.projectId !== pid) return
      got.current = Date.now()
      setView(v)
    })
    return () => {
      on = false
      off()
    }
  }, [pid])

  // The picker's live thumbnails refresh only while this tab is on screen (main stops them after a
  // minute without a visible tab).
  useEffect(() => {
    let on = true
    void api.liveVisible(pid, visible).catch(() => undefined)
    if (visible)
      api.liveRefresh(pid).then(
        (v) => {
          if (!on) return
          got.current = Date.now()
          setView(v)
        },
        () => undefined
      )
    return () => {
      on = false
      void api.liveVisible(pid, false).catch(() => undefined)
    }
  }, [pid, visible])

  const live = view?.phase === 'live'
  useEffect(() => {
    if (!live || !visible) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [live, visible])

  // One action at a time per button; a refusal shows its plain words, success may say a line.
  const act = (key: string, fn: () => Promise<LiveResult | { ok: boolean }>, ok?: string) => {
    if (busy[key]) return
    setBusy((b) => ({ ...b, [key]: true }))
    setError('')
    setSaid('')
    fn()
      .then(
        (r) => {
          if (!r.ok) setError('error' in r && typeof r.error === 'string' ? r.error : 'That didn’t work.')
          else if (ok) setSaid(ok)
          // a step that says what it did (the planner's YouTube steps: "Scheduled on YouTube for …")
          else if ('words' in r && typeof r.words === 'string' && r.words) setSaid(r.words)
        },
        (e) => setError(errorText(e))
      )
      .finally(() => setBusy((b) => ({ ...b, [key]: false })))
  }

  // Hotkeys (set in Computer Setup › Devices): while this tab is on screen, or while this project is live.
  const latest = useRef<{ view: LiveView | null; visible: boolean }>({ view: null, visible })
  latest.current = { view, visible }
  // Scene keys are Windows-wide (main takes them while this tab is open or live); here only when main
  // couldn't (a test copy), so they still work inside the window.
  const hotkeyCount = view ? Object.keys(view.settings.hotkeys).length + (view.scene && !view.scene.keysOn ? view.scene.scenes.filter((x) => x.hotkey).length : 0) : 0
  useEffect(() => {
    if (!hotkeyCount) return
    const onKey = (e: KeyboardEvent) => {
      const { view: v, visible: vis } = latest.current
      if (!v || v.lockedBy || (!vis && v.phase !== 'live')) return
      if (isTypingTarget(document.activeElement as HTMLElement | null)) return // typing: never a shortcut
      const combo = comboOfKey(e)
      const sceneHit = v.scene && !v.scene.keysOn && combo ? v.scene.scenes.find((x) => x.hotkey === combo) : null
      if (sceneHit) {
        e.preventDefault()
        if (sceneHit.id !== v.scene?.sceneId) act('scene', () => api.liveScene(pid, { op: 'pick', id: sceneHit.id }), `Scene: ${sceneHit.name}.`)
        return
      }
      const action = actionForCombo(v.settings.hotkeys, combo)
      if (!action) return
      e.preventDefault()
      if (action.startsWith('cam:')) {
        const id = action.slice(4)
        const spot = v.scene?.layout.camera
        if (hiddenCameraIds(v.camera?.choices ?? [], v.settings.hiddenCameras).has(id)) return // a hidden camera's key does nothing until it is unhidden
        if (!(spot?.on && spot.sourceId === id)) act('camera', () => api.liveSetSource(pid, id), `Hotkey: ${v.camera?.choices.find((c) => c.id === id)?.title ?? 'camera'}.`)
      } else if (action === MIC_MUTE_ACTION) act('set:mic', () => api.liveSetSettings(pid, { mic: !v.settings.mic }), v.settings.mic ? 'Hotkey: microphone off.' : 'Hotkey: microphone on.')
      else if (action === MIC_DEFAULT_ACTION) act('set:mic', () => api.liveSetSettings(pid, { mic: true, micId: null }), 'Hotkey: the default microphone.')
      else if (action.startsWith('mic:')) {
        const id = action.slice(4)
        act('set:mic', () => api.liveSetSettings(pid, { mic: true, micId: id }), `Hotkey: ${v.mics.find((m) => m.id === id)?.name ?? 'microphone'}.`)
      } else if (action === TEST_ACTION) act('camTest', () => api.liveCamTest(pid, 10))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeyCount, pid])

  // While live the camera and microphone keys work from any app (main takes them from Windows); it
  // is told when a text box here has the keyboard, so typing never switches a camera.
  const streamingNow = view?.phase === 'live' || view?.phase === 'starting'
  useEffect(() => {
    if (!streamingNow) return
    let was = false
    const check = () => {
      const now = document.hasFocus() && isTypingTarget(document.activeElement as HTMLElement | null)
      if (now === was) return
      was = now
      void api.liveTyping(now).catch(() => undefined)
    }
    check()
    document.addEventListener('focusin', check)
    document.addEventListener('focusout', check)
    window.addEventListener('focus', check)
    window.addEventListener('blur', check)
    return () => {
      document.removeEventListener('focusin', check)
      document.removeEventListener('focusout', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('blur', check)
      if (was) void api.liveTyping(false).catch(() => undefined)
    }
  }, [streamingNow])

  if (loadError) return <p className="error-line padded">{loadError}</p>
  if (!view) return <p className="muted padded">Loading Evani Live…</p>

  const phase = view.phase
  const streaming = phase === 'live' || phase === 'starting'
  const uptime = live ? view.stats.uptimeS + Math.max(0, Math.floor((Date.now() - got.current) / 1000)) : 0
  // Another project is live (or recording a test video): this project's Live Studio is switched off. It
  // opens no camera, preview or feed, so it can never take the stream's camera away.
  const locked = view.lockedBy ?? null
  const lockLive = !!locked && locked.note.startsWith('Live')
  // a loaded plan (Live Studio › Today's plan) opens on its own scene; otherwise Project Setup's starting scene
  const planId = view.show?.extras.planId
  const planScene = planId ? (view.show?.plans.find((x) => x.id === planId)?.scene ?? null) : null
  const startScene = planScene ?? view.settings.startScene ?? ''
  const status = phase === 'starting' ? { word: 'Connecting', tone: 'connecting' } : live ? { word: `LIVE ${clockWords(uptime)}`, tone: 'live' } : phase === 'stopping' ? { word: 'Ending…', tone: 'connecting' } : phase === 'error' ? { word: 'Stopped', tone: 'offline' } : { word: 'Offline', tone: 'offline' }
  // Main prepares the same opening scene and intro for both Review and Codex.
  const openReview = () => {
    setTab('studio')
    setReview(true)
  }
  const reviewOpen = !locked && ((review && !busy.answer) || view.confirm?.kind === 'goLive')
  const onFix = (what: 'share' | 'mic' | 'youtube') => {
    if (what === 'youtube') return setTab('computer')
    setTab('studio')
    setAdvanced(true)
    setAsk((a) => ({ what, n: (a?.n ?? 0) + 1 }))
  }

  const simple = tab === 'studio' && !advanced && !locked && !view.strip?.missing
  const navigate = (to: Destination) => {
    if (to === 'guests') setTab('group')
    else if (to === 'settings') setTab('computer')
    else if (to === 'project' || to === 'layout') {
      setProjectPage((prev) => ({ n: (prev?.n ?? 0) + 1, sub: 'setup', sheet: to === 'layout' ? 'scenes' : undefined }))
      setTab('project')
    } else if (to === 'details') setDetails(true)
    else if (to === 'advanced') {
      setAsk(undefined)
      setAdvanced(true)
    } else {
      if (to !== 'fullPreview') setAdvanced(true)
      setAsk((prev) => ({ what: to, n: (prev?.n ?? 0) + 1 }))
    }
  }
  return (
    <div className={`live-panel live-v3${simple ? ' ev-simple' : ''}${narrow ? ' ls-narrow' : ''}`} data-test="live-panel" data-phase={phase} data-tab={tab} ref={panelRef}>
      {!simple && <>
      <header className="live-head live-v3-head" data-test="live-head" ref={headRef}>
        <button type="button" className="live-help" onClick={() => startTour()} title="Set up Evani Live with Codex" aria-label="Set up Evani Live" data-test="live-help" data-tour="live-help">
          <span aria-hidden="true">?</span>
        </button>
        <span className={`live-dot ${phase}`} aria-hidden="true" />
        <h2 className="live-v3-title ellipsis" title={`Evani Live · ${project.name}`} data-test="live-title">
          Evani Live · {project.name}
        </h2>
        <span className={`live-v3-status ${status.tone}`} data-test="live-phase">
          {status.tone === 'live' && <span className="live-v3-status-dot" aria-hidden="true" />}
          {status.word}
        </span>
        {streaming && view.watchUrl && watchLinkText(view.watchUrl) && <LiveWatchLink url={view.watchUrl} onOpen={() => act('watch', () => api.liveOpen(pid, 'watch'))} />}
        {view.protect?.on && (
          <span className="live-protect" data-test="live-protect" title={view.protect.held.length ? `Waiting until the stream ends: ${view.protect.held.join(', ')}` : 'Live capture and encoding have priority.'}>
            Stream protected
          </span>
        )}
        <span className="spacer" />
        {/* Reset dynamic display (the owner, 2026-12-08: "Fix itself, and also give me a button"): the side
            panel kept and opened again and the stream showing the part beside it; the stream goes on. */}
        {streaming && view.strip?.resettable && (
          <button
            type="button"
            className={`live-v3-reset${view.strip.missing ? ' warn' : ''}`}
            disabled={!!busy['strip:reset'] || !!view.strip.healing}
            onClick={() => act('strip:reset', () => api.liveStripReset(pid))}
            title="Puts the side panel back, keeps its space beside the stream and makes the stream show the part beside it again. The stream keeps going."
            aria-label="Reset dynamic display"
            data-test="live-strip-reset"
          >
            <span aria-hidden="true">↻</span>
            {view.strip.healing || busy['strip:reset'] ? 'Resetting…' : narrow ? 'Reset display' : 'Reset dynamic display'}
          </button>
        )}
        {streaming || phase === 'stopping' ? (
          <button type="button" className="live-v3-end" disabled={phase === 'stopping' || busy.stop} onClick={() => setEnding(true)} data-test="live-stop">
            <span className="live-v3-end-sq" aria-hidden="true" />
            End stream
          </button>
        ) : tab !== 'group' && (
          <button type="button" className="primary live-v3-go" disabled={!!locked || busy.review} onClick={() => openReview()} data-test="live-head-go" data-tour="live-go">
            <span aria-hidden="true">▶</span> Review &amp; go live
          </button>
        )}
      </header>

      <nav className="live-v3-tabs" role="tablist" aria-label="Evani Live">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`live-v3-tab${tab === t.id ? ' on' : ''}`} onClick={() => {setAdvanced(false); setAsk(undefined); setTab(t.id)}} data-test={`live-tab-${t.id}`}>
            <span className="live-v3-tab-ico" aria-hidden="true">
              {t.icon}
            </span>
            <span className="ellipsis">{t.id === 'studio' && advanced ? 'Simple studio' : t.label}</span>
          </button>
        ))}
        {lockLive && locked && (
          <button type="button" className="live-v3-onair" onClick={() => void goToProject()} title={`Go to ${locked.name}’s stream`} data-test="live-onair-indicator">
            <span className="live-v3-status-dot" aria-hidden="true" />
            <span className="ellipsis">Live · {locked.name}</span>
          </button>
        )}
        {streaming && tab !== 'studio' && (
          <button type="button" className="live-v3-onair" onClick={() => setTab('studio')} title="Back to the stream’s controls" data-test="live-onair-indicator">
            <span className="live-v3-status-dot" aria-hidden="true" />
            <span className="ellipsis">Live · {project.name}</span>
          </button>
        )}
      </nav>
      </>}

      {view.vertical && <VerticalStatus output={view.vertical} open={view.watchUrl ? () => act('studio', () => api.liveOpen(pid, 'studio')) : undefined} />}
      {view.cameraStale && (
        <p className="live-cam-stale" role="status" data-test="live-cam-stale" title="No new camera picture for a few seconds. Evani Live is asking the camera for a fresh picture; the stream keeps going.">
          <span aria-hidden="true">⚠</span>
          <span className="ellipsis">Camera picture stopped updating. Getting it back…</span>
        </p>
      )}
      {streaming && view.strip?.missing && (
        <p className="live-cam-stale" role="status" data-test="live-strip-missing" title={`${view.strip.missing} The stream keeps going.`}>
          <span aria-hidden="true">⚠</span>
          <span className="ellipsis">
            Dynamic display missing. {view.strip.healing ? 'Putting it back…' : view.strip.problem ? 'Press Reset dynamic display.' : 'Putting it back in a moment…'}
          </span>
        </p>
      )}
      {(view.soundWarnings ?? []).map((w) => (
        <p key={w} className="live-cam-stale" role="status" data-test="live-sound-warning" title={w}>
          <span aria-hidden="true">⚠</span>
          <span className="ellipsis">{w}</span>
        </p>
      ))}
      {view.confirm && view.confirm.kind !== 'goLive' && view.confirm.kind !== 'endStream' && <ConfirmCard confirm={view.confirm} busy={!!busy.answer} onAnswer={(yes) => act('answer', () => api.liveAnswer(pid, view.confirm!.id, yes))} />}
      {error && (
        <p className="error-line live-msg" role="alert" data-test="live-error">
          {error}
        </p>
      )}
      {said && !error && <p className="info-line live-msg">{said}</p>}
      {!locked && tab !== 'computer' && view.camera?.test.state === 'recording' && (
        <p className="info-line live-msg" role="status" data-test="live-test-recording">
          Local test video · {view.camera.test.note}
          {view.camera.test.left < view.camera.test.seconds && ` ${view.camera.test.left} s`}
        </p>
      )}
      {view.phaseNote && !view.ended && streaming && <p className="muted small live-msg">{view.phaseNote}</p>}

      <div className="live-v3-body" role="tabpanel" data-test={`live-body-${tab}`}>
        {tab === 'studio' &&
          (locked ? (
            <LiveLockedNote lock={locked} />
          ) : (
            <LiveStudio
              view={view}
              pid={pid}
              projectName={project.name}
              visible={visible && tab === 'studio'}
              busy={busy}
              act={act}
              narrow={narrow}
              uptime={uptime}
              previewBreak={previewBreak}
              setPreviewBreak={setPreviewBreak}
              onReview={openReview}
              onEnd={() => setEnding(true)}
              setTab={setTab}
              onEditDetails={() => setDetails(true)}
              onEditScenes={() => navigate('layout')}
              home={simple ? {navigate, status:status.word, dismiss:details || reviewOpen || ending || !!error} : undefined}
              ask={ask}
            />
          ))}
        {tab === 'project' && <ProjectSetup key={projectPage?.n} sub={projectPage?.sub} sheet={projectPage?.sheet} view={view} pid={pid} projectName={project.name} visible={visible} busy={busy} act={act} setTab={setTab} />}
        {tab === 'computer' && <ComputerSetup view={view} pid={pid} visible={visible && tab === 'computer'} busy={busy} act={act} savePower={null} />}
        <LiveGroup visible={tab === 'group'} onAir={streaming || phase === 'stopping'} act={act} />
      </div>

      {reviewOpen && <ReviewModal view={view} pid={pid} act={act} busy={busy} onClose={() => setReview(false)} onFix={onFix} startScene={startScene} />}
      {/* End stream: the tab's own button, or the phone deck's / a script's (asked from main as an endStream
          confirm): the same confirm, and only its End stream click ends the stream */}
      {(ending || view.confirm?.kind === 'endStream') && (
        <EndConfirm
          view={view}
          uptime={uptime}
          onNo={() => {
            setEnding(false)
            if (view.confirm?.kind === 'endStream') act('answer', () => api.liveAnswer(pid, view.confirm!.id, false))
          }}
          onYes={() => {
            setEnding(false)
            if (view.confirm?.kind === 'endStream') act('answer', () => api.liveAnswer(pid, view.confirm!.id, true))
            else act('stop', () => api.liveStop(pid))
          }}
        />
      )}
      {details && <EditDetails view={view} pid={pid} act={act} busy={busy} onClose={() => setDetails(false)} />}
    </div>
  )
}

export function ConfirmCard({ confirm, busy, onAnswer }: { confirm: LiveConfirm; busy: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <section className="live-confirm" role="alertdialog" aria-labelledby="live-confirm-q" data-test="live-confirm" data-kind={confirm.kind}>
      {confirm.image && <img className="live-confirm-img" src={confirm.image} alt="Preview" />}
      <div className="live-confirm-body">
        <h3 id="live-confirm-q">{confirm.question}</h3>
        {confirm.detail.length > 0 && (
          <ul>
            {confirm.detail.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
        <div className="row wrap">
          <button className="primary" disabled={busy} onClick={() => onAnswer(true)} data-test="live-confirm-yes">
            {confirm.yes}
          </button>
          <button disabled={busy} onClick={() => onAnswer(false)} data-test="live-confirm-no">
            {confirm.no}
          </button>
        </div>
      </div>
    </section>
  )
}


// "Dynamic screen streaming" (Windows, a screen wider than 16:9: src/main/liveStripCore.ts; stored as
// `strip`, once called "Panels beside the stream"): while live the screen keeps its size, its
// right-hand strip is kept for the chat, the mentions and the stream deck, and only the 16:9 part on
// the left is streamed. The Layout preview shows that part as soon as it is ticked (liveScreenCrop.ts).
export function StripRow({ view, pid, busy, act, quality = true }: { view: LiveView; pid: string; busy: Busy; act: Act; quality?: boolean }) {
  const z = view.strip
  const want = view.settings.strip
  const [name, setName] = useState(want?.name ?? '')
  useEffect(() => setName(want?.name ?? ''), [want?.name])
  if (!z || !want)
    return view.quality && quality ? (
      <div className="live-strip" data-test="live-strip">
        <QualityRow view={view} pid={pid} busy={busy} act={act} />
      </div>
    ) : null
  const set = (patch: Partial<LiveView['settings']['strip']>) => act('set:strip', () => api.liveSetSettings(pid, { strip: { ...want, ...patch } }))
  const streaming = view.phase === 'live' || view.phase === 'starting'
  const size = (s: { width: number; height: number } | null) => (s ? `${s.width} × ${s.height}` : '')
  // the stream's own size (while live: what is really sent), so the strip's screen area isn't taken for it
  const streamSize = /^\d+p\d+$/.test(view.quality?.current ?? '') ? (view.quality?.current ?? '').replace(/^(\d+p)(\d+)$/, '$1 · $2 fps') : ''
  let line: string
  if (!z.possible) line = z.screen ? `This screen (${size(z.screen)}) has no room beside a 16:9 picture, so the panels’ strip isn’t used here.` : 'Pick a screen or window to share to use this.'
  else if (z.held) line = z.words
  else if (!want.on) line = 'Off: going live shares the whole screen, and the screen size option below applies.'
  else line = `When you go live, the right ${z.stripWidth} px of your ${size(z.screen)} screen is kept for your panels: mentions along the top, your stream deck in the corner and the chat down the side. Maximised windows fill the ${size(z.region)} part on the left, which is all the stream shows${streamSize ? `, scaled to the stream’s ${streamSize}` : ''}. Your screen’s size never changes, and the strip comes back when the stream ends.`
  const who = want.name || z.channel || ''
  return (
    <div className="live-strip" data-test="live-strip">
      <div className="live-strip-row">
        <label className="row small live-strip-on">
          <input type="checkbox" checked={want.on} disabled={busy['set:strip'] || !z.possible} onChange={(e) => set({ on: e.target.checked })} data-test="live-strip-on" />
          Dynamic screen streaming
        </label>
        {z.possible && want.on && (
          <label className="live-strip-name small">
            <span className="muted">Mentions of</span>
            <input
              type="text"
              value={name}
              placeholder={z.channel ?? 'your chat name'}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() !== want.name && set({ name: name.trim() })}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              data-test="live-strip-name"
            />
          </label>
        )}
      </div>
      {quality && <QualityRow view={view} pid={pid} busy={busy} act={act} />}
      <p className="small muted live-strip-line" title={line}>
        {line}
        {z.possible && want.on && !z.held && who ? ` Messages with “@${who.replace(/^@+/, '')}” show at the top.` : ''}
        {streaming && !z.held && want.on && z.possible ? ' Applies from the next stream.' : ''}
      </p>
      {z.fullscreen && (
        <p className="small live-strip-warn" role="status" data-test="live-strip-fullscreen">
          A full-screen app is running. Full-screen games cover the whole screen, panels included, and ignore the strip. Play in a window (maximised) to keep the panels beside it; the stream still shows only the left part.
        </p>
      )}
      {z.problem && <p className="small live-strip-warn">{z.problem}</p>}
      {(z.held || z.leftover) && (
        <div className="row small">
          <button type="button" className="ghost small" disabled={busy['strip:restore']} onClick={() => act('strip:restore', () => api.liveStripRestore(pid))} data-test="live-strip-restore">
            Restore my screen
          </button>
          <span className="muted">{z.held ? 'Gives the strip back now; the stream goes on, showing your whole screen.' : 'Part of your screen may still be kept from an earlier stream.'}</span>
        </div>
      )}
      {!z.ready && z.possible && want.on && <p className="small muted">The dynamic display helper is missing. Reinstall the plugin to restore it.</p>}
    </div>
  )
}

// The stream's size: one YouTube preset (360p30 … 1440p60; the screen is scaled to it) and its bitrate, which
// follows by itself. What this PC or the delay mode can't carry is greyed out, with why. While live a new
// size restarts the stream for a second or two (src/main/liveStream.ts applyQualityNow). Viewer rewind
// (DVR) is chosen here too: YouTube won't change it on a live broadcast, so it is greyed while live.
export function QualityRow({ view, pid, busy, act }: { view: LiveView; pid: string; busy: Busy; act: Act }) {
  const q = view.quality
  if (!q) return null
  const streaming = view.phase === 'live' || view.phase === 'starting'
  const pick = (id: string) => {
    const pr = presetById(id)
    if (pr) act('set:quality', () => api.liveSetSettings(pid, { height: pr.height, fps: pr.fps }))
  }
  const why = [...new Set(q.choices.filter((c) => !c.enabled && c.why).map((c) => c.why as string))]
  return (
    <div className="live-quality" data-test="live-quality">
      <div className="live-quality-row">
        <label className="live-quality-size small">
          <span className="muted">Stream size</span>
          <select value={q.current} disabled={busy['set:quality']} title={q.words} onChange={(e) => pick(e.target.value)} data-test="live-quality-size">
            {q.choices.map((c) => (
              <option key={c.id} value={c.id} disabled={!c.enabled} title={c.why ?? undefined}>
                {c.label}
                {c.enabled ? '' : ' (not available)'}
              </option>
            ))}
          </select>
        </label>
        <label className="row small live-quality-dvr" title={q.dvrWords ?? 'Viewers can pause and rewind the live stream'}>
          <input type="checkbox" checked={q.dvr} disabled={q.dvrLocked || busy['set:dvr']} onChange={(e) => act('set:dvr', () => api.liveSetSettings(pid, { dvr: e.target.checked }))} data-test="live-dvr" />
          Let viewers rewind (DVR)
        </label>
      </div>
      <p className="small muted live-quality-line" data-test="live-quality-line">
        {q.applying ?? q.words}
        {streaming && !q.applying ? ' A new size restarts the stream for a second or two.' : ''}
      </p>
      {q.dvrWords && (
        <p className="small muted live-quality-line" data-test="live-dvr-note">
          {q.dvrWords}
        </p>
      )}
      {why.map((w) => (
        <p key={w} className="small muted live-quality-line" data-test="live-quality-why">
          Greyed out: {w}
        </p>
      ))}
    </div>
  )
}

// "Screen size while live" (Windows only): the shared screen, or the screen the shared window is
// on, switched to the picked size while live and put back when the stream ends (src/main/liveDisplayCore.ts).
// Only the fallback now: shown with the panels' strip off, or on a screen with no room for one.
const RECOMMENDED_SIZE = { width: 2560, height: 1440 }
const sizeText = (s: { width: number; height: number }) => `${s.width} × ${s.height}`
export function ScreenSizeRow({ view, pid, busy, act }: { view: LiveView; pid: string; busy: Busy; act: Act }) {
  const z = view.screenSize
  if (!z) return null
  const want = view.settings.screenSize
  const same = (a: { width: number; height: number }, b: { width: number; height: number }) => a.width === b.width && a.height === b.height
  const offered = z.sizes.some((s) => same(s, want))
  const set = (patch: Partial<LiveScreenSize>) => act('set:screenSize', () => api.liveSetSettings(pid, { screenSize: { ...want, ...patch } }))
  const streaming = view.phase === 'live' || view.phase === 'starting'
  const now = z.current ? ` (now ${sizeText(z.current)}${z.current.hz > 1 ? `, ${z.current.hz} Hz` : ''})` : ''
  let line: string
  if (!z.monitor) line = 'Pick a screen or window to share to use this.'
  else if (z.changed) line = `${z.monitor} is at ${sizeText(want)} while you’re live; it goes back when the stream ends.`
  else if (want.on && z.sizes.length && !offered) line = `${z.monitor} doesn’t offer ${sizeText(want)}, so it stays as it is. Pick another size.`
  else {
    const which = z.viaWindow ? `${z.monitor}, the screen the shared window is on` : z.monitor
    line = `${want.on ? 'Switches' : 'When ticked, switches'} ${which}${now} when you go live. Its own size comes back when the stream ends.${streaming && want.on ? ' Applies from the next stream.' : ''}`
  }
  return (
    <div className="live-screensize" data-test="live-screensize">
      <div className="live-screensize-row">
        <label className="live-screensize-pick">
          <span className="small muted">Screen size while live</span>
          <select
            value={sizeText(want)}
            disabled={busy['set:screenSize']}
            onChange={(e) => {
              const [w, h] = e.target.value.split(' × ').map(Number)
              if (w > 0 && h > 0) set({ on: true, width: w, height: h })
            }}
            data-test="live-screensize-pick"
          >
            {!offered && <option value={sizeText(want)}>{sizeText(want)}{z.sizes.length ? ' (not offered by this screen)' : ''}</option>}
            {z.sizes.map((s) => (
              <option key={sizeText(s)} value={sizeText(s)}>
                {sizeText(s)}
                {same(s, RECOMMENDED_SIZE) ? ' (16:9, recommended)' : ''}
                {z.current && same(s, z.current) ? ' (now)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="row small live-screensize-on">
          <input type="checkbox" checked={want.on} disabled={busy['set:screenSize']} onChange={(e) => set({ on: e.target.checked })} data-test="live-screensize-on" />
          Switch to it when I go live
        </label>
      </div>
      <p className="small muted">{line}</p>
    </div>
  )
}

// Quick connect: the owner pastes a Google API key; main checks it with YouTube and keeps it
// encrypted (src/main/youtubeApiKeyCore.ts). The box is emptied as soon as the key is sent, and only a
// masked hint ever comes back. "How to get your key" puts a fixed guide in the project's chat (no AI).
function YouTubeKey({ view, pid }: { view: LiveView; pid: string }) {
  const y = view.youtube
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [problem, setProblem] = useState('')
  const [enable, setEnable] = useState(false)
  const [said, setSaid] = useState('')
  const [checking, setChecking] = useState(false)
  const [guideBusy, setGuideBusy] = useState(false)
  const busy = checking || y.keyBusy
  const showForm = !y.apiKey || replacing

  const connect = (e: FormEvent) => {
    e.preventDefault()
    const sent = key
    if (!sent.trim() || busy) return
    setKey('') // never kept in the window once sent
    setProblem('')
    setEnable(false)
    setSaid('')
    setChecking(true)
    api
      .liveApiKeyConnect(sent)
      .then(
        (r) => {
          if (r.ok) {
            setReplacing(false)
            setSaid('Connected. Google accepted the key.')
          } else {
            setProblem(r.error)
            setEnable(!!r.enable)
          }
        },
        (err) => setProblem(errorText(err))
      )
      .finally(() => setChecking(false))
  }
  const remove = () => {
    setProblem('')
    setSaid('')
    api.liveApiKeyRemove().then(
      (r) => (r.ok ? setReplacing(false) : setProblem(r.error)),
      (err) => setProblem(errorText(err))
    )
  }
  const guide = () => {
    if (guideBusy) return
    setGuideBusy(true)
    setProblem('')
    setSaid('')
    api
      .liveApiKeyGuide(pid)
      .then(
        (r) => (r.ok ? setSaid('Follow the steps in the guide.') : setProblem(r.error)),
        (err) => setProblem(errorText(err))
      )
      .finally(() => setGuideBusy(false))
  }
  const guideButton = (
    <button type="button" onClick={guide} disabled={guideBusy} title="Open the step-by-step guide">
      How to get your key
    </button>
  )

  return (
    <div className="live-key" data-test="live-yt-key">
      <h5 className="live-yt-sub">Public data only</h5>
      {y.apiKey && !replacing ? (
        <>
          <div className="live-key-row">
            <span className="live-key-hint" title={`Saved key: ${y.apiKey}`} data-test="live-yt-key-hint">
              {y.apiKey}
            </span>
            <button type="button" onClick={() => setReplacing(true)}>
              Replace
            </button>
            <button type="button" onClick={remove}>
              Remove
            </button>
            {guideButton}
          </div>
          {y.keyStatus && <p className="small" data-test="live-yt-key-status">{y.keyStatus}</p>}
        </>
      ) : null}
      {showForm && (
        <form className="live-key-row" onSubmit={connect}>
          <input
            type="password"
            className="live-key-input"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="AIza…"
            aria-label="Google API key"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            data-test="live-yt-key-input"
          />
          <button type="submit" className="primary" disabled={busy || !key.trim()}>
            {busy ? 'Checking…' : 'Check & connect'}
          </button>
          {replacing ? (
            <button type="button" onClick={() => setReplacing(false)} disabled={busy}>
              Cancel
            </button>
          ) : (
            guideButton
          )}
        </form>
      )}
      {!y.apiKey && <p className="muted small">Reads the live chat and viewer counts. Checked with YouTube before it’s kept, then stored encrypted on this computer for Evani Live only.</p>}
      {problem && (
        <p className="error-line small" role="alert" data-test="live-yt-key-error">
          {problem}{' '}
          {enable && (
            <button type="button" className="live-key-enable" onClick={() => void api.liveOpen(pid, 'enableApi').catch(() => undefined)}>
              Turn it on
            </button>
          )}
        </p>
      )}
      {said && <p className="muted small">{said}</p>}
    </div>
  )
}

// The standard Google flow and optional public-data key have different purposes.
export function YouTubeConnect({ view, pid, busy, act }: { view: LiveView; pid: string; busy: Busy; act: Act }) {
  const y = view.youtube
  const onAir = ['live','starting','stopping'].includes(view.phase)
  const failed = y.connectionState === 'failed' || y.connectionState === 'expired'
  const connected = y.signedIn && !y.expired && !failed
  return (
    <div className="google-panel" data-test="live-youtube">
      <div className="google-row">
        <div>
          <strong>{connected ? y.channel || 'YouTube account' : y.expired ? 'Reconnect to YouTube' : 'Stream with your YouTube channel'}</strong>
          <p className="small muted">
            {connected ? 'Connected on this computer.' : 'Ask Codex to “Connect Google to Evani Live” or use the button here. Review YouTube access in your browser.'}
          </p>
        </div>
        {y.busy ? (
          <button type="button" disabled={y.connectionState === 'select_client'} onClick={() => act('cancelGoogle', () => api.liveCancelGoogle())}>
            Cancel sign-in
          </button>
        ) : !connected && (
          <button type="button" className="primary" data-test="live-yt-signin" disabled={busy.signIn || onAir}
            onClick={() => act('signIn', () => api.liveSignIn())}>
            {y.expired ? 'Reconnect Google' : 'Connect Google'}
          </button>
        )}
        {y.signedIn && !y.busy && (
          <button type="button" disabled={busy.signOut || onAir} onClick={() => act('signOut', () => api.liveSignOut())}>
            Sign out
          </button>
        )}
      </div>
      {y.note && <p className={failed ? 'error-line small' : 'muted small'} role="status" data-test="google-note">{y.note}</p>}
      {!connected && (
        <details open={!y.hasClient || failed} data-test="google-setup">
          <summary>{y.hasClient ? 'Google client settings' : 'First time on this computer?'}</summary>
          <p className="small">If you have a Google Desktop OAuth file, choose it when prompted. Evani Live saves it encrypted on this PC. Never paste the file or a sign-in code into chat.</p>
          <ol className="small">
            <li>In Google Cloud, select or create a project and enable YouTube Data API v3.</li>
            <li>Set up the consent screen. If the project is in testing, add your account as a test user.</li>
            <li>Create a <b>Desktop app</b> OAuth client and download the JSON. {y.signedIn && 'Sign out before replacing your existing client. '}Return here and click <b>{y.hasClient ? 'Use another client' : 'Connect Google'}</b>.</li>
          </ol>
          <div className="row wrap">
            <button type="button" onClick={() => act('youtubeApi', () => api.liveOpen(pid, 'youtubeApi'))}>YouTube API settings ↗</button>
            <button type="button" onClick={() => act('setup', () => api.liveOpen(pid, 'setup'))}>Google Cloud credentials ↗</button>
            {y.hasClient && !y.signedIn && <button type="button" disabled={busy.client || y.busy || onAir} onClick={() => act('client', () => api.livePickClient())}>Use another client</button>}
          </div>
        </details>
      )}
      <details data-test="public-key-panel">
        <summary>Optional API key for public chat and viewer counts</summary>
        <YouTubeKey view={view} pid={pid} />
      </details>
    </div>
  )
}

// Computer Setup › the streaming tool and the local delay check (from the old Details).
export function ToolCard({ view, pid, busy, act }: { view: LiveView; pid: string; busy: Busy; act: Act }) {
  const t = view.tool
  const live = view.phase === 'live' || view.phase === 'starting'
  return (
    <>
      <div className="live-block" data-test="live-tool">
        <h4>Streaming tool</h4>
        <p className="small">{t.note}</p>
        {t.state === 'downloading' && <progress className="live-progress" value={t.progress ?? 0} max={1} />}
        <div className="row wrap">
          {(t.state === 'missing' || t.state === 'error') && (
            <button className="primary" disabled={busy.download} onClick={() => act('download', () => api.liveDownloadTool())}>
              Download it
            </button>
          )}
          <button disabled={busy.check || t.state === 'downloading' || t.state === 'checking'} onClick={() => act('check', () => api.liveCheckTool())}>
            Check again
          </button>
        </div>
        <p className="muted small">FFmpeg, the LGPL build from BtbN’s FFmpeg-Builds, checked before use and kept in Evani Live’s own folder.</p>
      </div>

      <div className="live-block" data-test="live-delay">
        <h4>Delay</h4>
        <p className="small">
          Last local check: <b>{delayWords(view.stats.delayMs)}</b>
          {view.stats.encoder ? ` · encoder: ${view.stats.encoder}` : ''}
        </p>
        <p className="muted small">A short test on this computer only (nothing goes online): a clock goes into the encoder and is read back out. YouTube adds its own delay on top (see Delay above).</p>
        <button disabled={busy.delay || live || t.state !== 'ready'} onClick={() => act('delay', () => api.liveCheckDelay(pid))}>
          {busy.delay ? 'Measuring…' : 'Measure delay'}
        </button>
      </div>

    </>
  )
}

// Another project holds the cameras (it is live, or recording a test video): this tab is blank but
// for where the stream is, and a button to go there (the owner's rule: one live project at a time).
function LiveLockedNote({ lock }: { lock: LiveLockView }) {
  const name = lock.name || 'another project'
  const live = lock.note.startsWith('Live')
  return (
    <div className="live-locked" data-test="live-locked" data-holder={lock.projectId}>
      <div className="live-locked-card" role="status">
        <span className="live-locked-dot" aria-hidden="true" />
        <h3 className="live-locked-title ellipsis" title={lock.note}>
          {lock.note}
        </h3>
        <p className="muted live-locked-words">
          {live ? `You’re live with ${name} right now. ` : `${name} is recording a test video. `}
          Only one project’s Evani.live tab can use the camera at a time, so this one is switched off until {live ? 'the stream ends' : 'it has finished'}.
        </p>
        <button type="button" className="primary live-locked-go" onClick={() => void goToProject()} title={`Open ${name}`} data-test="live-locked-go">
          <span className="ellipsis">Go to {name}</span>
        </button>
      </div>
    </div>
  )
}
