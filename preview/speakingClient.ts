import type { ProfileRequest } from '../src/shared/speakingProfile'
import { studioHeaders } from './windowId'

async function request(path: string, data: unknown) {
  const response = await fetch('/producer/' + path, {
    method: 'POST',
    headers: { ...studioHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(path === 'rewrite' ? 110000 : 15000),
  }).catch(() => null)
  if (!response?.ok) throw Error('Could not reach the current studio. Check your channel and try again.')
  return response.json()
}

export const studioProfile: ProfileRequest = (input) => request('speaking-profile', input)

export async function studioRewrite(script: string, revision?: string): Promise<string> {
  const response = await request('rewrite', { script, revision })
  if (typeof response.script !== 'string' || !response.script.trim())
    throw Error(response.error || 'Could not rewrite that script.')
  return response.script
}
