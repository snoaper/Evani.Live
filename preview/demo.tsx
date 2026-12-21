import { studioScenes as scenes } from './scenes'
import { LevelMeter } from '../src/renderer/src/components/LevelMeter'
import { AutoSeo, useListingReview } from '../src/renderer/src/components/AutoSeo'
import sunrise from './sunrise.png'
import { createRoot } from 'react-dom/client'
import { useState, type CSSProperties } from 'react'
import { StudioHome, type Destination } from '../src/renderer/src/components/StudioHome'
import { homeControls } from '../src/renderer/src/components/homeControls'
import { DEFAULT_MIXER } from '../src/shared/liveMixer'
import { applyPreset, cleanLayout, cameraTurnedOn, type LayoutBox } from '../src/shared/liveLayout'
import './demo.css'

function DemoListing({ title, description }: { title: string; description: string }) {
  const review = useListingReview({ title, description, tags: [] })
  return (
    <>
      {!review.open && <strong>{review.fields.title || 'Add a topic to try Auto SEO'}</strong>}
      <AutoSeo review={review} />
    </>
  )
}

const box = (b: LayoutBox | null): CSSProperties =>
  b ? { left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' } : { inset: 0 }
const notes: Record<Destination, string> = {
  guests: 'Guests opens Group Studio on Windows. Create or join a room there. No room is connected in this demo.',
  settings: 'Computer settings on Windows include devices, YouTube and the streaming tool.',
  project: 'Project setup on Windows includes scenes, branding and show planning.',
  advanced: 'The Windows studio includes readiness checks, chat, audio, music and troubleshooting.',
  details: 'Edit the title, description and audience in the Windows studio.',
  mixer: 'On Windows, adjust broadcast channels independently of the Codex microphone.',
  mic: 'Choose a microphone for this stream in the Windows studio.',
  camera: 'Choose a camera for this stream in the Windows studio.',
  fullPreview: '',
  layout: '',
  share: '',
}
function Demo() {
  const [title, setTitle] = useState('Morning studio session')
  const [description, setDescription] = useState('A walkthrough of the new scenes, with time for questions.')
  const [mic, setMic] = useState(false)
  const [layout, setLayout] = useState(cleanLayout({ camera: { on: false } }))
  const [scene, setScene] = useState('full')
  const [source, setSource] = useState('Sunrise')
  const [message, setMessage] = useState('')
  const controls = homeControls(
    { mic, mixer: DEFAULT_MIXER },
    layout,
    (patch) => setMic(patch.mic),
    (patch) => {
      setLayout((l) =>
        'preset' in patch ? applyPreset(l, patch.preset) : cameraTurnedOn(l, cleanLayout(patch.layout, l)),
      )
      setScene('custom')
    },
  )
  const stage = (
    <div className="demo-stage">
      {scene !== 'cameraOnly' && scene !== 'twoCameras' && (
        <div className={'demo-screen ' + (source === 'Twilight' ? 'twilight' : '')} style={box(layout.screen.box)} />
      )}
      {scene === 'twoCameras' ? (
        <>
          <div className="demo-camera" style={box({ x: 0, y: 0, w: 0.5, h: 1 })}>Camera 1</div>
          <div className="demo-camera" style={box({ x: 0.5, y: 0, w: 0.5, h: 1 })}>Camera 2</div>
        </>
      ) : layout.camera.on && (
        <div className="demo-camera" style={box(scene === 'cameraOnly' ? null : layout.camera.box)}>
          Sample camera
        </div>
      )}
      {scene === 'break' && <div className="demo-break">Be right back</div>}
    </div>
  )
  return (
    <>
      <StudioHome
        {...controls}
        title={title}
        description={description}
        thumbnail={sunrise}
        privacy="Unlisted"
        quality="1080p · 60 fps"
        bitrate="6,000 kbps target"
        meter={
          <>
            <LevelMeter level={mic ? 0.62 : null} test="sample-meter" />
            <small>{mic ? 'Sample · −23 dBFS' : 'Off'}</small>
          </>
        }
        preview={stage}
        demo
        status="Offline"
        onAir={false}
        stopping={false}
        source={scene === 'twoCameras' ? 'Two cameras' : scene === 'cameraOnly' ? 'Camera only' : source}
        scene={scene}
        scenes={[...scenes]}
        busy={{}}
        ready
        navigate={(to) => setMessage(to === 'details' ? 'details' : to === 'fullPreview' ? 'full' : notes[to])}
        pick={(id) => {
          setScene(id)
          if (id === 'cameraOnly' || id === 'twoCameras') setLayout(cleanLayout({ camera: { on: true } }, layout))
          if (id === 'full' || id === 'cameraCorner') setLayout(applyPreset(layout, id))
        }}
        screen={(close) => (
          <>
            {['Sunrise', 'Twilight'].map((s) => (
              <button
                key={s}
                aria-pressed={s === source}
                onClick={() => {
                  setSource(s)
                  close()
                }}
              >
                {s} sample
              </button>
            ))}
          </>
        )}
        review={() => setMessage('review')}
        end={() => {}}
      />
      {message && (
        <dialog
          className={'ev-sheet ' + (message === 'full' ? 'demo-full' : '')}
          ref={(el) => {
            if (el && !el.open) el.showModal()
          }}
          onClose={() => setMessage('')}
        >
          <div>
            <header>
              <strong>{message === 'review' ? 'Review demo' : 'Offline preview'}</strong>
              <button aria-label="Close" onClick={() => setMessage('')}>
                ×
              </button>
            </header>
            {message === 'details' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget)
                  setTitle(String(data.get('title')))
                  setDescription(String(data.get('description')))
                  setMessage('')
                }}
              >
                <label>
                  Title
                  <input name="title" defaultValue={title} />
                </label>
                <label>
                  Description
                  <textarea name="description" rows={4} defaultValue={description} />
                </label>
                <p>Sample changes reset when you reload.</p>
                <button>Apply</button>
              </form>
            ) : message === 'full' ? (
              stage
            ) : message === 'review' ? (
              <>
                <DemoListing title={title} description={description} />
                <p>
                  {source} · {scene === 'break' ? 'Break · ' : ''}Mic {mic ? 'on' : 'off'} · Camera{' '}
                  {layout.camera.on ? 'on' : 'off'}
                </p>
                <p>
                  This demo cannot broadcast. In the Windows studio, review your destination, audience and sources
                  before clicking Go live.
                </p>
              </>
            ) : (
              <p>{message}</p>
            )}
            <button onClick={() => setMessage('')}>Back to preview</button>
          </div>
        </dialog>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Demo />)
