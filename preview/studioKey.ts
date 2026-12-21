import { studioHeaders } from './windowId'
import type { KeyRequest } from '../src/renderer/src/components/ProducerKeySettings'

export const studioKey: KeyRequest = async (action, value) => {
  const result = await fetch('/producer/key', {
    method: 'POST',
    headers: { ...studioHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, value }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(26000),
  })
  if (!result.ok) throw Error()
  return result.json()
}
