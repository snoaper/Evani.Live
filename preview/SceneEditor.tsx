import { useState } from 'react'
import { studioScenes } from './scenes'
import './sceneEditor.css'

interface Props {
  initial: 'add' | 'edit'
  entries: { id: string; name: string; kind: string }[]
  current: string
  currentKind: string
  selected: string
  onClose: () => void
  onSave: (name: string, source: string, replace?: string) => void
  onDelete: (id: string) => void
}

function LayoutIcon({ kind }: { kind: string }) {
  const person = <path d="M-9 10a9 8 0 0 1 18 0ZM0 0a5 5 0 1 0 0-10 5 5 0 0 0 0 10" />
  return (
    <svg aria-hidden="true" viewBox="0 0 64 36" width="64" fill="var(--mint)">
      <rect width="64" height="36" rx="5" fill="#163831" />
      {kind === 'twoCameras' ? (
        <>
          <rect x="32" width="32" height="36" rx="4" fill="#213650" />
          <g transform="translate(16 18)">{person}</g>
          <g transform="translate(48 18)" fill="#a4caff">
            {person}
          </g>
        </>
      ) : kind === 'cameraOnly' ? (
        <g transform="translate(32 18)">{person}</g>
      ) : kind === 'break' ? (
        <path d="M25 10h5v16h-5zM34 10h5v16h-5z" />
      ) : (
        <>
          <path d="M5 6h54M5 11h20" stroke="#75bcad" strokeWidth="2" />
          {kind === 'cameraCorner' && <g transform="translate(51 24) scale(.8)">{person}</g>}
        </>
      )}
    </svg>
  )
}

type CleanupProps = Pick<Props, 'entries' | 'selected' | 'onClose' | 'onDelete'> & {
  hidden: string[]
  onToggle: (id: string) => void
}

export function DeleteScenes({ entries, selected, hidden, onClose, onDelete, onToggle }: CleanupProps) {
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const target = entries.find((s) => s.id === pending)

  function change(action: () => void) {
    try {
      action()
      setPending('')
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the scene list.')
    }
  }

  return (
    <aside className="ev-checkout ev-layout ev-scene-editor ev-scenes-list" aria-label="Delete scenes">
      <header>
        <h2>Delete scenes</h2>
        <button aria-label="Close scene manager" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ev-scenes-scroll">
        <h3>
          Saved scenes <span>{entries.length}</span>
        </h3>
        {!entries.length && <p>No saved scenes on this Mac.</p>}
        {entries.map((scene) => (
          <div className="ev-scene-item" key={scene.id}>
            {target === scene ? (
              <div className="ev-scene-confirm">
                <strong>Delete “{scene.name}”?</strong>
                <p>This removes the saved layout. The picture stays as it is.</p>
                <div className="ev-scene-actions">
                  <button
                    autoFocus
                    className="ev-record-local"
                    onClick={() => {
                      setPending('')
                      setError('')
                    }}
                  >
                    Keep scene
                  </button>
                  <button className="ev-record-local ev-scene-delete" onClick={() => change(() => onDelete(scene.id))}>
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <>
                <LayoutIcon kind={scene.kind} />
                <div>
                  <strong>{scene.name}</strong>
                  {scene.id === selected && <small>Current scene</small>}
                </div>
                <button
                  className="ev-record-local ev-scene-delete"
                  aria-label={'Delete ' + scene.name}
                  onClick={() => {
                    setPending(scene.id)
                    setError('')
                  }}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        ))}
        <h3>Built-in scenes</h3>
        <p>Hide shortcuts you don’t use. Show them again here anytime.</p>
        {studioScenes.map((scene) => {
          const hide = !hidden.includes(scene.id)
          const action = hide ? 'Hide' : 'Show'
          return (
            <div className="ev-scene-item" key={scene.id} data-hidden={!hide}>
              <LayoutIcon kind={scene.id} />
              <div>
                <strong>{scene.name}</strong>
                {scene.id === selected && <small>Current scene</small>}
              </div>
              <button
                className="ev-record-local"
                aria-label={action + ' ' + scene.name}
                onClick={() => change(() => onToggle(scene.id))}
              >
                {action}
              </button>
            </div>
          )
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="ev-yt-connect" onClick={onClose}>
        Done
      </button>
    </aside>
  )
}

export function SceneEditor({ initial, entries, current, currentKind, selected, onClose, onSave, onDelete }: Props) {
  const adding = initial === 'add'
  const choices = [...entries, ...studioScenes]
  function initialName(id: string) {
    const original = studioScenes.find((s) => s.id === id)
    if (!original) return entries.find((s) => s.id === id)?.name ?? ''
    const label = original.name + ' copy'
    let name = label
    for (let n = 2; entries.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) name = label + ' ' + n
    return name
  }

  const [id, setId] = useState(adding ? '' : (choices.find((s) => s.id === selected)?.id ?? choices[0].id))
  const [name, setName] = useState(() => initialName(id))
  const [useCurrent, setUseCurrent] = useState(adding)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const saved = entries.find((s) => s.id === id)
  const layout = studioScenes.find((s) => s.id === (saved?.kind ?? id))
  const canSave = !!name.trim() && (adding || !!layout) && (useCurrent || name.trim() !== saved?.name)
  const title = adding ? 'Add scene' : 'Edit scenes'

  function choose(next: string) {
    setId(next)
    setName(initialName(next))
    setUseCurrent(false)
    setDeleting(false)
    setError('')
  }

  return (
    <aside className="ev-checkout ev-layout ev-scene-editor" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button aria-label="Close scene editor" onClick={onClose}>
          ×
        </button>
      </header>
      {!adding && (
        <label>
          Scene to edit
          <select autoFocus value={id} onChange={(e) => choose(e.target.value)}>
            {!!entries.length && (
              <optgroup label="Saved scenes">
                {entries.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Built-in scenes">
              {studioScenes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      )}
      {deleting && saved ? (
        <>
          <p role="status">Delete “{saved.name}” from this Mac?</p>
          <div className="ev-scene-actions">
            <button
              autoFocus
              className="ev-record-local"
              onClick={() => {
                setDeleting(false)
                setError('')
              }}
            >
              Keep scene
            </button>
            <button
              className="ev-record-local ev-scene-delete"
              onClick={() => {
                try {
                  onDelete(saved.id)
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Could not delete the scene.')
                }
              }}
            >
              Delete
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!canSave) return
            try {
              onSave(name.trim(), useCurrent ? 'current' : id, saved?.id)
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not save the scene.')
            }
          }}
        >
          <label>
            Scene name
            <input
              type="text"
              autoFocus={adding}
              value={name}
              maxLength={48}
              placeholder="e.g. Desk demo"
              onChange={(e) => {
                setName(e.target.value)
                setError('')
              }}
            />
          </label>
          {!adding && !saved && <p>Saving a copy keeps the original scene.</p>}
          {!adding && (
            <label className="ev-scene-replace">
              <input
                type="checkbox"
                checked={useCurrent}
                onChange={(e) => {
                  setUseCurrent(e.target.checked)
                  setError('')
                }}
              />
              Use current setup
            </label>
          )}
          <div className="ev-scene-layout" aria-live="polite">
            <LayoutIcon kind={useCurrent ? currentKind : (layout?.id ?? '')} />
            <div>
              <strong>{useCurrent ? 'Current setup' : saved ? 'Saved layout' : 'Built-in layout'}</strong>
              <p>{useCurrent ? current : layout?.name}</p>
            </div>
          </div>
          <div className="ev-scene-actions">
            {saved && (
              <button
                className="ev-scene-delete"
                type="button"
                onClick={() => {
                  setDeleting(true)
                  setError('')
                }}
              >
                Delete scene
              </button>
            )}
            <button type="submit" className="ev-yt-connect" disabled={!canSave}>
              {adding ? 'Save scene' : saved ? 'Save changes' : 'Save copy'}
            </button>
          </div>
          <small>
            {adding || useCurrent
              ? 'Layouts stay on this Mac. Choose your sources again after reopening.'
              : 'To change the framing, arrange it in Layout first. Then select Use current setup.'}
          </small>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </aside>
  )
}
