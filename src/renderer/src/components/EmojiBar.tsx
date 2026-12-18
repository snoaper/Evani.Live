import { useMemo } from 'react'
export function EmojiBar({ messages, insert }: { messages: { text: string }[]; insert: (emoji: string) => void }) {
  const emojis = useMemo(() => {
    const all = new Set(['👍', '❤️', '😂', '🔥', '👏', '🎉', '😍', '🙌'])
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const message of messages)
      for (const { segment } of segmenter.segment(message.text)) {
        if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) all.add(segment)
      }
    return [...all]
  }, [messages])
  return (
    <div
      className="ev-emojis"
      aria-label="Emoji from chat"
      title="More emoji · Control + Command + Space on Mac or Windows + ."
    >
      {emojis.map((e) => (
        <button type="button" key={e} onClick={() => insert(e)}>
          {e}
        </button>
      ))}
    </div>
  )
}
