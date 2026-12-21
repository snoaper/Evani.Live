import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PlannedStream } from '../shared/liveShow'
import type { ThumbnailTarget } from '../shared/producerThumbnails'
import { getBroadcast, setThumbnail, type YtClient } from './youtubeLiveCore'
import { thumbnailBytes } from './producerThumbnails'

export type ThumbnailAccount = { id: string; name: string; revision: number }

export function thumbnailTarget(plan: PlannedStream, account: ThumbnailAccount | null): ThumbnailTarget | undefined {
  if (!plan.title.trim()) return
  const { broadcastId, yt } = plan
  if (broadcastId && (!account || !yt || yt.title !== plan.title || yt.at !== plan.at)) return
  const version = createHash('sha256')
    .update(JSON.stringify([plan, broadcastId ? account : null]))
    .digest('hex')
  return {
    id: broadcastId || plan.id,
    title: plan.title,
    start: plan.at,
    version,
    kind: broadcastId ? 'youtube' : 'draft',
    ...(broadcastId && account ? { channel: account.name } : {}),
  }
}

// Never follow a project junction or overwrite the plan's prior image.
export function storeThumbnail(projectPath: string, data: Buffer) {
  let dir = fs.realpathSync.native(projectPath)
  for (const component of ['live', 'thumbnails']) {
    dir = path.join(dir, component)
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Choose a project with a local thumbnails folder.')
  }
  const name = 'producer-' + randomUUID() + '.jpg'
  fs.writeFileSync(path.join(dir, name), data, { mode: 0o600, flag: 'wx' })
  return 'live/thumbnails/' + name
}

// A thumbnail choice never reschedules, publishes a draft, or edits the listing.
export async function publishThumbnail(
  yt: YtClient,
  plan: PlannedStream,
  account: ThumbnailAccount,
  data: Buffer,
  current: () => boolean,
): Promise<void> {
  const changed = 'The plan or channel changed. Review it in Planner before choosing a thumbnail.'
  if (!current() || !plan.broadcastId || !plan.yt || !thumbnailTarget(plan, account)) throw Error(changed)
  const event = await getBroadcast(yt, plan.broadcastId)
  if (
    !event ||
    event.id !== plan.broadcastId ||
    event.channelId !== account.id ||
    !['ready', 'created'].includes(event.life) ||
    event.title !== plan.title ||
    event.privacy !== plan.yt.privacy ||
    !event.scheduledStart ||
    Math.floor(Date.parse(event.scheduledStart) / 1000) !== Math.floor(plan.at / 1000) ||
    !current()
  )
    throw Error(changed)
  // Recheck after token refresh, immediately before sending the reviewed bytes.
  const guarded: YtClient = {
    ...yt,
    fetch: (url, init) => {
      if (!current()) throw Error(changed)
      return (yt.fetch ?? fetch)(url, init)
    },
  }
  try {
    await setThumbnail(guarded, event.id, data)
  } catch {
    throw Error('Could not confirm the thumbnail change. Check YouTube Studio before trying again.')
  }
}

// Keep only the fingerprints of the last rendered options. A late reply,
// modified image or repeat of the same spoken choice must not post twice.
export function createThumbnailPicker(
  available: () => boolean,
  generate: (title: string) => Promise<string[]>,
  apply: (target: ThumbnailTarget, data: Buffer) => Promise<void>,
) {
  let busy = false
  let choices: { title: string; hashes: Set<string> } | undefined
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
  function ready() {
    if (!available()) throw Error('Use Producer off air outside a guest room.')
    if (busy) throw Error('Wait for the current thumbnail request to finish.')
  }
  return {
    async generate(title: string) {
      ready()
      if (typeof title !== 'string' || !title.trim() || title.length > 100) throw Error('Check the stream title.')
      busy = true
      choices = undefined
      try {
        const images = await generate(title)
        if (!available() || images.length !== 3) throw Error('Could not prepare all three thumbnails.')
        const hashes = new Set(images.map((image) => hash(thumbnailBytes(image))))
        if (hashes.size !== 3) throw Error('Codex did not return three distinct thumbnails.')
        choices = { title, hashes }
        return images
      } finally {
        busy = false
      }
    },
    async choose(target: ThumbnailTarget, image: string) {
      ready()
      const data = thumbnailBytes(image)
      if (!choices || choices.title !== target?.title || !choices.hashes.has(hash(data)))
        throw Error('Choose a thumbnail from the latest three options for this stream.')
      choices = undefined
      busy = true
      try {
        await apply(target, data)
      } finally {
        busy = false
      }
    },
  }
}
