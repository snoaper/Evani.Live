import { studioHeaders } from './windowId'
import type { PlannerRequestFn } from '../src/shared/plannerIPC'

export const planVoice: PlannerRequestFn = async (command) => {
  const response = await fetch('/producer/plan', {
    method: 'POST',
    headers: studioHeaders,
    body: JSON.stringify(command),
    keepalive: command.type === 'stop',
    signal: AbortSignal.timeout(command.type === 'offer' ? 20000 : 4000),
  })
  if (!response.ok) throw Error('Could not reach the studio.')
  return response.json()
}

// Private agenda items never belong in the public listing. Keep the same
// per-event storage as the live panel when a draft becomes a YouTube event.
export function agendaText(id: string) {
  try {
    const topics = JSON.parse(localStorage.getItem('evani-agenda-v1:' + id) || '[]')
    return Array.isArray(topics) ? topics.join('\n') : ''
  } catch {
    return ''
  }
}
export function storeAgenda(id: string, topics: string[]) {
  localStorage.setItem('evani-agenda-v1:' + id, JSON.stringify(topics))
}
export function moveAgenda(id: string, eventId?: string) {
  const before = 'evani-agenda-v1:' + id
  const topics = localStorage.getItem(before)
  if (!topics || id === eventId) return
  if (eventId) localStorage.setItem('evani-agenda-v1:' + eventId, topics)
  const links = localStorage.getItem(before + ':links')
  if (eventId && links) localStorage.setItem('evani-agenda-v1:' + eventId + ':links', links)
  localStorage.removeItem(before + ':links')
  localStorage.removeItem(before)
}
