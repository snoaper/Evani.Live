import { presetOf, type LayoutPreset, type LiveLayout } from '../../../shared/liveLayout'
import type { LiveSettings } from '../../../shared/liveStream'

// Always derive the dock from the latest studio snapshot, including MCP and hotkey edits.
// Partial mixer patches are merged by cleanLiveSettings, preserving concurrent level edits.
export function homeControls(
  settings: Pick<LiveSettings, 'mic' | 'mixer'>,
  layout: LiveLayout | undefined,
  settingsChange: (patch: { mic: boolean; mixer?: { mic: { muted: boolean } } }) => void,
  layoutChange: (patch: { preset: LayoutPreset } | { layout: { camera: { on: boolean } } }) => void,
) {
  const mic = settings.mic,
    muted = settings.mixer.mic.muted,
    camera = !!layout?.camera.on
  return {
    mic,
    muted,
    camera,
    preset: layout ? presetOf(layout) : null,
    toggleMic: () => settingsChange(muted ? { mic: true, mixer: { mic: { muted: false } } } : { mic: !mic }),
    toggleCamera: () => layoutChange({ layout: { camera: { on: !camera } } }),
    arrange: (preset: LayoutPreset) => layoutChange({ preset }),
  }
}
