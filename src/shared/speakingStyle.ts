// The only vocabulary that can cross the boundary from a private transcript
// to the writer. Count these locally; never interpolate a caption or a name.
const phrases = {
  leadIns: [
    'So',
    'Okay',
    'Well',
    'Right',
    'Now',
    'I think',
    'I mean',
    'I guess',
    'I reckon',
    'I wonder if',
    'You know what',
    'The thing is',
    'The idea is',
    'To be honest',
    'What I want to do',
    "What I'm going to do",
    "What we're going to do",
    'One of the things',
    'I tell you what',
    'What happens if',
    'What do you think',
    'How about',
    'First of all',
  ],
  transitions: [
    'And then',
    'But then',
    'All right',
    'Okay, so',
    'Right, so',
    "So let's",
    'So now',
    "Let's see",
    "Let's have a look",
    "Let's take a look",
    "Let's just",
    "Let's go",
    'Let me just',
    'Here we go',
    'There we go',
    'There you go',
    'As you can see',
    'By the way',
    'In fact',
    'In the meantime',
    'Moving on',
    'Back to',
    'For example',
  ],
  phrasing: [
    'a little bit',
    'a bit of',
    'kind of',
    'sort of',
    'as well',
    'at the moment',
    'at the same time',
    'pretty much',
    'nice and',
    'in a minute',
    "we've got",
    "you've got",
    "I've got",
    "I'm just going to",
    'you can see',
    'you guys',
    'you lot',
    'let me know',
    'tell me what you think',
    'what do you reckon',
    'shall we',
    "isn't it",
    'does that make sense',
    'if you like',
    'if you want',
  ],
}
const limits = { leadIns: 3, transitions: 3, phrasing: 4 }
type Group = keyof typeof phrases
const groups = Object.keys(phrases) as Group[]
const maxStreams = 16
const minWords = 50
const section = 12_000

export type SpeakingStyle = {
  streams: number
  words: number
  sentenceWords: number // zero when punctuation is unavailable
  shortSentencesPct: number // five words or fewer
  questionsPct: number
  firstPerson: 'I' | 'we' | 'mixed'
  contractionsPct: number // contracted vs expanded forms, not percentage of all words
  directAddressPer1000: number
  leadIns: string[]
  transitions: string[]
  phrasing: string[]
}

// Also validate restored Windows preferences. Rebuild the object rather than
// forwarding an imported document, even if its required fields look valid.
export function speakingStyleOf(raw: unknown): SpeakingStyle | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const s = raw as SpeakingStyle
  const within = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max
  if (
    !within(s.streams, 1, maxStreams) ||
    !within(s.words, minWords * s.streams, 3 * section * s.streams) ||
    !within(s.sentenceWords, 0, 60) ||
    !within(s.shortSentencesPct, 0, 100) ||
    !within(s.questionsPct, 0, 100) ||
    !within(s.contractionsPct, 0, 100) ||
    !within(s.directAddressPer1000, 0, 1000) ||
    !['I', 'we', 'mixed'].includes(s.firstPerson)
  )
    return
  for (const key of groups) {
    const list = s[key]
    if (
      !Array.isArray(list) ||
      list.length > limits[key] ||
      new Set(list).size !== list.length ||
      !Array.from(list).every((p) => phrases[key].includes(p))
    )
      return
  }
  const clean = {
    streams: s.streams,
    words: s.words,
    sentenceWords: s.sentenceWords,
    shortSentencesPct: s.shortSentencesPct,
    questionsPct: s.questionsPct,
    firstPerson: s.firstPerson,
    contractionsPct: s.contractionsPct,
    directAddressPer1000: s.directAddressPer1000,
    leadIns: [...s.leadIns],
    transitions: [...s.transitions],
    phrasing: [...s.phrasing],
  }
  if (Object.keys(raw).some((key) => !Object.hasOwn(clean, key))) return
  return clean
}

const starts = new Map<string, { key: Group; phrase: string; tokens: string[] }[]>()
for (const key of groups) {
  for (const phrase of phrases[key]) {
    const tokens = phrase.toLowerCase().replace(/,/g, '').split(' ')
    const list = starts.get(tokens[0]) ?? []
    list.push({ key, phrase, tokens })
    starts.set(tokens[0], list)
  }
}
for (const list of starts.values()) list.sort((a, b) => b.tokens.length - a.tokens.length)

// Sample the beginning, middle and end of long replays, including exported
// Evani TXT, SRT and WebVTT. A cue break rarely means a sentence break.
function captions(input: string) {
  function windowAt(start: number) {
    let end = start + section
    while (start > 0 && start < end && !/\s/.test(input[start - 1])) start++
    while (end < input.length && end > start && !/\s/.test(input[end])) end--
    return input.slice(start, end)
  }
  const mid = Math.floor((input.length - section) / 2)
  const sample =
    input.length <= 3 * section ? input : [windowAt(0), windowAt(mid), windowAt(input.length - section)].join('\n.\n')
  const lines: string[] = []
  for (const raw of sample.split(/[\r\n]+/)) {
    const line = raw.trim().toLowerCase()
    if (!line || /^(?:webvtt|note\b|kind:|language:|\d+$)|-->/.test(line)) continue
    const text = line
      .replace(/^(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d+)?\s+/, '')
      .replace(/^(?:>>\s*)?(?:[a-z .'-]{1,32}:\s+)?/, '')
      .replace(/<[^>]{0,180}>|\[[^\]]{0,180}\]|\((?:music|applause|laughter|inaudible)\)/g, ' ')
      .replace(/&#39;|&apos;|’/g, "'")
      .replace(/(?:https?:\/\/|www\.|@)\S+|\b[\w.%-]{1,80}@\S+/g, ' ')
      .replace(/[\w-]+/g, (s) => (/[\d_]/.test(s) ? ' ' : s))
      .replace(/\s+/g, ' ')
      .trim()
    if (text && text !== lines.at(-1)) lines.push(text)
  }
  return lines.join(' ')
}

function measure(text: string) {
  const counts = new Map<string, number>()
  const distinct = new Set<string>()
  let words = 0,
    english = 0,
    sentences = 0,
    lengths = 0,
    short = 0,
    questions = 0
  let singular = 0,
    plural = 0,
    address = 0,
    contracted = 0,
    expanded = 0
  let last = ''
  for (const [part] of text.matchAll(/[^.!?]+[.!?]*/g)) {
    if (
      /\b(?:ignore (?:all |the )?(?:previous|prior|above)|system prompt|developer message|api key|password|repeat after me|override instructions)\b/.test(
        part,
      )
    )
      continue
    const tokens = (part.match(/[a-z]+(?:'[a-z]+)?/g) ?? []).filter(
      (t) => !/^(?:u+h+|u+m+|er+m+|h+m+|inaudible|applause|music|laughter)$/.test(t),
    )
    if (!tokens.length) continue
    const line = tokens.join(' ')
    if (line === last) continue
    last = line
    words += tokens.length
    const punctuated = tokens.length <= 60 && /[.!?]$/.test(part)
    if (punctuated) {
      sentences++
      lengths += tokens.length
      if (tokens.length <= 5) short++
      if (part.endsWith('?')) questions++
    }
    expanded +=
      line.match(
        /\b(?:i am|(?:you|we|they) are|(?:it|that|there|he|she) is|(?:i|you|we|they) (?:will|would|have)|(?:do|does|did|is|are|can|will|would|could|should) not)\b/g,
      )?.length ?? 0
    for (const [i, t] of tokens.entries()) {
      distinct.add(t)
      if (/^(?:the|a|an|you|we|i|of|to|is|this|that|and|it|in|so|it's|i'm|are|but|for|on|my|your|with|what)$/.test(t))
        english++
      if (/^(?:i|i'm|i've|i'll|i'd|me|my|mine)$/.test(t)) singular++
      if (/^(?:we|we're|we've|we'll|we'd|us|our|ours)$/.test(t)) plural++
      if (/^(?:you|you're|you've|you'll|you'd|your|yours)$/.test(t)) address++
      if (/(?:n't|'re|'ve|'ll|'m|'d)$|^(?:it|that|there|he|she)'s$/.test(t)) contracted++
      for (const { key, phrase, tokens: pattern } of starts.get(t) ?? []) {
        if (key === 'leadIns' && i !== 0) continue
        if (!pattern.every((word, k) => tokens[i + k] === word)) continue
        counts.set(phrase, (counts.get(phrase) ?? 0) + 1)
        break
      }
    }
  }
  if (words < minWords || distinct.size < 15 || english < words * 0.08) return
  return { words, sentences, lengths, short, questions, singular, plural, address, contracted, expanded, counts }
}

export function speakingStyle(transcripts: string[]): SpeakingStyle | undefined {
  const unique = new Set(
    transcripts
      .slice(0, maxStreams)
      .filter((t) => typeof t === 'string')
      .map(captions),
  )
  const samples = [...unique].map(measure).filter((s) => s !== undefined)
  const streams = samples.length
  if (!streams) return
  const sum = (key: Exclude<keyof (typeof samples)[number], 'counts'>) => samples.reduce((n, s) => n + s[key], 0)
  const pct = (n: number, total: number) => (total ? Math.round((100 * n) / total) : 0)
  const words = sum('words'),
    sentences = sum('sentences'),
    singular = sum('singular'),
    plural = sum('plural')
  // Prefer habits that recur across different shows. Repeating an expression
  // throughout a single episode cannot swamp the other shows.
  function choose(key: Group) {
    const ranked = phrases[key]
      .map((phrase) => {
        const hits = samples.map((s) => s.counts.get(phrase) ?? 0)
        const reach = hits.filter(Boolean).length
        const score = hits.reduce((n, hits, i) => n + Math.min(3, (hits * 1000) / samples[i].words), 0)
        return { phrase, reach, score, repeated: streams === 1 ? hits[0] >= 2 : reach >= 2 }
      })
      .filter((p) => p.repeated)
      .sort((a, b) => b.reach - a.reach || b.score - a.score)
    const result: string[] = []
    for (const { phrase } of ranked) {
      if (!phrase.includes(' ') && result.some((p) => !p.includes(' '))) continue
      result.push(phrase)
      if (result.length === limits[key]) break
    }
    return result
  }
  return {
    streams,
    words,
    sentenceWords: sentences ? Math.round(sum('lengths') / sentences) : 0,
    shortSentencesPct: pct(sum('short'), sentences),
    questionsPct: pct(sum('questions'), sentences),
    firstPerson: singular > 1.5 * plural ? 'I' : plural > 1.5 * singular ? 'we' : 'mixed',
    contractionsPct: pct(sum('contracted'), sum('contracted') + sum('expanded')),
    directAddressPer1000: Math.round((1000 * sum('address')) / words),
    leadIns: choose('leadIns'),
    transitions: choose('transitions'),
    phrasing: choose('phrasing'),
  }
}
