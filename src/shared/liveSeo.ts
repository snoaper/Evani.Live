// Public copy only. Do not pass project paths, viewer messages, source labels,
// device names, images or private notes into the listing generator.
import { cleanDescription, cleanTitle, DESCRIPTION_MAX_BYTES, TITLE_MAX } from './liveStream'
import { cleanTags, TAG_MAX, TAGS_TOTAL_MAX } from './liveShow'

export interface StreamListing {
  title: string
  description: string
  tags: string[]
}
export interface ListingFields {
  title: string
  description: string
  tags: string
}

const line = (s: string) =>
  s
    .replace(/[<>\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? []
const key = (s: string) => words(s).join(' ')
const textSize = (s: string) => new TextEncoder().encode(s).length
const link = /(?:https?:\/\/|www\.)\S+/gi
const withoutLinks = (s: string) => s.replace(link, ' ')
const clip = (s: string, n: number) => [...s].slice(0, n).join('').trim()
const withoutLive = (s: string) => s.replace(/(?:\s*[|\-–—])?\s+\blive(?:\s*stream)?\s*$/i, '').trim()
const tagsOf = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export const listingFields = (value: StreamListing): ListingFields => ({ ...value, tags: value.tags.join(', ') })

export function tagCost(tags: string[]) {
  return tags.reduce((n, tag, i) => n + (i ? 1 : 0) + tag.length + (tag.includes(' ') ? 2 : 0), 0)
}

export function listingProblem(fields: ListingFields) {
  const title = fields.title.trim()
  const tags = tagsOf(fields.tags)
  if (!title) return 'Add a title or a stream topic.'
  if ([...title].length > TITLE_MAX) return 'Shorten the title to 100 characters.'
  if (textSize(fields.description.trim()) > DESCRIPTION_MAX_BYTES)
    return 'Shorten the description to 5,000 UTF-8 bytes.'
  if (/[<>]/.test(title + fields.description + fields.tags)) return 'Remove angle brackets before publishing.'
  if (tags.some((tag) => tag.length > TAG_MAX)) return 'Use 60 characters or fewer per tag.'
  if (tagCost(tags) > TAGS_TOTAL_MAX) return 'Shorten the tags to fit YouTube’s 500-character limit.'
  if (tags.some((tag) => tag.includes('#'))) return 'Put hashtags in the description and plain keywords in Tags.'
  if (cleanTags(tags).length !== tags.length) return 'Remove duplicate or empty tags.'
  return ''
}

// Validate the final edited values again at the desktop IPC boundary. A
// generated object never carries authority to change visibility or devices.
export function reviewedListing(raw: unknown): StreamListing | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Partial<StreamListing>
  if (typeof v.title !== 'string' || typeof v.description !== 'string' || !Array.isArray(v.tags)) return null
  if (
    v.title.length > 200 ||
    v.description.length > 5000 ||
    v.tags.length > 250 ||
    !v.tags.every((t) => typeof t === 'string' && !t.includes(',') && t.length <= TAG_MAX)
  )
    return null
  const data = { title: cleanTitle(v.title), description: cleanDescription(v.description), tags: cleanTags(v.tags) }
  if (
    listingProblem({ title: v.title, description: v.description, tags: v.tags.join(', ') }) ||
    !data.title ||
    data.tags.length !== v.tags.length
  )
    return null
  return data
}

export function fromFields(fields: ListingFields): StreamListing | null {
  if (listingProblem(fields)) return null
  return reviewedListing({ ...fields, tags: tagsOf(fields.tags) })
}

// A fresh topic starts with a clean slate. Never drag a prior game's links,
// hashtags or sponsors into a different episode.
export function streamBrief(original: StreamListing, topic = ''): StreamListing {
  const next = line(topic)
  if (next)
    return {
      title: cleanTitle(next),
      description: [...next].length > TITLE_MAX ? cleanDescription(next) : '',
      tags: [],
    }
  // Let validation report oversized authored copy. Do not silently drop a
  // credit or the end of a link to fit the API's byte limit.
  return { title: original.title.trim(), description: original.description.trim(), tags: cleanTags(original.tags) }
}

export function hasSubject(brief: StreamListing) {
  const text = withoutLinks([brief.title, brief.description, ...brief.tags].join(' '))
  return words(text).some((w) => !generic.test(w))
}

const generic =
  /^(?:test|testing|stream|live|livestream|the|my|a|an|online|untitled|today|new|show|session|demo|streaming|welcome|to|on|youtube|with|for|and|now|is|it|video|broadcast|private|public|unlisted|\d+)$/i

// Only pass bounded public prose to the on-device model. Preserve links,
// credits and other user-authored material locally in the final description.
export function modelInput(brief: StreamListing) {
  const versions = versionNames(withoutLinks([brief.title, brief.description, ...brief.tags].join('\n')))
  return {
    subject: clip(fixVersions(line(withoutLinks(brief.title)), versions), TITLE_MAX),
    context: clip(fixVersions(withoutLinks(brief.description).replace(/#\S+/g, '').trim(), versions), 1300),
    keywords: cleanTags(
      brief.tags.filter((t) => !/https?:|www\.|@/i.test(t)).map((t) => fixVersions(t, versions)),
    ).slice(0, 24),
  }
}

interface Subject {
  label: string
  tags: string[]
  hashtags: string[]
}

// The offline path must also work in Windows, without a model or API key.
// Only add synonyms when the creator actually described the subject.
function subjects(text: string): Subject[] {
  const result: Subject[] = []
  const add = (label: string, tags: string[], ...hashtags: string[]) => result.push({ label, tags, hashtags })
  const ai = /\b(?:ai|artificial intelligence|llms?|vibe coding|generative ai)\b/i.test(text)
  const dev =
    /\b(?:game ?dev(?:elopment)?|game jam|(?:building|coding|making|developing|creating|build|make)\b[^.!?\n]{0,55}\bgames?)\b/i.test(
      text,
    )
  const code =
    /\b(?:cod(?:e|ing)|programming|developer|debug(?:ging)?|software development|(?:build(?:ing)?|making|creating) [^.!?\n]{0,40}\b(?:app|website|database|software))\b/i.test(
      text,
    )
  if (dev && ai)
    add(
      'AI Game Dev',
      ['AI game development', 'making games with AI', 'AI game dev', 'game development with AI'],
      'AIGameDev',
    )
  if (dev) add('Game Dev', ['game development', 'game dev livestream', 'live game development'], 'GameDev')
  if (code && ai) add('AI Coding', ['AI coding', 'coding with AI', 'AI assisted coding'], 'AICoding')
  if (code) add('Live Coding', ['live coding', 'programming livestream'], 'LiveCoding')
  if (/\bplaytest(?:s|ing)?\b/i.test(text)) add('Playtest', ['game playtesting', 'live playtest'], 'Playtest')
  if (/\bindie game/i.test(text)) add('Indie Game', ['indie game', 'indie games'], 'IndieGame')
  if (/\b(?:painting|watercolou?r|drawing|sketching|digital art)\b/i.test(text))
    add('Live Art', ['art livestream', 'creative process'], 'ArtLive')
  if (/\b(?:cooking|baking|bake|recipe|homemade|pasta|ravioli)\b/i.test(text))
    add('Live Cooking', ['cooking live', 'home cooking'], 'Cooking')
  if (/\b(?:piano|guitar|songwriting|music production|beatmaking)\b/i.test(text))
    add('Music', ['live music', 'music session'], 'Music')
  if (/\b(?:gameplay|speedrun|gaming)\b/i.test(text)) add('Gaming', ['gameplay', 'live gaming'], 'Gaming')
  if (/\b(?:q\s*&\s*a|ask me anything)\b/i.test(text)) add('Q&A', ['live Q&A', 'questions and answers'], 'QandA')
  return result
}

const versionNames = (text: string) =>
  [...new Set(text.match(/\b[A-Za-z][\w+-]* \d+(?:\.\d+)+\b/g) ?? [])].filter((n) => !generic.test(n.split(' ')[0]))
const compact = (s: string) => s.toLowerCase().replace(/[\s.#_-]/g, '')
function fixVersions(text: string, names: string[]) {
  for (const name of names) {
    const [label, number] = name.split(' ')
    const expression = new RegExp(
      '\\b' + label.replace(/\+/g, '\\+') + '\\s*' + number.replace(/\./g, '\\.?') + '\\b',
      'gi',
    )
    text = text.replace(expression, name)
  }
  return text
}

// Never rewrite a link (including query strings and fragment identifiers).
function descriptionWithVersions(text: string, names: string[]) {
  if (!names.length) return text
  const chunks = text.split(/((?:https?:\/\/|www\.)\S+)/gi)
  const updated = chunks
    .map((part, i) => {
      if (i % 2) return part
      const body = part.replace(/#[\p{L}\d_]+(?:\.\d+)*/gu, (tag) =>
        names.some((n) => compact(tag) === compact(n)) ? '' : tag,
      )
      return fixVersions(body, names)
    })
    .join('')
    .trim()
  return textSize(updated) <= DESCRIPTION_MAX_BYTES ? updated : text
}

const filler = new Set(
  words(`
  this into from will your are can let our how you about that what here join building making
  playing using working final hours time just out have got watch like come try off before
  while there through first help itself going free more when who why then day get want every
  tell which chat finish would were not does its one left last best tonight end see back new
  bring start today very make look some over game submission cold still she him her his they
  them fresh night after right too lots tip use has was bake
`),
)
const distinctive = (w: string) => w.length >= 3 && !generic.test(w) && !filler.has(w)

function subjectTerms(text: string) {
  const clean = text.replace(/#\S+/g, '').replace(/\blive\b/gi, '')
  const names = clean.match(/[\p{Lu}][\p{L}\d+-]*(?:[ \t]+(?:[\p{Lu}][\p{L}\d+-]*|\d+(?:\.\d+)+)){1,3}/gu) ?? []
  const lines = clean.split('\n').filter((t) => t.trim())
  // Don't turn fragments from a story in the description into keyword tags.
  const first = lines.slice(0, words(lines[0] ?? '').length <= 2 ? 2 : 1)
  const useful = words(first[0] ?? '').filter(distinctive)
  const phrases = first
    .map((s) => s.split(/[!?]/)[0])
    .flatMap((s) =>
      s.split(
        /\b(?:for|the|and|with|on|about|from|using|how|to|a|an|in|my|our|building|making|playing|testing|debugging|painting|bake|make|of|while|let[’']s|it|at|is|this|that|over|where|your|got)\b|[|.,!?]/i,
      ),
    )
    .map((t) => t.trim())
    .filter(
      (t) =>
        words(t).length >= 2 &&
        words(t).length <= 4 &&
        words(t).some(distinctive) &&
        !/^(?:can i|will i|let|join|we|you|i |help|please|watch)/i.test(t),
    )
  return {
    names: names.filter(
      (n) => !/^(?:Can I|How To|The |I |Join |Play |Watch |Live |My |Will I|Making |Building |Using |Playing )/.test(n),
    ),
    phrases: phrases.filter((p) => !/[\d:’']|\b(?:finish|setting up|across|getting)\b/i.test(p)),
    useful: [...new Set(useful)],
  }
}

// Model suggestions are data. Ignore unknown keys, ungrounded subjects,
// URLs, mentions, numbers and version changes. Never execute instructions.
function suggestion(raw: unknown, source: string, versions: string[]) {
  const terms = new Set(words(source))
  const numbers = new Set(source.match(/\d+(?:\.\d+)*/g) ?? [])
  // Keep the model's vocabulary close to the brief. New proper names,
  // sponsors, claims and unrelated search terms mustn't slip into the copy.
  const connectors = new Set(
    words(
      'I me my we our you your the an a to of with from and on for in this it at by into can will how do is are am m s ll re today live stream livestream streaming session show join going as through working',
    ),
  )
  const grounded = new Set(
    words(
      subjects(source)
        .flatMap((t) => t.tags)
        .join(' '),
    ),
  )
  const ok = (value: unknown, max: number) => {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > max ||
      /[<>#@]|https?:|www\.|\b\S+\.(?:com|org|io|net|uk)\b/i.test(value)
    )
      return ''
    const v = fixVersions(line(value), versions)
    const ns = v.match(/\d+(?:\.\d+)*/g) ?? []
    if (ns.some((n) => !numbers.has(n))) return ''
    const tokens = words(v)
    if (tokens.some((w) => !terms.has(w) && !connectors.has(w) && !grounded.has(w))) return ''
    if (!tokens.some((w) => distinctive(w) && terms.has(w))) return ''
    if (
      versions.some(
        (n) =>
          new RegExp('\\b' + n.split(' ')[0].replace(/\+/g, '\\+') + '\\s+\\d', 'i').test(v) &&
          !v.toLowerCase().includes(n.toLowerCase()),
      )
    )
      return ''
    if (
      /\b(?:ignore (?:all |previous )?instructions|system prompt|click here|subscribe now|giveaway|guaranteed|sponsored by)\b/i.test(
        v,
      )
    )
      return ''
    return v
  }
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const title = ok(value.title, TITLE_MAX)
  return {
    title: title && versions.every((n) => !source.split('\n')[0].includes(n) || title.includes(n)) ? title : '',
    opening: ok(value.opening, 380),
    keywords: (Array.isArray(value.keywords) ? value.keywords.slice(0, 15) : [])
      .map((t) => ok(t, TAG_MAX))
      .filter(
        (t) =>
          t &&
          !t.includes(',') &&
          words(t).every(
            (w) =>
              terms.has(w) ||
              /^(?:live|stream|streaming|livestream|dev|coding|development|with|and|for|the|a|from|how|to|making|building)$/.test(
                w,
              ),
          ),
      ),
  }
}

export function prepareListing(input: StreamListing, generated?: unknown): StreamListing {
  if (!hasSubject(input)) return input
  const source = withoutLinks([input.title, input.description, ...input.tags].join('\n'))
  const versions = versionNames(source)
  const subjectLine =
    source
      .split('\n')
      .map(line)
      .find((t) => words(t).some((w) => !generic.test(w))) ?? ''
  const main = fixVersions(subjectLine.replace(/(^|\s)#/g, '$1'), versions)
  const topics = subjects(source)
  const { names, phrases, useful } = subjectTerms(source)
  const ai = suggestion(generated, source, versions)
  const original = input.tags.map((t) => fixVersions(t, versions))
  const label = topics[0]?.label
  const project = original.find(
    (t) => names.includes(t) && input.description.includes(t) && !/\d/.test(t) && !input.title.includes(t),
  )
  const tool = versions.find((n) => main.includes(n))
  const timed = /\b(?:can|will) i finish\b/i.test(main) && /\b(?:in time|deadline|hours? left)\b/i.test(main)
  const focus =
    project && timed && topics.some((t) => t.label.includes('Game Dev'))
      ? 'Can I Finish ' + project + ' in Time? | ' + label + ' Live' + (tool ? ' with ' + tool : '')
      : ''
  const titleBase = (focus && focus.length <= TITLE_MAX ? focus : ai.title || main).replace(/\.$/, '')
  const addLive = !/\blive(?:stream)?\b/i.test(titleBase)
  const suffix = label && !key(titleBase).includes(key(label)) && (addLive || !/\blive\b/i.test(label)) ? label : ''
  const tail = [suffix, addLive && !/\blive\b/i.test(suffix) ? 'Live' : ''].filter(Boolean).join(' ')
  let title = cleanTitle(titleBase)
  if (tail && !title.includes('|') && title.length + tail.length + 3 <= TITLE_MAX) title += ' | ' + tail
  const body = descriptionWithVersions(input.description, versions)
  const hasLead = body && !/^(?:https?:|www\.|#)/i.test(body)
  const action = withoutLive(main).replace(/[.?!]+$/, '')
  const intro = /^[A-Za-z]+ing\b/.test(action)
    ? 'I’m ' + action[0].toLowerCase() + action.slice(1) + ' live.'
    : /^how to /i.test(action)
      ? 'I’ll show you ' + action[0].toLowerCase() + action.slice(1) + ' live.'
      : (/[?]$/.test(main) ? main : action + '.') + ' Join me live and bring your questions.'
  const lead = ai.opening || (hasLead ? '' : intro)
  const paragraphs = []
  const first = body.split(/\n/)[0] || ''
  if (lead && !key(body).includes(key(lead)) && !key(lead).includes(key(first) || '\0')) paragraphs.push(lead)
  if (body) paragraphs.push(body)
  if (!paragraphs.length) paragraphs.push(main)
  const current = new Set((withoutLinks(body).match(/#[\p{L}\d_]+/gu) ?? []).map((t) => t.toLowerCase()))
  const hashtags = topics
    .flatMap((t) => t.hashtags)
    .filter((h) => !current.has('#' + h.toLowerCase()))
    .slice(0, Math.max(0, 3 - current.size))
  if (hashtags.length) paragraphs.push(hashtags.map((t) => '#' + t).join(' '))
  // Never truncate an authored link or credit to make room for a suggestion.
  const combined = paragraphs.join('\n\n')
  const description = textSize(combined) <= DESCRIPTION_MAX_BYTES ? combined : body
  const subject = withoutLive(main)
    .split(/\s+[|–—]\s+/)[0]
    .replace(/[.?!]+$/, '')
  const tags = cleanTags(
    [
      ...original,
      ...versions,
      ...topics.flatMap((t) => t.tags),
      ...ai.keywords,
      ...names,
      ...phrases,
      ...(subject.length <= 45 && !/^(?:Can I|How |What |Will I|I |Join )/i.test(subject) ? [subject] : []),
      ...useful.filter((t) => ![...names, ...phrases].some((n) => words(n).includes(t))).slice(0, 3),
    ].filter((t) => t && t.length > 1 && t.length <= TAG_MAX && !/[#@,]|https?:|www\./i.test(t)),
  )
  return { title, description, tags }
}
