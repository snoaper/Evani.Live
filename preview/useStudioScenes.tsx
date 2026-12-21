import { useLayoutEffect, useRef, useState } from 'react'
import { studioScenes } from './scenes'
import { SceneEditor, DeleteScenes } from './SceneEditor'
import {
  readScenes,
  saveScene,
  deleteScene,
  readHiddenScenes,
  toggleBuiltIn,
  type SavedScene,
  type SceneKind,
  type SceneSetup,
} from './sceneLibrary'
import {
  bindSources,
  matchesSources,
  sceneCapture,
  sourceKind,
  type SceneSources,
  type StudioSources,
} from './sceneSources'
import type { CameraSource } from './cameraPair'

type Options = StudioSources & {
  setup: Omit<SceneSetup, 'source'>
  sourceName: string
  panel: string
  setPanel: (panel: string) => void
  busy: boolean
  override: boolean
  apply: (scene: SavedScene, screen: string | undefined, feeds: CameraSource[]) => void
}

function describe(scene: SceneSetup, studio: Options) {
  const name = studioScenes.find((s) => s.id === scene.kind)?.name
  const screen = scene.source === 'sample' ? 'Sunrise test picture' : scene.source && studio.sourceName
  const primary = scene.kind !== 'break' && scene.kind !== 'full' && studio.camera?.stream.getVideoTracks()[0]?.label
  const second = scene.kind === 'twoCameras' && studio.second?.stream.getVideoTracks()[0]?.label
  return [name, screen, primary, second].filter(Boolean).join(' · ')
}

function sameFrame(a: SceneSetup, b: SceneSetup) {
  const box = (left: SceneSetup['screenBox'], right: SceneSetup['screenBox']) =>
    left === right ||
    !!(left && right && left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h)
  const first = a.frame.crop
  const second = b.frame.crop
  return (
    a.kind === b.kind &&
    a.source === b.source &&
    box(a.screenBox, b.screenBox) &&
    box(a.frame.box, b.frame.box) &&
    first.radius === second.radius &&
    first.zoom === second.zoom &&
    first.focusX === second.focusX &&
    first.focusY === second.focusY &&
    a.portrait.crop === b.portrait.crop &&
    a.portrait.x === b.portrait.x &&
    a.portrait.y === b.portrait.y &&
    box(a.portrait.camera, b.portrait.camera)
  )
}

export function useStudioScenes(studio: Options) {
  const [entries, setEntries] = useState(readScenes)
  const [hidden, setHidden] = useState(readHiddenScenes)
  const [chosen, setChosen] = useState('')
  const [request, setRequest] = useState<SavedScene>()
  const [error, setError] = useState('')
  const [switching, setSwitching] = useState(false)
  const bindings = useRef(new Map<string, SceneSources>())
  const capture = useRef<ReturnType<typeof sceneCapture> | undefined>(undefined)
  const latest = useRef(studio)
  const { setup, panel, setPanel, active, camera, second, override, busy } = studio
  const current: SceneSetup = { ...setup, source: sourceKind(setup.kind, active) }
  const picked = entries.find((s) => s.id === chosen)
  const bound = bindings.current.get(chosen)
  const selected =
    picked && bound && sameFrame(picked, current) && matchesSources(picked, bound, studio) ? chosen : setup.kind
  const close = () => setPanel('')
  useLayoutEffect(() => {
    latest.current = studio
  })
  // A slow permission prompt must not take over after the host changed shots.
  useLayoutEffect(() => {
    setSwitching(false)
    return () => {
      capture.current?.cancel()
      capture.current = undefined
    }
  }, [panel, setup.kind, active, camera, second, override, busy])

  function save(name: string, from: string, replace?: string) {
    const original = entries.find((s) => s.id === from)
    const template = studioScenes.find((s) => s.id === from)
    if (!original && !template && from !== 'current') throw Error('Choose a scene to save.')
    if (from === 'current' && (busy || override)) throw Error('Return to the studio layout before saving this setup.')
    const kind = template ? (template.id as SceneKind) : current.kind
    const next = original ?? {
      ...current,
      kind,
      source: sourceKind(kind, active),
      screenBox: template && kind === 'full' ? null : current.screenBox,
    }
    // A built-in can be copied without turning on its camera. Resolve its inputs
    // only when the host explicitly chooses to use the copy.
    const sources = original
      ? bindings.current.get(original.id)
      : from === 'current' || kind === current.kind
        ? bindSources(next, studio)
        : undefined
    const saved = saveScene(entries, name, next, replace)
    const id = replace ?? saved.at(-1)!.id
    if (sources) bindings.current.set(id, sources)
    else bindings.current.delete(id)
    setEntries(saved)
    if (from === 'current') setChosen(id)
    close()
  }

  function remove(id: string) {
    setEntries(deleteScene(entries, id))
    bindings.current.delete(id)
    if (chosen === id) setChosen('')
    if (request?.id === id) setRequest(undefined)
    if (panel !== 'deleteScenes') close()
  }

  function reconnect(scene: SavedScene, message: string) {
    setRequest(scene)
    setError(message)
    setPanel('recallScene')
  }

  async function recall(scene: SavedScene, sources: SceneSources) {
    if (busy || capture.current) return
    const attempt = sceneCapture()
    capture.current = attempt
    setSwitching(true)
    try {
      const { feeds, commit } = await attempt.prepare(scene, sources, () => latest.current)
      if (attempt !== capture.current) return
      commit()
      bindings.current.set(scene.id, sources)
      latest.current.apply(scene, sources.screen, feeds)
      setChosen(scene.id)
      close()
    } catch {
      if (attempt === capture.current) reconnect(scene, 'The saved source is unavailable. Check your selection.')
    } finally {
      if (attempt === capture.current) {
        capture.current = undefined
        setSwitching(false)
      }
    }
  }

  function pick(id: string) {
    const scene = entries.find((s) => s.id === id)
    if (!scene) {
      if (['addScene', 'editScenes', 'deleteScenes', 'recallScene'].includes(panel)) close()
      setChosen('')
      return false
    }
    const saved = bindings.current.get(id)
    if (saved) void recall(scene, saved)
    else if (scene.kind === 'break' || (scene.kind === 'full' && scene.source === 'sample'))
      void recall(scene, bindSources(scene, studio))
    else reconnect(scene, '')
    return true
  }

  const tools = (dismiss: () => void) => (
    <>
      <button
        className="ev-scene-add"
        disabled={busy || switching}
        onClick={() => {
          dismiss()
          setPanel('addScene')
        }}
      >
        Add scene
      </button>
      <button
        className="ev-scene-edit"
        disabled={busy || switching}
        onClick={() => {
          dismiss()
          setPanel('editScenes')
        }}
      >
        Edit scenes
      </button>
      <button
        className="ev-scenes-cleanup"
        disabled={busy || switching}
        onClick={() => {
          dismiss()
          setPanel('deleteScenes')
        }}
      >
        Delete scenes
      </button>
    </>
  )
  let editor
  if (panel === 'addScene' || panel === 'editScenes') {
    editor = (
      <SceneEditor
        key={panel}
        initial={panel === 'addScene' ? 'add' : 'edit'}
        entries={entries}
        current={describe(current, studio)}
        currentKind={setup.kind}
        selected={chosen || selected}
        onClose={close}
        onSave={save}
        onDelete={remove}
      />
    )
  } else if (panel === 'deleteScenes') {
    editor = (
      <DeleteScenes
        entries={entries}
        selected={override ? '' : selected}
        hidden={hidden}
        onToggle={(id) => setHidden(toggleBuiltIn(hidden, id))}
        onDelete={remove}
        onClose={close}
      />
    )
  } else if (panel === 'recallScene' && request) {
    let candidate: SceneSources | undefined
    let hint = ''
    try {
      candidate = bindSources(request, studio)
    } catch (e) {
      hint = e instanceof Error ? e.message : 'Choose the sources for this scene.'
    }
    editor = (
      <aside className="ev-checkout ev-layout ev-scene-editor" aria-label="Connect scene">
        <header>
          <h2>Connect scene</h2>
          <button aria-label="Close scene" onClick={close}>
            ×
          </button>
        </header>
        <p>
          <strong>{request.name}</strong>
        </p>
        {error && <p role="alert">{error}</p>}
        {candidate ? (
          <>
            <p>Use these sources for this session?</p>
            <p>{describe(request, studio)}</p>
            <button
              className="ev-yt-connect"
              disabled={switching || busy}
              onClick={() => candidate && void recall(request, candidate)}
            >
              Use these sources
            </button>
          </>
        ) : (
          <p>{hint} Then choose this scene again.</p>
        )}
      </aside>
    )
  }
  const list = [...studioScenes.filter((item) => !hidden.includes(item.id)), ...entries]
  const hiddenName = hidden.includes(selected) ? studioScenes.find((item) => item.id === selected)?.name : undefined
  return { selected, switching, list, hiddenName, tools, editor, pick }
}
