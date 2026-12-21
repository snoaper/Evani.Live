import {
  cleanAgenda,
  producerActionOf,
  type ProducerAction,
  type ProducerAgenda,
  type ProducerView,
} from './liveProducer'

export type TemplateAction = Extract<ProducerAction, { type: 'agendaTemplate' }>
type Template = Pick<ProducerAgenda, 'topics' | 'links'> & { name: string }
type Storage = { read(): string | null; write(text: string): void }

function template(name: string, value: unknown): Template | undefined {
  const valid = producerActionOf({ type: 'agenda', agenda: value })
  if (valid?.type !== 'agenda' || !valid.agenda.topics.length) return
  const { topics, links } = valid.agenda
  return { name, topics, ...(links ? { links } : {}) }
}

const key = (name: string) => name.normalize('NFC').toLowerCase()

// Persist only the topic labels and approved links. Prior show progress,
// consent to show a page, voice state and artwork never come along.
export class AgendaTemplates {
  private entries: Template[] = []
  private unavailable = false
  view: NonNullable<ProducerView['agendaTemplates']> = { names: [], note: '' }

  constructor(private readonly storage: Storage) {
    try {
      const raw = storage.read()
      if (raw === null) return
      const rows = JSON.parse(raw)
      if (!Array.isArray(rows) || rows.length > 64) throw Error()
      const seen = new Set<string>()
      this.entries = rows.map((row) => {
        const action = producerActionOf({ type: 'agendaTemplate', op: 'use', name: row.name, request: 1 })
        if (action?.type !== 'agendaTemplate' || seen.has(key(action.name))) throw Error()
        seen.add(key(action.name))
        const clean = template(action.name, row)
        if (!clean) throw Error()
        return clean
      })
      this.view.names = this.entries.map((t) => t.name)
    } catch {
      this.unavailable = true
      this.view.note = 'Could not read local templates. Your agenda still works.'
    }
  }

  apply(action: TemplateAction, current: ProducerAgenda): ProducerAgenda | undefined {
    const checked = producerActionOf(action)
    if (checked?.type !== 'agendaTemplate' || this.unavailable) {
      const note = this.unavailable ? this.view.note : 'Choose a name up to 60 characters without control characters.'
      this.view = { names: this.view.names, request: action.request, ok: false, note }
      return
    }
    const { name, op, request } = checked
    const reply = (note: string, ok = false) => {
      this.view = { names: this.entries.map((t) => t.name), request, note, ok }
      return undefined
    }
    const index = this.entries.findIndex((t) => key(t.name) === key(name))
    if (op === 'save' && index >= 0) return reply('That name is taken. Select the template to update it.')
    if (op !== 'save' && index < 0) return reply('Select a saved template.')
    if (op === 'use') {
      reply('Template loaded. Progress reset.', true)
      return cleanAgenda(this.entries[index])
    }

    const next = this.entries.slice()
    if (op === 'delete') next.splice(index, 1)
    else {
      const entry = template(index >= 0 ? next[index].name : name, current)
      if (!entry) return reply('Save your agenda first.')
      if (op === 'save' && next.length >= 64) return reply('Delete a template to make room for a new one.')
      if (op === 'save') next.push(entry)
      else next[index] = entry
    }
    try {
      this.storage.write(JSON.stringify(next))
    } catch {
      return reply('Could not write templates. Check local storage.')
    }
    this.entries = next
    return reply(op === 'delete' ? 'Template deleted.' : 'Template saved.', true)
  }
}
