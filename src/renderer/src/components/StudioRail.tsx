import type { VoiceSettings } from '../../../shared/liveMixer'
import { useEffect, useId, useState, type ReactNode } from 'react'
import type { LivePrivacy } from '../../../shared/liveStream'

export interface Rail {
  voice: VoiceSettings
  voiceCheck?: { bypass: boolean; toggle: () => void; audioStats: string }
  setVoice: (patch: Partial<VoiceSettings>) => void
  visibility: LivePrivacy
  setVisibility?: (next: LivePrivacy) => void
  intro?: ReactNode
  devices: { id: string; name: string }[]
  micId: string
  selectMic: (id: string) => void
  micGain: number
  desktopGain: number
  setGain: (which: 'mic' | 'desktop', volume: number) => void
  desktop: boolean
  desktopTitle?: string
  desktopSource?: ReactNode
  toggleDesktop: () => void
  desktopMeter?: ReactNode
  duck: boolean
  toggleDuck: () => void
  sources: ReactNode
}
function Gain({ value, label, change }: { value: number; label: string; change: (n: number) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <label className="ev-gain">
      <input
        type="range"
        min="0"
        max="2"
        step=".01"
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(+e.target.value)}
        onPointerUp={(e) => change(+e.currentTarget.value)}
        onKeyUp={(e) => change(+e.currentTarget.value)}
        onBlur={() => {
          if (value !== draft) change(draft)
        }}
      />
      <small>{Math.round(draft * 100)}%</small>
    </label>
  )
}
function Tone({ r, band }: { r: Rail; band: 'bass' | 'mid' | 'treble' }) {
  const [db, set] = useState(r.voice[band])
  useEffect(() => set(r.voice[band]), [r.voice[band]])
  return (
    <label className="ev-gain">
      {band[0].toUpperCase() + band.slice(1)}
      <input
        type="range"
        min={-12}
        max={12}
        disabled={r.voiceCheck?.bypass}
        value={db}
        onChange={(e) => set(+e.target.value)}
        onPointerUp={(e) => r.setVoice({ [band]: +e.currentTarget.value })}
        onKeyUp={(e) => r.setVoice({ [band]: +e.currentTarget.value })}
        onBlur={() => {
          if (db !== r.voice[band]) r.setVoice({ [band]: db })
        }}
      />
      <small>{db} dB</small>
    </label>
  )
}
interface RailProps {
  r: Rail
  meter: ReactNode
  local: boolean
  micOn: boolean
  micBusy: boolean
  toggleMic: () => void
}
export function StudioRail({ r, meter, local, micOn, micBusy, toggleMic }: RailProps) {
  const micSwitchId = useId()
  const desktopId = useId()
  return (
    <>
      <label className="ev-line">
        {local ? 'Planned visibility' : 'Visibility'}
        <select
          value={r.visibility}
          disabled={!r.setVisibility}
          onChange={(e) => r.setVisibility?.(e.target.value as LivePrivacy)}
        >
          {['private', 'unlisted', 'public'].map((v) => (
            <option key={v} value={v}>
              {v[0].toUpperCase() + v.slice(1)}
            </option>
          ))}
        </select>
      </label>
      {r.intro}
      <div className="ev-input ev-mic-input">
        <div className="ev-line">
          <label htmlFor={micSwitchId}>Mic input</label>
          <select
            aria-label="Microphone"
            title={r.devices.find((m) => m.id === r.micId)?.name}
            value={r.micId}
            disabled={micBusy}
            onChange={(e) => r.selectMic(e.target.value)}
          >
            {r.devices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <input
            id={micSwitchId}
            type="checkbox"
            role="switch"
            title={micOn ? 'Turn off the stream mic' : 'Send this microphone to the stream'}
            checked={micOn}
            disabled={micBusy}
            onChange={toggleMic}
          />
        </div>
        <div className="ev-level">{meter}</div>
        <Gain label="Mic gain" value={r.micGain} change={(v) => r.setGain('mic', v)} />
        <label className="ev-line" title="Compress loud speech and lift softer speech">
          Steady voice
          <input
            type="checkbox"
            role="switch"
            checked={!r.voiceCheck?.bypass && r.voice.steady}
            disabled={r.voiceCheck?.bypass}
            onChange={() => r.setVoice({ steady: !r.voice.steady })}
          />
        </label>
        <details>
          <summary>Equalizer{r.voiceCheck?.bypass ? ' · Bypassed' : ''}</summary>
          {(['bass', 'mid', 'treble'] as const).map((band) => (
            <Tone key={band} band={band} r={r} />
          ))}
          <div className="ev-tone-actions">
            <button disabled={r.voiceCheck?.bypass} onClick={() => r.setVoice({ bass: 0, mid: 0, treble: 0 })}>
              Reset tone
            </button>
            {r.voiceCheck && (
              <button
                title="Compare the mic without EQ or Steady voice. Keeps your gain and saved settings."
                onClick={r.voiceCheck.toggle}
              >
                {r.voiceCheck.bypass ? 'Restore effects' : 'Bypass effects'}
              </button>
            )}
          </div>
          {r.voiceCheck?.audioStats && (
            <small title="Browser counters since each track opened. The mix is measured before encoding.">
              {r.voiceCheck.audioStats}
            </small>
          )}
        </details>
      </div>
      <div className={r.desktopSource ? 'ev-input ev-with-source' : 'ev-input'}>
        <div className="ev-line" title={r.desktopTitle}>
          <label htmlFor={desktopId}>Desktop input</label>
          {r.desktopSource}
          <input id={desktopId} type="checkbox" role="switch" checked={r.desktop} onChange={r.toggleDesktop} />
        </div>
        <div className="ev-level">{r.desktopMeter}</div>
        <Gain label="Desktop gain" value={r.desktopGain} change={(v) => r.setGain('desktop', v)} />
        <label className="ev-line" title="Lower desktop sound while you speak">
          Ducking
          <input type="checkbox" role="switch" checked={r.duck} onChange={r.toggleDuck} />
        </label>
      </div>
      <section className="ev-sources" aria-label="Sources">
        <strong>Sources</strong>
        <div>{r.sources}</div>
      </section>
    </>
  )
}
