// Display names and immutable library IDs only. Neither the file path nor
// a Mac media token is part of a template action.
export type IntroTemplate = { id: string; label: string; current?: boolean }
export type IntroTemplateAction =
  { kind: 'saveTemplate'; label: string } | { kind: 'useTemplate' | 'removeTemplate'; templateId: string }

export const TEMPLATE_LIMIT = 50
export const TEMPLATE_LABEL_LENGTH = 60

export function templateLabel(raw: unknown) {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Cf}]/u.test(raw)) return ''
  const label = raw.normalize('NFC').trim().replace(/\s+/gu, ' ')
  return label.length <= TEMPLATE_LABEL_LENGTH ? label : ''
}

export function duplicateTemplate(list: IntroTemplate[], label: string) {
  return list.some((t) => t.label.toLowerCase() === label.toLowerCase())
}
