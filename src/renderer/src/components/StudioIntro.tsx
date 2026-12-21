import React, { useState } from 'react'
import { introSetting } from '../../../shared/liveOpening'
import { PAIR_SCENE_ID } from '../../../shared/liveLayout'
import type { LiveView } from '../../../shared/liveStream'
import { api } from '../util'
import { introCall, type IntroView, WindowsIntroTemplates } from './LiveIntroVideo'
import type { Act } from './LiveStudio'
import './studioIntro.css'

interface Props {
  view: LiveView
  pid: string
  intro: IntroView | null
  act: Act
  busy: boolean
  locked: boolean
}

export function StudioIntro({ view, pid, intro, act, busy, locked }: Props) {
  const [expanded, setExpanded] = useState(false)
  const { settings, show } = view
  const enabled = settings.startScene === 'intro'
  const planned = show?.plans.find((p) => p.id === show.extras.planId)?.scene
  const disabled = busy || locked || !intro
  const choose = () =>
    act('intro', async () => {
      const result = await introCall({ kind: 'pick' })
      if (!result.ok || result.canceled) return result
      setExpanded(true)
      return api.liveSetSettings(pid, introSetting(settings, true))
    })
  const change = (on: boolean, remove = false) =>
    act('intro', async () => {
      if (!on && intro?.armed) {
        const stopped = await introCall({ kind: 'stop' })
        if (!stopped.ok) return stopped
      }
      if (remove) {
        const cleared = await introCall({ kind: 'clear' })
        if (!cleared.ok) return cleared
        setExpanded(false)
      }
      return api.liveSetSettings(pid, introSetting(settings, on))
    })
  if (!intro?.file && !enabled) {
    return (
      <section className="ev-native-intro" aria-label="Intro video">
        <div className="ev-line">
          <strong>Intro video</strong>
          <button type="button" disabled={disabled} onClick={choose}>
            + Add video
          </button>
        </div>
        {!locked && <WindowsIntroTemplates intro={intro} disabled={disabled} />}
      </section>
    )
  }
  return (
    <section className="ev-native-intro" aria-label="Intro video">
      <div className="ev-line">
        <button
          type="button"
          className="ev-native-intro-open"
          aria-expanded={expanded}
          title={intro?.file ?? ''}
          onClick={() => setExpanded(!expanded)}
        >
          <strong>Intro video</strong>
          <span>
            {intro?.playing ? 'Playing' : intro?.armed ? 'Armed' : !enabled ? 'Off' : (intro?.name ?? 'Choose a video')}
          </span>
        </button>
        {intro?.playing ? (
          <button type="button" disabled={busy} onClick={() => act('intro', () => introCall({ kind: 'stop' }))}>
            Skip intro
          </button>
        ) : (
          <input
            type="checkbox"
            role="switch"
            aria-label="Start streams with intro"
            checked={enabled}
            disabled={disabled || (!intro?.file && !enabled)}
            onChange={(e) => change(e.target.checked)}
          />
        )}
      </div>
      {expanded && (
        <>
          {(enabled || planned === 'intro') && (
            <label className="ev-line">
              After intro
              <select
                value={settings.introThen ?? ''}
                disabled={disabled}
                onChange={(e) => {
                  const introThen = e.target.value || null
                  act('intro', () => api.liveSetSettings(pid, { introThen }))
                }}
              >
                <option value="">Current scene</option>
                {view.scene?.scenes.map((scene) => (
                  <option key={scene.id} value={scene.id}>
                    {scene.name}{scene.id === PAIR_SCENE_ID && ' · Select in Scenes before review'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!locked && (
            <>
              {intro?.url && !intro.armed && (
                <video src={intro.url} preload="metadata" controls muted playsInline aria-label="Intro preview" />
              )}
              <div className="ev-line">
                <span title={intro?.file ?? ''}>{intro?.name ?? 'No file'}</span>
                {intro?.armed && (
                  <button type="button" disabled={busy} onClick={() => act('intro', () => introCall({ kind: 'stop' }))}>
                    Disarm
                  </button>
                )}
                <button type="button" disabled={disabled || intro?.armed} onClick={choose}>
                  {intro?.file ? 'Replace' : 'Choose video'}
                </button>
                <button type="button" disabled={disabled} onClick={() => change(false, true)}>
                  Remove
                </button>
              </div>
              {intro?.file && (
                <small>Keep the original file in place. Only the intro’s audio plays until it ends.</small>
              )}
            </>
          )}
        </>
      )}
      {!locked && <WindowsIntroTemplates intro={intro} disabled={disabled} />}
      {!locked && planned && (
        <small>The loaded plan starts with {planned === 'intro' ? 'the intro' : 'its own scene'}.</small>
      )}
    </section>
  )
}
