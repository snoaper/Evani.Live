import { useState } from 'react'
import type { LiveSceneView } from '../../../shared/liveStream'
import { SCENE_NAME_MAX, cleanSceneName, sceneToolsFor } from '../../../shared/liveLayout'
import './sceneActions.css'

type SceneEdit = { op: 'add' | 'rename'; id: string; name: string } | { op: 'remove'; id: string }

// Both the Scenes menu and the full layer editor operate on the selected, saved scene.
// The parent keys this form by scene ID so a deck switch cannot retarget an unfinished edit.
export function SceneActions({ sc, live, disabled, run, edit }: {
  sc: LiveSceneView
  live: boolean
  disabled?: boolean
  run: (op: SceneEdit) => void
  edit?: () => void
}) {
  const { id, name, paired, canAdd, canRename, canRemove } = sceneToolsFor(sc.scenes, sc.sceneId, live)
  const [action, setAction] = useState<SceneEdit['op']>()
  const [text, setText] = useState('')
  const start = (op: SceneEdit['op']) => {
    setText(op === 'rename' ? name : '')
    setAction(op)
  }
  const value = cleanSceneName(text)
  const allowed = action === 'remove' ? canRemove : !!value && (action === 'add' ? canAdd : canRename)
  return (
    <div className="ls-scene-actions" role="group" aria-label="Manage selected scene">
      {edit && <strong title={name}>{name}</strong>}
      {action ? (
        <form onSubmit={event => {
          event.preventDefault()
          if (!allowed || disabled) return
          run(action === 'remove' ? { op: action, id } : { op: action, id, name: value })
          setAction(undefined)
        }}>
          {action === 'remove' ? <span>Delete “{name}”?</span> : (
            <label>
              {action === 'add' ? 'Copy the current layout into a new scene' : 'Scene name'}
              <input aria-label="Scene name" maxLength={SCENE_NAME_MAX} value={text} autoFocus
                onChange={event => setText(event.currentTarget.value)} />
            </label>
          )}
          <button type="submit" disabled={!allowed || disabled}
            className={action === 'remove' ? 'danger-text' : 'primary'}
            data-test={action === 'remove' ? 'live-scene-delete-sure' : 'live-scene-save'}>
            {action === 'remove' ? 'Delete' : action === 'add' ? 'Add scene' : 'Save'}
          </button>
          <button type="button" onClick={() => setAction(undefined)}>Cancel</button>
        </form>
      ) : (
        <>
          {edit && <button type="button" disabled={disabled} onClick={edit}>Edit scene</button>}
          <button type="button" disabled={disabled || !canAdd} data-test="live-scene-new" onClick={() => start('add')}
            title={paired ? 'Choose a single-camera or screen scene to copy' : !canAdd ? 'Nine scenes saved' : 'Copy this setup'}>
            Add scene
          </button>
          <button type="button" disabled={disabled || !canRename} onClick={() => start('rename')}>Rename</button>
          {sc.scenes.length > 1 && <button type="button" disabled={disabled || !canRemove} data-test="live-scene-delete"
            title={!canRemove ? paired ? 'Switch scenes before removing a live pair' : 'Keep one scene without a second camera' : undefined}
            onClick={() => start('remove')}>Delete</button>}
        </>
      )}
    </div>
  )
}
