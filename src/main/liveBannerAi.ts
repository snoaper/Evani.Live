import { askCodex } from './requests'
// Codex returns the design. The original validator and hidden renderer prepare the preview.
import crypto from 'node:crypto'

import os from 'node:os'

import { bannerJsonSchema } from '../shared/liveBanner'
import { bannerStore, renderBannerPreview } from './liveBanner'
import { createBannerAi, type BannerAi } from './liveBannerAiCore'
import evaniStrip from './live-banner/evani-strip.json?raw'
import launchpadStrip from './live-banner/examples/evani-launchpad-strip.json?raw'
import lowerThird from './live-banner/examples/lower-third-card.json?raw'
import sideColumn from './live-banner/examples/side-stats-column.json?raw'
import chatHangman from './live-banner/examples/chat-hangman.json?raw'
import chatPoll from './live-banner/examples/chat-poll.json?raw'
import chatTrivia from './live-banner/examples/chat-trivia.json?raw'
import { trialBanner } from './liveBannerBrain'



let ai: BannerAi | null = null
let progress: (projectDir: string, step: { attempt: number; of: number; words: string }) => void = () => undefined // set by liveStream.ts
export function onBannerAiStep(fn: typeof progress): void {
  progress = fn
}

// The Evani strip first (the Evani style: wordmark, blue, white pills), then three other shapes.
export const bannerAiExamples = (): unknown[] => [evaniStrip, launchpadStrip, lowerThird, sideColumn].map((t) => JSON.parse(t))
// Banners that play with live chat (each passes its own trial): hangman, a viewer poll, trivia (the smallest last).
export const bannerAiChatExamples = (): unknown[] => [chatHangman, chatPoll, chatTrivia].map((t) => JSON.parse(t))

export function bannerAi(): BannerAi {
  if (ai) return ai
  ai = createBannerAi({
    ask: req => askCodex('banner', req.prompt, req.signal),
    render: async (template, o) => {
      const r = await renderBannerPreview({ template, dir: o.dir, width: o.width, height: o.height, sample: true, ...(o.options ? { options: o.options } : {}) })
      return { ok: r.ok, png: r.png, errors: r.errors, warnings: r.warnings, overflows: r.overflows }
    },
    // an interactive banner's code, tried with stand-in chat in a hidden brain window (it never posts)
    trial: async (template) => {
      const r = await trialBanner(template)
      return { ok: r.ok, problems: r.problems, drives: r.drives }
    },
    store: bannerStore(),
    examples: bannerAiExamples(),
    chatExamples: bannerAiChatExamples(),
    schemaText: JSON.stringify(bannerJsonSchema()),
    tmpdir: () => os.tmpdir(),
    newId: () => crypto.randomBytes(8).toString('hex'),
    now: () => Date.now(),
    onStep: (s) => progress(s.projectDir, s)
  })
  return ai
}
