import { useState } from 'react'
import type { LiveSceneView } from '../../../shared/liveStream'
import { SCENE_NAME_MAX, cleanSceneName, sceneToolsFor } from '../../../shared/liveLayout'
import './sceneActions.css'

type SceneEdit = { op: 'add' | 'rename'; id: string; name: string } | { op: 'remove'; id: string; confirmed: true; revision: number }

// Both the Scenes menu and the full layer editor operate on the selected, saved scene.
// The parent keys this form by scene ID so a deck switch cannot retarget an unfinished edit.
export function SceneActions({ sc, live, disabled, run, edit }: {
  sc: LiveSceneView
  live: boolean
  disabled?: boolean
  run: (op: SceneEdit) => void
  edit?: () => void
}) {
  const { id, name, paired, canAdd, canRename, targets } = sceneToolsFor(sc.scenes, sc.sceneId, live)
  const [action, setAction] = useState<SceneEdit['op']>()
  const [text, setText] = useState('')
  const [selection, select] = useState<{ id: string; revision: number }>()
  const target = selection?.revision === sc.sceneRevision ? targets.find(row => row.id === selection?.id && row.canRemove) : undefined
  const start = (op: SceneEdit['op']) => {
    select(undefined)
    setText(op === 'rename' ? name : '')
    setAction(op)
  }
  const value = cleanSceneName(text)
  const allowed = action === 'remove' ? !!target : !!value && (action === 'add' ? canAdd : canRename)
  return (
    <div className="ls-scene-actions" role="group" aria-label="Manage selected scene">
      {edit && <strong title={name}>{name}</strong>}
      {action ? (
        <form onSubmit={event => {
          event.preventDefault()
          if (!allowed || disabled) return
          if (action === 'remove') {
            if (!target) return
            run({ op: action, id: target.id, confirmed: true, revision: sc.sceneRevision })
            select(undefined)
            if (target.id !== id && targets.length > 2) return
          } else run({ op: action, id, name: value })
          setAction(undefined)
        }}>
          {action === 'remove' ? (
            <>
              <label>
                Delete scenes
                <select aria-label="Scene to delete" autoFocus value={target?.id ?? ''} disabled={disabled}
                  onChange={event => select({ id: event.currentTarget.value, revision: sc.sceneRevision })}>
                  <option value="">Choose a saved scene</option>
                  {targets.map((row, i) => <option key={row.id} value={row.id} disabled={!row.canRemove}>
                    {i + 1}. {row.name}{!row.canRemove ? row.id === id && paired ? ' · Live pair' : ' · Keep one regular scene' : row.id === id ? ' · Current' : ''}
                  </option>)}
                </select>
              </label>
              {target && <span role="status">Delete “{target.name}”? {target.id === id
                ? live ? 'This will switch the scene on air.' : 'This will switch the preview.'
                : 'The current scene will stay on screen.'}</span>}
            </>
          ) : (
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
          <button type="button" onClick={() => setAction(undefined)}>{action === 'remove' && !target ? 'Done' : 'Cancel'}</button>
        </form>
      ) : (
        <>
          {edit && <button type="button" disabled={disabled} onClick={edit}>Edit scene</button>}
          <button type="button" disabled={disabled || !canAdd} data-test="live-scene-new" onClick={() => start('add')}
            title={paired ? 'Choose a single-camera or screen scene to copy' : !canAdd ? 'Nine scenes saved' : 'Copy this setup'}>
            Add scene
          </button>
          <button type="button" disabled={disabled || !canRename} onClick={() => start('rename')}>Rename</button>
          {targets.length > 1 && <button type="button" disabled={disabled || !targets.some(row => row.canRemove)} data-test="live-scene-delete"
            title="Choose a saved scene without switching to it" onClick={() => start('remove')}>Delete scenes</button>}
        </>
      )}
    </div>
  )
}
