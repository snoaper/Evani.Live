import { speakingStyleOf, type SpeakingStyle } from './speakingStyle'

export type SpeakingProfile = { style?: SpeakingStyle; notes: string }
export type SpeakingRequest = {
  action: 'status' | 'build' | 'save' | 'remove'
  notes?: string
  revision?: string
  style?: SpeakingStyle
}
export type SpeakingResponse = { profile?: SpeakingProfile; error?: string; cancelled?: boolean }
export type ProfileRequest = (input: SpeakingRequest) => Promise<SpeakingResponse>
export type ScriptRequest = (text: string) => Promise<string>

export const notesLimit = 1600
export function unsafeScript(text: string) {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{28,}|AIza[\w-]{30,}|ya29\.[\w.-]+)|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:bearer|(?:[\w.-]+_)?(?:api[_-]?key|token|password))[\s=:]+[^\s]{8,}/i.test(
    text,
  )
}

export function cleanSpeakingProfile(raw: unknown): SpeakingProfile | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const p = raw as Partial<SpeakingProfile>
  if (p.notes !== undefined && typeof p.notes !== 'string') return
  const notes = p.notes?.trim() || ''
  if (notes.length > notesLimit || unsafeScript(notes)) return
  const style = speakingStyleOf(p.style)
  if (p.style !== undefined && !style) return
  if (style) return { style, notes }
  if (notes) return { notes }
}
