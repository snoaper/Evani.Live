type Cue = { start: number; end: number; text: string }
type Idea = Cue & { title: string }
type Candidate = { first: number; last: number; end: number; title: string; score: number }

const minSeconds = 20
const maxSeconds = 59
const sentenceEnd = /[.!?。！？]["'”’)]*$/u
const housekeeping =
  /\b(?:like and subscribe|please subscribe|thanks for watching|welcome (?:back )?to (?:the|my) (?:channel|stream)|can you (?:all )?hear me|mic(?:rophone)? check|test(?:ing)? one two|be right back|stream starting soon)\b/i
const setup =
  /^(?:what|why|how|where|when|who|can|could|will|did|does|is it|watch|look|here['’]s|let['’]s (?:see|try|test)|imagine)\b/i
const conflict =
  /\b(?:bug|problem|wrong|broken|fails?|failed|stuck|challenge|mistake|trick|secret|impossible|surprise|unexpected)\b/i
const payoff =
  /\b(?:turns? out|that['’]s (?:how|why|it)|there (?:we|you) go|finally|it works|worked|fixed|solved|success|we did it|made it|saved|lost|won|wow|result|instead|now (?:we|it|you)|look at that|oh no)\b/i
const filler =
  /^(?:uh+|um+|mm+|hmm+|okay|ok|yeah|yes|no|right|so|well|like|alright|actually|basically|just|really|anyway|music|applause|laughter|inaudible)$/i
const tokens = (s: string) =>
  s.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? []

// Rolling captions often repeat the previous line while adding a few words.
function unroll(previous: Cue, next: string) {
  if (previous.text === next) return ''
  const left = previous.text.split(' ').slice(-32)
  const right = next.split(' ')
  for (let n = Math.min(left.length, right.length); n >= 2; n--) {
    if (left.slice(-n).every((w, i) => w === right[i])) return right.slice(n).join(' ')
  }
  return next
}

// Work in cue-time seconds. Keep real boundaries, group word-sized captions
// into phrases, and never stitch stories across a long pause or a sign-off.
function phrases(cues: Cue[]) {
  const ordered = cues
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.start) &&
        Number.isFinite(c.end) &&
        c.start >= 0 &&
        c.end > c.start &&
        typeof c.text === 'string',
    )
    .sort((a, b) => a.start - b.start)
  const result: Cue[] = []
  let previous: Cue | undefined
  for (const { start, end, text } of ordered) {
    const clean = text
      .replace(/\[(?:music|applause|laughter|inaudible|silence)\]|[♪♫]|>>/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!clean) continue
    // Some WebVTT tracks repeat the first row in an adjacent (rather than
    // overlapping) cue. Retain intentional repetitions of a single word.
    const rolling = previous && (start < previous.end || (start - previous.end <= 0.05 && clean.includes(' ')))
    const fresh = previous && rolling ? unroll(previous, clean) : clean
    previous = { start, end, text: clean }
    const last = result.at(-1)
    if (!fresh) {
      if (last) last.end = Math.max(last.end, end)
    } else if (
      last &&
      start - last.end < 0.8 &&
      end - last.start <= 6 &&
      last.text.length < 80 &&
      !sentenceEnd.test(last.text) &&
      !housekeeping.test(last.text) &&
      !housekeeping.test(fresh)
    ) {
      last.text += ' ' + fresh
      last.end = Math.max(last.end, end)
    } else result.push({ start, end, text: fresh })
  }
  return result.map((c) => {
    const words = tokens(c.text)
    return {
      ...c,
      count: words.length,
      useful: words.filter((w) => !filler.test(w)),
      skip: housekeeping.test(c.text),
      question:
        /^[^.!?。！？]*[?？]/u.test(c.text) ||
        /^(?:what if|how (?:can|do)|why (?:do|is)|can (?:we|you|this))\b/i.test(c.text),
      finish: (sentenceEnd.test(c.text) ? 1 : 0) + (payoff.test(c.text) ? 4 : 0) + (/[!！]/u.test(c.text) ? 1 : 0),
    }
  })
}

// The proposed title is always a contiguous quote. Keep decimals intact,
// and avoid ending the hook on half a word or a dangling conjunction.
function opening(text: string) {
  const sentence = text
    .replace(/^(?:(?:uh+|um+|okay|ok|yeah|so|alright|well)[, ]+\s*)+/i, '')
    .split(/(?<=[.!?])\s+|(?<=[。！？])/u, 1)[0]
  if (sentence.length <= 78) return sentence
  const head = sentence.slice(0, 79)
  const cut = Math.max(head.lastIndexOf(' '), head.lastIndexOf('，'))
  if (cut < 1) return [...sentence].slice(0, 45).join('')
  return head
    .slice(0, cut)
    .replace(/\s+(?:the|a|an|in|by|how|on|to|of|and|but|or|for|with|from|that)$/i, '')
    .replace(/[,;:–—-]+$/, '')
}

export function shortsIdeas(cues: Cue[]): Idea[] {
  const lines = phrases(cues)
  const choices: Candidate[] = []
  // One bounded scan per potential opening. Score complete arcs above
  // isolated exclamations. Keep just one proposed ending per opening.
  for (let first = 0; first < lines.length; first++) {
    const a = lines[first]
    if (a.skip || !a.useful.length) continue
    const next = lines[first + 1]
    const continues = !sentenceEnd.test(a.text) && next && !next.skip && a.end - a.start < 10 && next.start - a.end <= 1
    const title = opening(continues ? a.text + ' ' + next.text : a.text)
    const hook = tokens(title).filter((w) => !filler.test(w))
    if (hook.length < 3 || new Set(hook).size < 3) continue
    const startScore =
      (setup.test(title) || /[?？]/u.test(title) ? 4 : 0) +
      (conflict.test(title) ? 2 : 0) +
      (/\d/u.test(title) ? 1 : 0) +
      (first === 0 || sentenceEnd.test(lines[first - 1].text) || a.start - lines[first - 1].end > 1 ? 1 : 0)
    const vocabulary = new Set<string>()
    let best: Candidate | undefined
    let words = 0,
      useful = 0,
      end = a.end,
      silence = 0
    for (let last = first; last < lines.length && last < first + 60; last++) {
      const b = lines[last]
      const gap = Math.max(0, b.start - end)
      end = Math.max(end, b.end)
      const seconds = end - a.start
      if (gap > 4 || b.skip || seconds > maxSeconds) break
      // Don't let a second story's big finish outscore the first one.
      if (last > first && b.question && lines[last - 1].finish >= 4 && sentenceEnd.test(lines[last - 1].text)) break
      silence += gap
      words += b.count
      useful += b.useful.length
      for (const token of b.useful) vocabulary.add(token)
      if (
        seconds < minSeconds ||
        silence > seconds * 0.25 ||
        useful < Math.max(14, seconds * 0.65) ||
        useful < words * 0.55 ||
        vocabulary.size < 12 ||
        vocabulary.size < useful * 0.25
      )
        continue
      // Reactions like "it worked!" are often followed by the actual result.
      // Carry that payoff one phrase further if the thought isn't complete.
      const after = lines[last + 1]
      const boundary = !after || after.skip || after.start - end > 1.5 || (after.question && sentenceEnd.test(b.text))
      const before = lines[last - 1]
      const carry = last > first && before.finish >= 4 && (!sentenceEnd.test(before.text) || before.useful.length < 4)
      const result = Math.max(b.finish, carry ? 4 : 0)
      const finish =
        result +
        (startScore >= 4 && result >= 4 ? 2 : 0) +
        (boundary ? 1.5 : 0) -
        (!boundary && (!sentenceEnd.test(b.text) || b.useful.length < 4) ? 1.5 : 0)
      const score =
        startScore +
        finish +
        Math.min(3, vocabulary.size / 14) -
        Math.abs(35 - seconds) * 0.065 -
        silence * 0.25 -
        (/[?？]$/u.test(b.text) ? 2 : 0)
      if (!best || score > best.score) best = { first, last, end, title, score }
    }
    if (best) choices.push(best)
  }

  choices.sort((a, b) => b.score - a.score)
  const picks: { idea: Idea; terms: Set<string> }[] = []
  // First pass spreads clips over the stream. Relax spacing for shorter
  // sessions, but never reuse time, an opening, or substantially the same speech.
  for (const separation of [90, 0]) {
    for (const { first, last, end, title, score } of choices) {
      if (picks.length >= 6 || (picks.length >= 3 && score < 5)) break
      const start = lines[first].start
      if (
        picks.some(
          ({ idea }) => idea.title === title || (start < idea.end + separation && end > idea.start - separation),
        )
      )
        continue
      const range = lines.slice(first, last + 1)
      const terms = new Set(range.flatMap((line) => line.useful))
      if (
        picks.some((p) => [...terms].filter((t) => p.terms.has(t)).length > 0.65 * Math.min(terms.size, p.terms.size))
      )
        continue
      picks.push({ idea: { start, end, title, text: range.map((line) => line.text).join(' ') }, terms })
    }
  }
  return picks.map((p) => p.idea).sort((a, b) => a.start - b.start)
}
