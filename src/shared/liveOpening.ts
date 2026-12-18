import type { LiveSettings } from './liveStream'

type OpeningSettings = Pick<LiveSettings, 'startScene' | 'introThen'>

// The intro covers the chosen scene. Turning it off keeps that scene as the
// opener and retains the file and destination for the next time it is enabled.
export function introSetting(settings: OpeningSettings, enabled: boolean): OpeningSettings {
  const { startScene, introThen } = settings
  const scene = startScene && startScene !== 'intro' ? startScene : null
  const after = introThen && introThen !== 'intro' ? introThen : null
  if (enabled) return { startScene: 'intro', introThen: after ?? scene }
  return { startScene: startScene === 'intro' ? after : scene }
}

export function openingOf(settings: OpeningSettings, planned?: string | null, armed = false) {
  const first = planned ?? settings.startScene
  const intro = armed || first === 'intro'
  const scene = intro ? (settings.introThen ?? first) : first
  return { intro, scene: scene && scene !== 'intro' ? scene : null }
}
