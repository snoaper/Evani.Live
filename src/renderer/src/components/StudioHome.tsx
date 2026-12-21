import { useEffect, useRef, useState, type ReactNode } from 'react'
import './studioHome.css'
import { DynamicWorkspace } from './DynamicWorkspace'
import { WatchLink } from './BroadcastControls'
import { StudioRail, type Rail } from './StudioRail'
import { LAYOUT_PRESETS, PRESET_LABEL, type LayoutPreset } from '../../../shared/liveLayout'

const paths = {
  expand: 'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5',
  wave: 'M2 11v2m5-7v12m5-16v20m5-16v12m5-8v4',
  mic: 'M9 10V5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0v-1M5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-4 0h8',
  camera: 'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M16 10l6-4v12l-6-4',
  screen: 'M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4m-4 0h8',
  guests:
    'M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a3.5 3.5 0 0 1 0 7m1 4q4 1 4 6',
  tools:
    'M2 5h4m4 0h12M2 12h12m4 0h4M2 19h6m4 0h10M10 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  settings:
    'M10 2h4l1 2.5 2 .9 2.6-.8 2 3.5-1.8 2v3.8l1.8 2-2 3.5-2.6-.8-2 .9-1 2.5h-4l-1-2.5-2-.9-2.6.8-2-3.5 1.8-2v-3.8l-1.8-2 2-3.5 2.6.8 2-.9zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  scenes: 'M2 8l10-5 10 5-10 5zM2 13l10 5 10-5M2 17l10 5 10-5',
  layout: 'M3 4h18v16H3zM12 4v16M3 12h18',
  arrow: 'M3 12h18m-7-7 7 7-7 7',
}
function Icon({ name, off = false }: { name: keyof typeof paths; off?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
      {off && <path d="M2 2l20 20" />}
    </svg>
  )
}

export type Destination =
  | 'share'
  | 'guests'
  | 'layout'
  | 'settings'
  | 'advanced'
  | 'mixer'
  | 'details'
  | 'project'
  | 'fullPreview'
  | 'mic'
  | 'camera'
type Sheet = 'Studio tools' | 'Scenes' | 'Screen' | 'Layout'
export const youtubeHint = 'Just ask Codex to connect to your YouTube.'

interface Props {
  watchUrl?: string | null
  openWatch?: () => void
  showYoutubeHint?: boolean
  defaults?: { busy: boolean; saved: boolean; save: () => void; restore: () => void }
  chat?: ReactNode
  subscribers?: number | null
  viewers?: number | null
  rail?: Rail
  inline?: ReactNode
  sidePanel?: ReactNode
  chooseScreen?: () => void
  chooseLayout?: () => void
  cameraBackground?: ReactNode
  title: string
  description: string
  thumbnail?: string | null
  privacy: string
  quality: string
  bitrate: string
  meter: ReactNode
  preview: ReactNode
  demo?: boolean
  local?: {
    formatName?: string
    overrideName?: string
    wallpaper?:string
    producer?: { top: ReactNode; panel: ReactNode }
    banner: ReactNode
    verticalPreview?: ReactNode
    verticalToggle?: ReactNode
    schedules?: ReactNode
    scheduleButton?: ReactNode
    scheduled?: boolean
    output?: ReactNode
    recording: boolean
    introActive?: boolean
    sidePanel?: ReactNode
    back: () => void
  }
  dismiss?: boolean
  empty?: boolean
  status: string
  onAir: boolean
  stopping: boolean
  mic: boolean
  muted: boolean
  camera: boolean
  source: string
  scene: string
  scenes: { id: string; name: string }[]
  sceneTools?: (close: () => void) => ReactNode
  cameraPair?: boolean
  busy: Record<string, boolean | undefined>
  preset: LayoutPreset | null
  arrange: (preset: LayoutPreset) => void
  ready: boolean
  toggleMic: () => void
  toggleCamera: () => void
  navigate: (to: Destination) => void
  pick: (id: string) => void
  screen?: (close: () => void) => ReactNode
  review: () => void
  end: () => void
}

export function StudioHome(p: Props) {
  // Follow the broadcast boundary once. Chat updates and meter ticks must
  // never pull a streamer out of Settings while they adjust the mix.
  const defaultChat = p.onAir && !!p.chat
  const [tab, selectTab] = useState(defaultChat ? 'Chat' : 'Settings')
  const chat = tab === 'Chat'
  useEffect(() => selectTab(old => old === 'Agenda' ? old : defaultChat ? 'Chat' : 'Settings'), [defaultChat])
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Keep the original program canvases mounted. Entering Presenter changes
  // only Studio furniture, never an encoder or the selected source.
  const [demoOpen,setDemoOpen]=useState(false)
  const [presenting, present] = useState(false)
  const [dynamicPanel, showDynamicPanel] = useState(false)
  const ownFullScreen = useRef(false)
  function leavePresenter() {
    present(false)
    showDynamicPanel(false)
    if (ownFullScreen.current && document.fullscreenElement === document.documentElement)
      void document.exitFullscreen().catch(() => {})
    ownFullScreen.current = false
  }
  function enterPresenter(withPanel = false) {
    setSheet(null)
    showDynamicPanel(withPanel)
    if (withPanel) selectTab('Settings')
    present(true)
    if (document.fullscreenElement || !document.fullscreenEnabled) return
    // Embedded browsers can decline native full screen. Still fit the
    // operator's available panel and keep the same visible exit button.
    ownFullScreen.current = true
    void document.documentElement.requestFullscreen().catch(() => { ownFullScreen.current = false })
  }
  useEffect(() => {
    if (!presenting) return
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !sheet) leavePresenter()
    }
    function changed() {
      if (ownFullScreen.current && !document.fullscreenElement) leavePresenter()
    }
    document.addEventListener('fullscreenchange', changed)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      window.removeEventListener('keydown', escape)
    }
  }, [presenting, sheet])
  useEffect(() => {
    if (!sheet) return
    box.current?.scrollIntoView({ block: 'nearest' })
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [sheet])
  const close = () => {
    setSheet(null)
  }
  useEffect(() => {
    if (p.dismiss) close()
  }, [p.dismiss])
  const go = (to: Destination) => {
    close()
    if (p.local && to === 'settings') selectTab('Settings')
    p.navigate(to)
  }
  const mic = p.mic ? (p.muted ? 'Mic muted' : 'Mic on') : 'Mic off'
  const currentScene = p.local?.overrideName || p.scenes.find((item) => item.id === p.scene)?.name
  const sceneBusy = p.busy.scene || p.busy.break || p.busy.intro
  const tools: [Destination, string][] = [
    ['details', 'Stream details'],
    ['mixer', 'Audio mixer'],
    ['mic', 'Choose microphone'],
    ['camera', 'Choose camera'],
    ['fullPreview', 'Full screen'],
    ['project', 'Project setup'],
    ['advanced', p.onAir ? 'Chat, health & advanced controls' : 'Readiness & advanced controls'],
  ]
  return (
    <section
      className={p.rail ? 'ev-home ev-console' : 'ev-home'}
      data-test="live-studio"
      data-presenter={presenting || undefined}
      data-dynamic-panel={(presenting && dynamicPanel) || undefined}
      aria-label="Live Studio"
    >
      {demoOpen && !p.onAir && <DynamicWorkspace wallpaper={p.local?.wallpaper} close={()=>setDemoOpen(false)}/>}
      {p.local?.schedules}
      <header className="ev-head">
        <span role="status" className={p.onAir ? 'ev-air' : ''}>
          <i />
          {p.status}
        </span>
        <strong>
          <Icon name="wave" />
          Evani Live
        </strong>
        {p.watchUrl && p.onAir ? (
          <WatchLink url={p.watchUrl} open={p.openWatch} />
        ) : (
          <small className="ev-chat-note">To control the studio by voice, talk to Codex in this chat.</small>
        )}
        {p.local?.producer && !p.local.sidePanel && !p.inline && (
          <button onClick={() => enterPresenter()} title="Full-screen presenter view" aria-label="Presenter view">
            <Icon name="expand" /> Presenter
          </button>
        )}
        <button onClick={() => setSheet('Studio tools')} title="Studio tools" aria-label="Studio tools">
          <Icon name="tools" />
        </button>
        <button onClick={() => go('settings')} title="Computer settings" aria-label="Computer settings">
          <Icon name="settings" />
        </button>
      </header>
      {p.showYoutubeHint && (
        <div className="ev-demo" role="status">
          {youtubeHint}
        </div>
      )}
      {p.local && <div className="ev-demo">{p.local.banner}</div>}
      {p.demo && <div className="ev-demo">Offline preview · Simulated controls only · No devices or broadcast</div>}
      {p.local?.producer?.top}
      <div className="ev-content">
        <div className="ev-work">
          <div className="ev-stage">
            <div className="ev-picture">
              {p.preview}
              {p.empty && (
                <button
                  className="ev-choose"
                  onClick={
                    p.chooseScreen
                      ? () => {
                          close()
                          selectTab('Settings')
                          p.chooseScreen?.()
                        }
                      : () => setSheet('Screen')
                  }
                >
                  <Icon name="screen" />
                  Choose a screen
                </button>
              )}
            </div>
            <div className="ev-meta">
              <span role="status" title={p.source}>
                <i />
                {presenting && (p.onAir || p.local?.recording) ? p.status + ' · ' + mic : p.onAir ? 'Program' : 'Preview'} · {p.source}
              </span>
              <hr />
              {presenting && <button onClick={leavePresenter} title="Return to Studio (Esc)"><Icon name="expand" /> Exit</button>}
              {presenting && <button aria-pressed={dynamicPanel} onClick={() => showDynamicPanel((open) => !open)}>
                <Icon name="tools" /> Dynamic panel
              </button>}
              {p.local?.verticalToggle}
              <button onClick={() => setSheet('Scenes')}>
                <Icon name="scenes" />
                Scenes
              </button>
              <button
                onClick={
                  p.chooseLayout
                    ? () => {
                        close()
                        p.chooseLayout?.()
                      }
                    : () => setSheet('Layout')
                }
              >
                <Icon name="layout" />
                Layout
              </button>
            </div>
          </div>
          {p.local?.verticalPreview}
          <aside className="ev-monitor" hidden={!!(p.local?.sidePanel || p.sidePanel)} aria-label="Stream information">
            {p.local?.scheduleButton}
            {p.chat && (
              <>
                <div className="ev-tabs">
                  {(p.local?.producer ? ['Settings', 'Chat', 'Agenda'] : ['Settings', 'Chat']).map(name => (
                    <button key={name} aria-pressed={tab === name} onClick={() => selectTab(name)}>
                      {name}
                    </button>
                  ))}
                </div>
                <div className="ev-counts">
                  <span>{p.subscribers?.toLocaleString() ?? '—'} subscribers</span>
                  <span>{p.viewers?.toLocaleString() ?? '—'} watching</span>
                </div>
                <div hidden={!chat} className="ev-chat">
                  {p.chat}
                </div>
              </>
            )}
            {tab === 'Agenda' && p.local?.producer?.panel}
            <div className="ev-settings" hidden={tab !== 'Settings'}>
              {p.sceneTools && (
                <div className="ev-scene-row">
                  <button type="button" onClick={() => setSheet('Scenes')} title="Switch, add, edit or delete scenes">
                    <Icon name="scenes" /> Scenes
                  </button>
                  <select
                    aria-label="Current scene"
                    title={currentScene}
                    value={p.local?.overrideName || !currentScene ? '' : p.scene}
                    disabled={sceneBusy || !p.scenes.length}
                    onChange={(e) => p.pick(e.currentTarget.value)}
                  >
                    {(p.local?.overrideName || !currentScene) && <option value="" disabled>{currentScene || 'Custom layout'}</option>}
                    {p.scenes.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </div>
              )}
              <button className="ev-info" onClick={() => go('details')} aria-label="Edit stream details">
                <span>
                  Stream details <em>Edit</em>
                </span>
                {p.thumbnail ? (
                  <img src={p.thumbnail} alt="Stream thumbnail" />
                ) : (
                  <span className="ev-no-thumb">{p.local?.scheduled ? 'On YouTube' : 'Choose thumbnail'}</span>
                )}
                <strong title={p.title}>{p.title || 'Untitled stream'}</strong>
                <small title={p.description}>{p.description || 'Add a description'}</small>
                <span>{p.privacy}</span>
              </button>
              <button
                title={p.bitrate}
                className="ev-output"
                aria-expanded={p.local ? !!p.local.output : undefined}
                onClick={() => go(p.onAir && !p.local ? 'advanced' : 'settings')}
              >
                <span>Output quality</span>
                <strong>{p.quality}</strong>
                {p.local?.formatName && <small className="ev-active-format">{p.local.formatName}</small>}
                <small>{p.bitrate}</small>
              </button>
              {p.local?.output}
              {p.rail ? (
                <StudioRail
                  r={p.rail}
                  meter={p.meter}
                  local={!!p.local}
                  micOn={p.mic && !p.muted}
                  micBusy={!!p.busy['set:mic']}
                  toggleMic={p.toggleMic}
                />
              ) : (
                <div className="ev-input">
                  <button onClick={() => go('mixer')} aria-label="Open audio mixer">
                    <span>
                      Mic input <em>Mixer</em>
                    </span>
                  </button>
                  {p.meter}
                </div>
              )}
              {p.defaults && (
                <div className="ev-defaults">
                  <button disabled={p.defaults.busy} onClick={p.defaults.save}>
                    Save as defaults
                  </button>
                  <button disabled={p.defaults.busy || !p.defaults.saved} onClick={p.defaults.restore}>
                    Restore defaults
                  </button>
                </div>
              )}
            </div>
          </aside>
          {p.local?.sidePanel ?? p.sidePanel}
        </div>
        {sheet && (
          <section
            ref={box}
            className="ev-sheet ev-inline"
            aria-label={sheet ?? undefined}

            onClick={(e) => {
              if (e.target === box.current) close()
            }}
          >
            <div>
              <header>
                <strong>{sheet}</strong>
                <button aria-label="Close" onClick={close}>
                  ×
                </button>
              </header>
              {sheet === 'Studio tools' && p.local?.producer && !p.local.sidePanel && !p.inline && (
                <button onClick={() => enterPresenter(true)}>Dynamic side view<Icon name="arrow" /></button>
              )}
              {sheet === 'Studio tools' && !p.onAir && !p.local?.recording && (
                <button onClick={()=>{close();setDemoOpen(true)}}>Dynamic demo<Icon name="arrow" /></button>
              )}
              {sheet === 'Studio tools' &&
                tools
                  .filter(([to]) =>
                    p.local ? ['details', 'fullPreview'].includes(to) : !p.rail || !['mic', 'mixer'].includes(to),
                  )
                  .map(([to, label]) => (
                    <button key={to} onClick={() => go(to)}>
                      {label}
                      <Icon name="arrow" />
                    </button>
                  ))}
              {sheet === 'Scenes' &&
                p.scenes.map((s) => (
                  <button
                    key={s.id}
                    aria-pressed={!p.local?.overrideName && s.id === p.scene}
                    disabled={sceneBusy}
                    onClick={() => {
                      close()
                      p.pick(s.id)
                    }}
                  >
                    {s.name}
                    {!p.local?.overrideName && p.scene === s.id ? ' ✓' : ''}
                  </button>
                ))}
              {sheet === 'Scenes' && p.sceneTools?.(close)}
              {sheet === 'Layout' && (
                <>
                  {p.cameraBackground}
                  {p.cameraPair
                    ? <p>Both cameras fill the picture. Choose another scene to change the layout.</p>
                    : <p>These presets replace the current placement. Camera layouts turn on the camera layer.</p>}
                  {!p.cameraPair && LAYOUT_PRESETS.map((id) => (
                    <button
                      key={id}
                      disabled={!p.ready || p.busy['layout:cameraOn']}
                      aria-pressed={p.preset === id}
                      onClick={() => {
                        close()
                        p.arrange(id)
                      }}
                    >
                      {PRESET_LABEL[id]}
                      {p.preset === id ? ' ✓' : ''}
                    </button>
                  ))}
                  {!p.demo && !p.local && (
                    <button onClick={() => go('layout')}>
                      Edit layers and scenes
                      <Icon name="arrow" />
                    </button>
                  )}
                </>
              )}
              {sheet === 'Screen' && p.screen?.(close)}
            </div>
          </section>
        )}
        {p.inline}
        <div className="ev-dock" role="group" aria-label="Stream controls">
          <button
            data-test="ls-mic"
            aria-pressed={p.mic && !p.muted}
            disabled={p.busy['set:mic']}
            onClick={p.toggleMic}
          >
            <Icon name="mic" off={!p.mic || p.muted} />
            {p.local ? 'Stream ' + mic.toLowerCase() : mic}
          </button>
          <button
            data-test="ls-camera"
            aria-pressed={p.camera}
            disabled={!p.ready || p.busy['layout:cameraOn']}
            onClick={p.cameraPair && !p.local ? () => setSheet('Scenes') : p.toggleCamera}
          >
            <Icon name="camera" off={!p.camera} />
            {p.cameraPair ? 'Two cameras' : p.camera ? 'Camera on' : 'Camera off'}
          </button>
          <button
            data-test="ls-share"
            onClick={
              p.cameraPair && !p.local ? () => setSheet('Scenes') : p.chooseScreen
                ? () => {
                    close()
                    selectTab('Settings')
                    p.chooseScreen?.()
                  }
                : () => setSheet('Screen')
            }
          >
            <Icon name="screen" />
            Screen
          </button>
          <button onClick={() => go('guests')}>
            <Icon name="guests" />
            Guests
          </button>
          {p.onAir ? (
            <button className="ev-end" disabled={p.stopping || p.busy.stop} onClick={p.end}>
              End stream
            </button>
          ) : p.local?.sidePanel && !p.local.recording ? (
            <button className="ev-back" disabled={p.busy.review} onClick={p.local.back}>
              Back to setup
            </button>
          ) : (
            <button className="ev-review" disabled={p.busy.review} onClick={p.review}>
              {p.local
                ? p.local.recording
                  ? 'Stop recording'
                  : 'Review & go live'
                : p.demo
                  ? 'Review demo'
                  : 'Review & go live'}
              <Icon name="arrow" />
            </button>
          )}
        </div>
        {p.local?.recording && p.mic && (
          <div className="ev-warning">Mic on · Your recording may include what you say to Codex.</div>
        )}
        {p.onAir && p.mic && !p.muted && (
          <div className="ev-warning">
            {p.local?.introActive
              ? 'Mic active · Your voice goes on air when the intro ends.'
              : 'Broadcast mic on · Viewers may hear your voice commands.'}
          </div>
        )}
      </div>
    </section>
  )
}
