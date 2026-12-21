export type AgendaBrand = { channel: string; banner?: string; logo?: string }
export type AgendaBrief = AgendaBrand & { title: string; topics: string[] }
export type AgendaStyle = { background: string; accent: string; layout: 'list' | 'cards'; headline: string }
export type AgendaPage = {
  brand: AgendaBrand
  style: AgendaStyle
  topics: string[]
  links: string[]
  current: number
  done: boolean[]
}
