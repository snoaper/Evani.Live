// The Windows strip embeds this factory with toString(). Keep the matcher
// self-contained and private to the reader. Both renderers count /\S+/ words.
export function createVoiceFollower(script: string, startIndex = 0) {
  const words = script.match(/\S+/gu) ?? []
  let next = Math.max(0, Math.min(words.length, Math.trunc(startIndex) || 0))

  // Match spoken forms without changing the displayed text or its indices.
  const small =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    )
  const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
  function number(n: number): string[] {
    if (n < 20) return [small[n]]
    const base = n < 100 ? 10 : 100
    const head = n < 100 ? [tens[Math.floor(n / 10)]] : [small[Math.floor(n / 100)], 'hundred']
    return n % base ? head.concat(number(n % base)) : head
  }
  function spoken(raw: string) {
    const text = raw
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .replace(/’/gu, "'")
      .replace(/\bwon't\b/g, 'will not')
      .replace(/\bcan'?t\b|\bcannot\b/g, 'can not')
      .replace(/n't\b/g, ' not')
      .replace(/\blet's\b/g, 'let us')
      .replace(/\b(it|that|there|what|here|who|how|he|she|where|when)'s\b/g, '$1 is')
      .replace(/'ll\b/g, ' will')
      .replace(/'ve\b/g, ' have')
      .replace(/'re\b/g, ' are')
      .replace(/'m\b/g, ' am')
      .replace(/'d\b/g, ' would')
      .replace(/'/g, '')
    return (text.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((t) => (/^\d{1,3}$/.test(t) ? number(+t) : [t]))
  }

  const units: { text: string; index: number }[] = []
  for (let i = next; i < words.length; i++) {
    for (const text of spoken(words[i])) units.push({ text, index: i })
  }

  // Follow the expected word immediately. After a detour, confirm a weak
  // word or skipped text with two adjacent words more distinctive than "of the".
  // Look back first so restarting a phrase won't jump to its next occurrence.
  const common =
    /^(?:a|an|the|of|to|on|in|by|and|or|but|for|as|at|it|am|is|are|be|was|were|i|you|we|he|she|they|my|me|your|that|this|so|do|did|can|will|would|have|has|not|let|us)$/
  type Match = { at: number; previous: string }
  function consume(state: Match, raw: string) {
    for (const word of spoken(raw)) {
      const current = units[state.at]
      if (!current) break
      if (current.text === word && (!state.previous || !common.test(word) || state.at + 1 === units.length)) {
        state.at++
        state.previous = ''
        continue
      }
      if (/^(?:u+h+|u+m+|erm+|er+|h+m+)$/.test(word)) continue
      const first = state.previous
      state.previous = word
      if (!first || first === word || (common.test(first) && common.test(word))) continue
      for (let i = Math.max(0, state.at - 10); i + 1 < units.length && i <= state.at + 8; i++) {
        if (units[i].text !== first || units[i + 1].text !== word) continue
        // Expanding a single contraction or price doesn't give two words of evidence.
        if (i >= state.at && units[i].index !== units[i + 1].index) {
          state.at = i + 2
          state.previous = ''
        }
        break
      }
    }
  }

  // Deltas preserve spaces and can split *inside* a word. Commit on a
  // delimiter, but preview a match immediately so a pause doesn't cost a word.
  const committed = { at: 0, previous: '' }
  let tail = ''
  function push(text: string, boundary = false): number {
    if (next === words.length) return next
    if (boundary) {
      consume(committed, tail)
      committed.previous = ''
      tail = ''
    }
    const parts = (tail + text).split(/\s+/u)
    tail = parts.pop()!.slice(0, 256)
    for (const part of parts) if (part) consume(committed, part)
    const preview = { ...committed }
    if (tail) consume(preview, tail)
    if (preview.at) next = Math.max(next, units[preview.at]?.index ?? words.length)
    return next
  }
  return { push }
}
