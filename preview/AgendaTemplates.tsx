import { useState } from 'react'
import { AgendaTemplates, type TemplateAction } from '../src/shared/agendaTemplates'
import type { ProducerAgenda } from '../src/shared/liveProducer'

const storageKey = 'evani-agenda-templates-v1'

export function TemplatePicker({ agenda, onLoad }: { agenda: ProducerAgenda; onLoad: (next: ProducerAgenda) => void }) {
  const [library] = useState(
    () =>
      new AgendaTemplates({
        read: () => localStorage.getItem(storageKey),
        write: (text) => localStorage.setItem(storageKey, text),
      }),
  )
  const [selected, select] = useState('')
  const [name, rename] = useState('')
  const [confirm, ask] = useState<'replace' | 'delete'>()
  const [note, status] = useState(library.view.note)
  const { names } = library.view
  const canSave = !!agenda.topics.length

  function apply(op: TemplateAction['op']) {
    const target = op === 'save' ? name.trim() : selected
    const next = library.apply({ type: 'agendaTemplate', request: 1, name: target, op }, agenda)
    ask(undefined)
    status(library.view.note)
    if (!library.view.ok) return
    if (op === 'delete') select('')
    if (op === 'save') {
      select(target)
      rename('')
    }
    if (next) onLoad(next)
  }

  return (
    <details
      className="eap-templates"
      onToggle={(e) => {
        if (!e.currentTarget.open) ask(undefined)
      }}
    >
      <summary>Templates{names.length ? ' · ' + names.length : ''}</summary>
      {!!names.length && (
        <div>
          <select
            aria-label="Agenda template"
            value={selected}
            onChange={(e) => {
              select(e.target.value)
              status('')
              ask(undefined)
            }}
          >
            <option value="">Choose a template</option>
            {names.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
          <button type="button" disabled={!selected} onClick={() => apply('use')}>
            Use
          </button>
        </div>
      )}
      {confirm ? (
        <div>
          <span>
            {confirm === 'delete' ? 'Delete' : 'Replace'} “{selected}”?
          </span>
          <button type="button" onClick={() => apply(confirm)}>
            Confirm
          </button>
          <button type="button" onClick={() => ask(undefined)}>
            Cancel
          </button>
        </div>
      ) : selected ? (
        <div>
          <button type="button" disabled={!canSave} onClick={() => ask('replace')}>
            Update from agenda
          </button>
          <button type="button" onClick={() => ask('delete')}>
            Delete
          </button>
          {canSave && (
            <button
              type="button"
              onClick={() => {
                select('')
                status('')
              }}
            >
              New
            </button>
          )}
        </div>
      ) : (
        canSave && (
          <div>
            <input
              type="text"
              maxLength={60}
              aria-label="Template name"
              placeholder="Template name"
              value={name}
              onChange={(e) => {
                rename(e.target.value)
                status('')
              }}
            />
            <button type="button" disabled={!name.trim()} onClick={() => apply('save')}>
              Save template
            </button>
          </div>
        )
      )}
      <p role="status">
        {note ||
          (selected
            ? 'Use replaces the agenda and resets progress.'
            : canSave
              ? 'Save topics and links on this Mac.'
              : 'Save your agenda to make a template.')}
      </p>
    </details>
  )
}
