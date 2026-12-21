import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { agendaHtml, agendaPoster, producerStyle } from '../src/shared/agendaHtml'
import type { AgendaBrand, AgendaBrief, AgendaPage, AgendaStyle } from '../src/shared/agendaPage'
import { agendaLabel as label, type ProducerAgenda } from '../src/shared/liveProducer'
import { request } from './channel'
import { studioHeaders } from './windowId'
import './agendaPage.css'

type Inputs = {
  agenda: ProducerAgenda
  links: string[]
  title: string
  accountRevision?: string
  safe: boolean
  identity: string
  live: boolean
}
type Designer = 'Producer' | 'Codex'
type Design = { brand: AgendaBrand; style: AgendaStyle; by: Designer }
type Posters = { wide: HTMLCanvasElement; vertical: HTMLCanvasElement }

async function codexStyle(brief: AgendaBrief, signal: AbortSignal): Promise<AgendaStyle> {
  const response = await fetch('/producer/agenda-style', {
    method: 'POST',
    headers: studioHeaders,
    body: JSON.stringify(brief),
    signal: AbortSignal.any([signal, AbortSignal.timeout(440000)]),
  })
  if (!response.ok) throw Error('Could not reach Codex. Try Producer for a local design.')
  const { style, error } = await response.json()
  if (error || !style) throw Error(error || 'No design returned. Try again.')
  return style
}

function download(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.download = 'Evani-agenda.html'
  anchor.href = url
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function Preview({ html, onAir, hide }: { html: string; onAir: boolean; hide: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog className="ev-agenda-preview" ref={ref} aria-label="Agenda page" onCancel={hide}>
      <header>
        <strong role="status" data-air={onAir}>
          {onAir ? 'Agenda on air' : 'Private preview'}
        </strong>
        <span>{onAir ? 'Links stay private' : 'Only you can see this page'}</span>
        <button type="button" onClick={() => download(html)}>
          Download HTML
        </button>
        <button type="button" className="eap-close" onClick={hide}>
          {onAir ? 'Take off air' : 'Close'}
        </button>
      </header>
      <iframe
        title="Agenda"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={html}
      />
    </dialog>,
    document.body,
  )
}

export function useAgendaPage({ agenda, links, title, accountRevision, safe, identity, live }: Inputs) {
  const key = JSON.stringify([identity, accountRevision, title, agenda.topics])
  const [designs, setDesigns] = useState(new Map<string, Design>())
  const design = designs.get(key)
  const [by, setBy] = useState<Designer>('Producer')
  const [message, setMessage] = useState('')
  const [building, setBuilding] = useState(false)
  const [consent, setConsent] = useState<Design>()
  const [show, setShow] = useState<{ design: Design; air: boolean }>()
  const [rendered, setRendered] = useState<{ page: AgendaPage; canvases?: Posters }>()
  const job = useRef<AbortController>(undefined)
  const previewWhenReady = useRef(false)
  const hide = useCallback(() => {
    previewWhenReady.current = false
    setShow(undefined)
  }, [])
  const armed = !!design && consent === design && safe
  const opened = !!design && show?.design === design && safe
  const progress = JSON.stringify([agenda.current, agenda.done])
  const page = useMemo<AgendaPage | undefined>(() => {
    if (!design || !safe) return
    const { brand, style } = design
    return {
      brand,
      style,
      topics: agenda.topics.map((topic, i) => label(topic, 'Topic ' + (i + 1))),
      links: [],
      current: agenda.current,
      done: agenda.done,
    }
  }, [design, safe, progress])
  const html = useMemo(
    () => (page && opened ? agendaHtml({ ...page, links }) : ''),
    [page, opened, JSON.stringify(links)],
  )
  // Keep the last frame during progress updates only. Never flash the
  // camera between topics or reuse frames from a different show.
  const ready = design && safe && rendered?.page.style === design.style ? rendered.canvases : undefined
  const poster = opened && show.air && armed && live ? ready : undefined

  // A new show, edited topics or a display privacy change invalidates both
  // the consent and any unfinished design. Progress alone keeps the design.
  useEffect(() => {
    setConsent(undefined)
    hide()
    setMessage('')
    setBuilding(false)
    setBy(designs.get(key)?.by ?? 'Producer')
    return () => {
      job.current?.abort()
      job.current = undefined
    }
  }, [key, safe])
  const wasLive = useRef(live)
  useEffect(() => {
    if (wasLive.current && !live) {
      hide()
      setConsent(undefined)
    }
    wasLive.current = live
  }, [live])

  // Prepare both cuts before accepting the on-air command. No iframe or link
  // is ever captured and late renders cannot revive a hidden agenda.
  useEffect(() => {
    if (!page) {
      setRendered(undefined)
      return
    }
    let current = true
    void Promise.all([agendaPoster(page, 1920, 1080), agendaPoster(page, 1080, 1920)])
      .then(([wide, vertical]) => {
        if (current) setRendered({ page, canvases: { wide, vertical } })
      })
      .catch(() => {
        if (!current) return
        setRendered({ page })
        setConsent(undefined)
        setMessage('Private preview only. Rebuild to try the on-air page again.')
      })
    return () => {
      current = false
    }
  }, [page])

  async function build() {
    if (!safe || job.current || !agenda.topics.length) return
    const controller = new AbortController()
    job.current = controller
    setMessage('')
    setBuilding(true)
    setConsent(undefined)
    hide()
    previewWhenReady.current = true
    try {
      const account: AgendaBrand = accountRevision
        ? await request('agendaBrand', { accountRevision }, controller.signal)
        : { channel: '' }
      if (controller.signal.aborted) return
      const brand: AgendaBrand = {
        channel: label(account.channel, '').slice(0, 100),
        banner: account.banner,
        logo: account.logo,
      }
      const brief: AgendaBrief = {
        ...brand,
        title: label(title, 'Today’s show').slice(0, 100),
        topics: agenda.topics.map((topic, i) => label(topic, 'Topic ' + (i + 1))),
      }
      const style = by === 'Codex' ? await codexStyle(brief, controller.signal) : await producerStyle(brief)
      if (controller.signal.aborted) return
      const built = { brand, style, by }
      setDesigns((prior) => {
        const cache = new Map(prior)
        cache.delete(key)
        cache.set(key, built)
        if (cache.size > 4) cache.delete(cache.keys().next().value!)
        return cache
      })
      if (previewWhenReady.current) setShow({ design: built, air: false })
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : 'Could not build this page.')
    } finally {
      if (job.current === controller) {
        job.current = undefined
        setBuilding(false)
      }
    }
  }

  const command = useRef<(visible: boolean) => void>(() => {})
  command.current = (visible) => {
    if (!visible) return hide()
    if (!design || !safe || building) return
    setShow({ design, air: !!(live && armed && ready) })
  }
  const voice = useCallback((visible: boolean) => command.current(visible), [])

  const panel = safe && !!agenda.topics.length && (
    <section className="ep-setup eap-panel" aria-label="Agenda page">
      <header>
        <b>Agenda page</b>
        <span className="ep-muted">{armed ? 'Voice ready' : 'Private'}</span>
      </header>
      <div className="ep-actions">
        <div role="group" aria-label="Page designer">
          {(['Producer', 'Codex'] as const).map((option) => (
            <button
              type="button"
              key={option}
              disabled={building}
              aria-pressed={by === option}
              onClick={() => setBy(option)}
            >
              {option}
            </button>
          ))}
        </div>
        <button type="button" className="ep-primary" disabled={building} onClick={build}>
          {building ? 'Building…' : design ? 'Rebuild page' : 'Build page'}
        </button>
      </div>
      <p>
        {by === 'Producer'
          ? 'Match your channel colours locally.'
          : 'Codex uses your subscription and receives the channel artwork, name, title and topics. Links stay private.'}
      </p>
      {design && (
        <>
          <div className="ep-actions">
            <button type="button" disabled={building} onClick={() => setShow({ design, air: false })}>
              Preview
            </button>
            <button type="button" disabled={building} onClick={() => page && download(agendaHtml({ ...page, links }))}>
              Download HTML
            </button>
          </div>
          <label>
            <input
              type="checkbox"
              checked={armed}
              disabled={!ready || building}
              onChange={(e) => setConsent(e.currentTarget.checked ? design : undefined)}
            />
            On air with voice
          </label>
          <p>
            Say “Okay, agenda today” while Producer listens.{' '}
            {armed ? 'Viewers will see the topics on both feeds. Links stay private.' : 'Only you will see the page.'}
          </p>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
  const overlay = opened && <Preview html={html} onAir={!!poster} hide={hide} />
  // Loading even an identical template starts a private agenda. A matching
  // cached layout can be reused, but the prior broadcast permission cannot.
  function resetVoice() {
    hide()
    setConsent(undefined)
    job.current?.abort()
    job.current = undefined
    setBuilding(false)
  }
  return { panel, overlay, voice, hide, resetVoice, poster }
}
