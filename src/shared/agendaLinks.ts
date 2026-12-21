// The private Windows strip embeds this factory in an isolated WebView. Keep
// its dependencies local so that both studios use exactly the same URL rules.
export function agendaTools() {
  function agendaLink(raw: unknown): string {
    if (typeof raw !== 'string') return ''
    const value = raw.trim()
    if (value.length > 2048 || !/^https:\/\/[^/@?#]+(?:[/?#]|$)/i.test(value) || /[\s\p{Cc}\p{Cf}\\]/u.test(value)) return ''
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? value : ''
    } catch {
      return ''
    }
  }

  // A line without a URL still gets an empty link so the indexes match.
  function parseAgendaLines(text: string): { topics: string[]; links: string[] } | null {
    const topics: string[] = []
    const links: string[] = []
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+/gu, ' ').trim()
      if (!line) continue
      const split = line.indexOf('|')
      const topic = split < 0 ? line : line.slice(0, split).trimEnd()
      const link = split < 0 ? '' : agendaLink(line.slice(split + 1))
      if (!topic || (split >= 0 && !link)) return null
      topics.push(topic)
      links.push(link)
    }
    return { topics, links }
  }
  return { agendaLink, parseAgendaLines }
}

export const { agendaLink, parseAgendaLines } = agendaTools()
