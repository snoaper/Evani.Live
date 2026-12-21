export interface ThumbnailTarget {
  id: string
  title: string
  kind: 'draft' | 'youtube'
  version: string
  channel?: string
  start: number
}

export interface ThumbnailTools {
  targets: ThumbnailTarget[]
  generate: (title: string) => Promise<string[]>
  apply: (target: ThumbnailTarget, image: string) => Promise<void>
}

type Command =
  | { type: 'make'; show?: number; next: boolean }
  | { type: 'pick'; index: number; publish: boolean }
  | { type: 'cancel' }

const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
function indexOf(word: string) {
  return /^\d+$/.test(word) ? Number(word) - 1 : numbers.indexOf(word)
}

// Accept only an entire, final host utterance in the private planner.
// No transcript fragment, assistant text, title or viewer message can act.
export function thumbnailCommand(text: string): Command | undefined {
  const s = text
    .toLowerCase()
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/[,\s]+/g, ' ')
    .replace(/^(?:hey )?producer /, '')
    .replace(/^please /, '')
    .replace(/ please$/, '')
    .trim()
  if (/^(?:cancel|skip|dismiss)(?: (?:the )?thumbnails?)?$/.test(s)) return { type: 'cancel' }
  const make =
    /^(?:(?:make|generate|create|show|give|get)(?: me)? )?(?:(?:some|three|3|new|a) )*thumbnails?(?: (?:options|ideas))?(?: for (?:my |the )?(?:(next) (?:linked )?(?:show|stream)|(?:show|stream|draft) (?:number )?(\w+)))?$/.exec(
      s
        .replace(/^(?:can you |could you |would you |i want |i need |i'd like |i’d like )/, '')
        .replace(/\?$/, '')
        .replace(/^please | please$/g, '')
        .replace(/^(?:(?:ask|get) )?codex (?:to )?/, ''),
    )
  if (make) {
    const show = make[2] ? indexOf(make[2]) : undefined
    if (show === undefined || (show >= 0 && show <= 9)) return { type: 'make', show, next: !!make[1] }
  }
  const pick =
    /^(?:(publish|use|pick|choose|select|save|go with|i choose|i pick|i like) )?(?:the )?(?:thumbnail |option )?(?:number )?(one|two|three|[123])(?: on youtube| to youtube)?$/.exec(
      s,
    )
  if (pick)
    return {
      type: 'pick',
      index: indexOf(pick[2]),
      publish: pick[1] === 'publish',
    }
}

export function sameThumbnailTarget(a: ThumbnailTarget, b: ThumbnailTarget) {
  return (
    a.kind === b.kind &&
    a.id === b.id &&
    a.version === b.version &&
    a.start === b.start &&
    a.channel === b.channel &&
    a.title === b.title
  )
}
