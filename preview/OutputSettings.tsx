import { outputKbps, type Delay, type Rate } from './output'
import type { Vertical } from './preferences'
import { FormatPicker } from './Discovery'
import type { Channel } from './youtube'
import type { CalendarEvent } from './calendarTypes'

type Settings = { height: number; rate: Rate; latency: Delay; vertical: Vertical }
interface Props {
  options: Settings
  scheduled?: Pick<CalendarEvent, 'latency' | 'dvr'>
  update: (patch: Partial<Settings>) => void
  disabled: boolean
  channel?: Channel | null
  cadence: { camera: string; screen: string; paint: string }
  link: string
}

const names = {
  good: 'Good',
  ok: 'OK',
  bad: 'Poor',
  noData: 'No data',
  pending: 'Checking…',
  unavailable: 'Unavailable',
  stale: 'Check overdue',
}
export function OutputSettings({ options, scheduled, update, disabled, channel, cadence, link }: Props) {
  const live = channel?.phase ? channel : null
  return (
    <div className="ev-output-details">
      <label>
        Picture
        <select
          value={options.height}
          disabled={disabled}
          onChange={(e) => update({ height: Number(e.currentTarget.value) })}
        >
          <option value="720">720p · 30 fps</option>
          <option value="1080">1080p · 30 fps</option>
        </select>
      </label>
      <label>
        Video bitrate
        <select
          value={options.rate}
          disabled={disabled}
          onChange={(e) => update({ rate: e.currentTarget.value as Rate })}
        >
          <option value="standard">{outputKbps(options.height, 'standard')} kbps · YouTube</option>
          <option value="economy">{outputKbps(options.height, 'economy')} kbps · Economy</option>
        </select>
      </label>
      <label>
        Latency
        <select
          value={scheduled ? (scheduled.latency ?? '') : options.latency}
          disabled={disabled || !!scheduled}
          onChange={(e) => update({ latency: e.currentTarget.value as Delay })}
        >
          {scheduled?.latency === null && <option value="">Unconfirmed on YouTube</option>}
          {scheduled?.latency === 'normal' && <option value="normal">Normal</option>}
          <option value="low">Low · smoother playback</option>
          <option value="ultraLow">Ultra-low · faster chat</option>
        </select>
      </label>
      <FormatPicker mode={options.vertical} disabled={disabled} change={(vertical) => update({ vertical })} />
      {options.vertical === 'custom' ? (
        <span>
          Two encoders · {2 * outputKbps(options.height, options.rate)} kbps video total. Assign a second key in YouTube
          Studio, then open Review.
        </span>
      ) : options.vertical === 'portrait' ? (
        <span>Only your 9:16 layout is sent. Turn off Vertical canvas in YouTube Studio.</span>
      ) : (
        options.vertical !== 'off' && (
          <span>Evani sends widescreen only. Enable Vertical canvas in YouTube Studio and match the 9:16 guide.</span>
        )
      )}
      <span>{[cadence.camera, cadence.screen, link, cadence.paint].filter(Boolean).join(' · ')}</span>
      {live ? (
        <>
          <span>
            Encoder · {live.encoderFps} fps · {live.encoderKbps} kbps
          </span>
          {live.encoderDupFrames != null && live.encoderDropFrames != null && (
            <span>
              Last 4 s · {live.encoderDupFrames} repeated · {live.encoderDropFrames} dropped by encoder
            </span>
          )}
          <span>
            YouTube · {names[live.health] ?? 'Checking…'}
            {live.healthCheckedAt ? ' · checked ' + new Date(live.healthCheckedAt).toLocaleTimeString() : ''}
          </span>
          <span>
            {live.latency ? { low: 'Low', ultraLow: 'Ultra-low', normal: 'Normal' }[live.latency] + ' latency · ' : ''}
            DVR {live.dvr == null ? 'unconfirmed' : live.dvr ? 'on' : 'off'}
          </span>
        </>
      ) : scheduled ? (
        <span>YouTube event · DVR {scheduled.dvr == null ? 'unconfirmed' : scheduled.dvr ? 'on' : 'off'}</span>
      ) : (
        <span>Viewer rewind (DVR) is requested for every new stream.</span>
      )}
    </div>
  )
}
