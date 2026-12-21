import React, { useState } from 'react'
import {
  TEMPLATE_LABEL_LENGTH,
  TEMPLATE_LIMIT,
  duplicateTemplate,
  templateLabel,
  type IntroTemplate,
  type IntroTemplateAction,
} from '../../../shared/introTemplates'
import './introTemplates.css'

interface Props {
  templates?: IntroTemplate[]
  canSave: boolean
  disabled: boolean
  edit: (action: IntroTemplateAction) => Promise<boolean>
}

export function IntroTemplates({ templates = [], canSave, disabled, edit }: Props) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [selection, setSelection] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (!templates.length && !canSave) return null
  const chosen = templates.find((t) => t.id === selection) ?? templates.find((t) => t.current) ?? templates[0]
  const label = templateLabel(name)
  const duplicate = duplicateTemplate(templates, label)
  const unsaved = canSave && templates.length > 0 && !templates.some((t) => t.current)
  const full = templates.length >= TEMPLATE_LIMIT
  const locked = disabled || pending
  async function apply(action: IntroTemplateAction) {
    if (locked) return
    setPending(true)
    setError('')
    try {
      if (!(await edit(action))) return
      if (action.kind === 'saveTemplate') setName('')
      if (action.kind !== 'useTemplate') setSelection('')
      setConfirm('')
    } catch {
      setError('Could not update intro templates. Check the studio and try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="ev-intro-templates">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setConfirm('')
        }}
      >
        {templates.length ? 'Intro templates (' + templates.length + ')' : 'Save as template'}
      </button>
      {open && (
        <>
          {chosen && (
            <div>
              <select
                aria-label="Intro template"
                disabled={locked}
                value={chosen.id}
                onChange={(e) => {
                  setSelection(e.target.value)
                  setConfirm('')
                }}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                    {t.current ? ' · Current' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={locked || chosen.current || confirm === chosen.id}
                onClick={() => void apply({ kind: 'useTemplate', templateId: chosen.id })}
              >
                Use
              </button>
              <button type="button" disabled={locked} onClick={() => setConfirm(chosen.id)}>
                Remove
              </button>
            </div>
          )}
          {chosen && confirm === chosen.id ? (
            <>
              <small>Remove “{chosen.label}” from templates? Your current intro stays in place.</small>
              <div>
                <button type="button" disabled={locked} onClick={() => setConfirm('')}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void apply({ kind: 'removeTemplate', templateId: chosen.id })}
                >
                  Remove template
                </button>
              </div>
            </>
          ) : (
            canSave &&
            (full ? (
              <small>Remove a template to save another.</small>
            ) : (
              <>
                <div>
                  <input
                    aria-label="Intro template name"
                    type="text"
                    placeholder="Template name"
                    value={name}
                    disabled={locked}
                    maxLength={TEMPLATE_LABEL_LENGTH}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={locked || !label || duplicate}
                    onClick={() => void apply({ kind: 'saveTemplate', label })}
                  >
                    Save
                  </button>
                </div>
                {duplicate && <small>Choose a different template name.</small>}
                {!duplicate && unsaved && (
                  <small>Save the current intro here before switching if you want to reuse it.</small>
                )}
              </>
            ))
          )}
          {error && <small role="alert">{error}</small>}
        </>
      )}
    </div>
  )
}
