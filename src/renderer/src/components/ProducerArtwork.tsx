import { useEffect, useRef, useState } from 'react'
import {
  sameThumbnailTarget,
  thumbnailCommand,
  type ThumbnailTarget,
  type ThumbnailTools,
} from '../../../shared/producerThumbnails'
import type { PlannerDraft } from '../../../shared/plannerDrafts'

type Target = ThumbnailTarget | { kind: 'new'; title: string }
type Batch = {
  target: Target
  images?: string[]
  chosen?: number
  status: 'making' | 'ready' | 'saving' | 'done' | 'failed'
  message: string
}

function subject(target: Target) {
  if (target.kind === 'new') return 'New draft'
  return (
    (target.kind === 'youtube' ? 'YouTube · ' + target.channel : 'Local draft') +
    ' · ' +
    new Date(target.start).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  )
}

export function useProducerArtwork(
  tools: ThumbnailTools | undefined,
  plans: PlannerDraft[],
  active: boolean,
  attach: (title: string, image: string) => void,
  notify: (state: 'ready' | 'local' | 'done' | 'failed') => void,
) {
  const [batch, render] = useState<Batch>()
  const [list, setList] = useState<Target[]>([])
  const [hint, setHint] = useState('')
  const current = useRef<Batch | undefined>(undefined)
  const candidates = useRef<Target[]>([])
  const selected = useRef(new Map<string, string>())
  const pending = useRef(false)
  const readyAt = useRef(Infinity)
  const section = useRef<HTMLElement>(null)
  const targets: Target[] = [
    ...plans.map((p) => ({ kind: 'new' as const, title: p.title })),
    ...(tools?.targets ?? []).filter((t) => t.start > Date.now()),
  ]
  const exists = (t: Target) =>
    targets.some((x) =>
      x.kind === 'new' || t.kind === 'new' ? x.kind === t.kind && x.title === t.title : sameThumbnailTarget(x, t),
    )
  function update(next?: Batch) {
    current.current = next
    render(next)
    readyAt.current = Infinity
    setHint('')
    setList([])
  }
  function show(items: Target[]) {
    candidates.current = items.slice(0, 10)
    setList(candidates.current)
  }
  function begin() {
    pending.current = false
    selected.current = new Map()
    if (
      current.current?.target.kind === 'new' ||
      (current.current?.status !== 'making' && current.current?.status !== 'ready')
    )
      update()
  }
  function cancel() {
    pending.current = false
    if (current.current?.status !== 'saving') update()
  }
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (batch || list.length) section.current?.scrollIntoView({ block: 'nearest' })
    if (batch?.status !== 'ready') return
    const id = requestAnimationFrame(() => {
      if (current.current === batch) readyAt.current = Date.now()
    })
    return () => cancelAnimationFrame(id)
  }, [batch, list])
  async function make(target: Target) {
    if (!tools || current.current?.status === 'making' || current.current?.status === 'saving') return
    if (!exists(target)) {
      cancel()
      setHint('The stream changed. Ask for thumbnails again.')
      return
    }
    const job: Batch = {
      target,
      status: 'making',
      message: 'Codex is making three options. You can keep talking while you wait.',
    }
    pending.current = false
    update(job)
    try {
      const images = await tools.generate(target.title)
      if (!alive.current || current.current !== job) return
      if (images.length !== 3) throw Error('Codex did not return three images.')
      await Promise.all(
        images.map((src) => {
          const img = new Image()
          img.src = src
          return img.decode()
        }),
      )
      if (!alive.current || current.current !== job) return
      update({ ...job, images, status: 'ready', message: '' })
      notify(target.kind === 'youtube' ? 'ready' : 'local')
    } catch (error) {
      if (!alive.current || current.current !== job) return
      update({
        ...job,
        status: 'failed',
        message: error instanceof Error ? error.message : 'Could not prepare thumbnails.',
      })
      notify('failed')
    }
  }
  useEffect(() => {
    if (pending.current && active && plans.length) {
      pending.current = false
      if (plans.length === 1) void make(targets[0])
      else show(targets)
    }
  }, [plans.length, active])
  async function choose(index: number, publish: boolean, beganAt = Date.now()) {
    const job = current.current
    if (!tools || !job || job.status !== 'ready' || !job.images?.[index] || beganAt < readyAt.current) return
    const { target, images } = job
    if (!exists(target)) {
      update({
        ...job,
        status: 'failed',
        message: 'The show or channel changed. Ask for fresh options.',
      })
      return
    }
    if (target.kind === 'youtube' && !publish) {
      update({ ...job, chosen: index })
      return
    }
    const lock: Batch = {
      ...job,
      status: 'saving',
      chosen: index,
      message: target.kind === 'youtube' ? 'Sending to YouTube…' : 'Attaching to draft…',
    }
    update(lock)
    try {
      if (target.kind === 'new') {
        selected.current.set(target.title, images[index])
        if (!active) attach(target.title, images[index])
      } else await tools.apply(target, images[index])
      if (alive.current && current.current === lock) {
        update({
          ...lock,
          status: 'done',
          message:
            target.kind === 'youtube'
              ? 'Thumbnail ' + (index + 1) + ' published on YouTube.'
              : target.kind === 'draft'
                ? 'Saved on this draft only.'
                : 'Attached to this draft. Review and save after the call.',
        })
        notify('done')
      }
    } catch (e) {
      if (alive.current && current.current === lock) {
        update({
          ...lock,
          status: 'failed',
          message: e instanceof Error ? e.message : 'Check the draft or YouTube before retrying.',
        })
        notify('failed')
      }
    }
  }
  function voice(text: string, beganAt: number) {
    if (!active || !tools) return
    const cmd = thumbnailCommand(text)
    if (!cmd) return
    if (cmd.type === 'cancel') return cancel()
    if (cmd.type === 'pick') {
      if (list.length && !cmd.publish) {
        const target = candidates.current[cmd.index]
        if (target) void make(target)
      } else void choose(cmd.index, cmd.publish, beganAt)
      return
    }
    if (['making', 'saving'].includes(current.current?.status || '')) return
    cancel()
    const target = cmd.next
      ? targets.find((t) => t.kind === 'youtube')
      : cmd.show !== undefined
        ? (list.length ? candidates.current : targets)[cmd.show]
        : plans.length === 1 || targets.length === 1
          ? targets[0]
          : undefined
    if (target) void make(target)
    else if (cmd.next) setHint('No upcoming YouTube stream is linked. Ask for thumbnails for a draft instead.')
    else if (targets.length) show(targets)
    else {
      pending.current = true
      setHint('I’ll ask Codex once Producer reads back a complete show.')
    }
  }
  const youtube = batch?.target.kind === 'youtube'
  const panel = tools && (active || batch) && (
    <section className="vp-art" ref={section} aria-label="Codex thumbnails">
      <h3>
        Thumbnails <span>Codex subscription</span>
      </h3>
      {!batch && !list.length && (
        <p>
          {hint ||
            'Say “Make three thumbnails” for a draft or “Make thumbnails for my next stream” for the next linked YouTube event.'}
        </p>
      )}
      {!!list.length && (
        <>
          <p>Which stream? Say “Make thumbnails for show two” or choose below.</p>
          {list.map((target, i) => (
            <button type="button" className="vp-show" key={i} onClick={() => void make(target)}>
              {i + 1}. {target.title} <small>{subject(target)}</small>
            </button>
          ))}
        </>
      )}
      {batch && (
        <>
          <div>
            <strong>{batch.target.title}</strong>
            <p>{subject(batch.target)}</p>
          </div>
          {batch.images && (
            <div className="vp-images">
              {batch.images.map((image, index) => (
                <button
                  key={index}
                  type="button"
                  aria-label={'Choose thumbnail ' + (index + 1)}
                  aria-pressed={batch.chosen === index}
                  disabled={batch.status !== 'ready'}
                  onClick={() => void choose(index, false)}
                >
                  <img src={image} alt={'Option ' + (index + 1)} />
                  <b>Option {index + 1}</b>
                </button>
              ))}
            </div>
          )}
          <p role="status">
            {batch.message ||
              (youtube
                ? active
                  ? batch.chosen === undefined
                    ? 'Say “Publish” and the number you want to update this YouTube thumbnail.'
                    : 'Say “Publish number ' +
                      ['one', 'two', 'three'][batch.chosen] +
                      '” to update only the thumbnail on YouTube.'
                  : 'Choose an image and publish it to this event.'
                : active
                  ? 'Say the number you want to keep on this draft. Nothing goes to YouTube.'
                  : 'Choose an image for this draft.')}
          </p>
          {batch.status === 'ready' && youtube && batch.chosen !== undefined && (
            <button type="button" className="vp-primary" onClick={() => void choose(batch.chosen!, true)}>
              Publish {batch.chosen + 1} to YouTube
            </button>
          )}
        </>
      )}
    </section>
  )
  return {
    panel,
    voice,
    begin,
    cancel,
    selected,
    wide: !!batch?.images,
    saving: batch?.status === 'saving',
    engaged: !!batch || list.length > 0,
  }
}
