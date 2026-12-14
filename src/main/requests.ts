import { randomUUID } from 'node:crypto'
import type { PlannedStream } from '../shared/liveShow'

type Job = { id: string; kind: string; prompt: string; complete: (value: string, cancel?: boolean) => void }
const jobs = new Map<string, Job>()
let notify: (count: number) => void = () => {}
export function onRequests(fn: typeof notify) {
  notify = fn
}
export function pending() {
  return [...jobs.values()].map(({ id, kind, prompt }) => ({ id, kind, prompt }))
}
export function finish(id: string, value: string, cancel = false) {
  const job = jobs.get(id)
  if (!job) throw Error('This request has expired or was already completed.')
  job.complete(value, cancel)
}
export function askCodex(kind: string, prompt: string, signal?: AbortSignal): Promise<string> {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const cancel = () => complete('', true)
    const timeout = setTimeout(cancel, 15 * 60 * 1000)
    function complete(value: string, cancelled = false) {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      jobs.delete(id)
      notify(jobs.size)
      if (cancelled)
        reject(Error('Request ended. Ask Codex to handle pending Evani Live requests after starting a new draft.'))
      else resolve(value)
    }
    jobs.set(id, { id, kind, prompt, complete })
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    else notify(jobs.size)
  })
}
export function requestThumbnail(plan: PlannedStream, relativePath: string, onCancel: () => void) {
  const brief = {
    title: plan.title,
    tagline: plan.tagline,
    description: plan.description,
    relativePath,
    format: '1280x720 PNG under 2 MB',
  }
  void askCodex('thumbnail', JSON.stringify(brief)).catch(onCancel)
}
