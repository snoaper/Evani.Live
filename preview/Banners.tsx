import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BannerTemplates } from '../src/renderer/src/components/BannerTemplates'
import { cleanBanner, paintBanner, type Banner } from './bannerDraw'
import './banners.css'

function BannerPreview({ draft }: { draft: Banner }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 960, 135)
    ctx.save()
    if (draft.dock === 'bottom') ctx.translate(0, -405)
    paintBanner(ctx, 960, 540, draft)
    ctx.restore()
  }, [draft])
  return <canvas aria-label="Banner preview" width={960} height={135} ref={canvas} />
}

// A fresh output or account starts hidden. Edits and recalled templates are
// private until the host explicitly swaps the snapshot on the program canvas.
export function useBanners(channel: string, onAir: boolean, centerCrop = false) {
  const [draft, setDraft] = useState(() => cleanBanner({ title: channel }))
  const [shown, setShown] = useState<Banner>()
  const [open, setOpen] = useState(false)
  const state = useRef<{ shown?: Banner; crop: boolean }>({ crop: centerCrop })
  const hide = useCallback(() => {
    state.current.shown = undefined
    setShown(undefined)
  }, [])
  useLayoutEffect(() => {
    hide()
    setDraft(cleanBanner({ title: channel }))
    setOpen(false)
  }, [channel, hide])
  useLayoutEffect(() => {
    hide()
  }, [onAir, hide])
  useLayoutEffect(() => {
    state.current.crop = centerCrop
  }, [centerCrop])
  const paint = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const { shown, crop } = state.current
    if (shown) paintBanner(ctx, w, h, shown, crop)
  }, [])

  const clean = useMemo(() => cleanBanner(draft), [draft])
  const unchanged = JSON.stringify(shown) === JSON.stringify(clean)
  function show() {
    if (!clean.title) return
    state.current.shown = clean
    setShown(clean)
  }
  const panel = (
    <section className="ev-banners" aria-label="Banners">
      <div className="ev-banners-head">
        <button type="button" className="ev-banners-open" aria-expanded={open} onClick={() => setOpen(!open)}>
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="M4 2l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Banners
          <span>{shown ? (onAir ? 'On output' : 'In preview') : 'Hidden'}</span>
        </button>
        {shown && (
          <button type="button" onClick={hide}>
            Hide banner
          </button>
        )}
      </div>
      {open && (
        <div className="ev-banners-body">
          <label>
            Headline
            <input
              type="text"
              maxLength={52}
              placeholder="Name or headline"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.currentTarget.value })}
            />
          </label>
          <label>
            Second line
            <input
              type="text"
              maxLength={80}
              placeholder="Optional"
              value={draft.detail}
              onChange={(e) => setDraft({ ...draft, detail: e.currentTarget.value })}
            />
          </label>
          <div className="ev-banners-format">
            <select
              aria-label="Banner style"
              value={draft.style}
              onChange={(e) => setDraft({ ...draft, style: e.currentTarget.value === 'strip' ? 'strip' : 'card' })}
            >
              <option value="card">Lower third</option>
              <option value="strip">Full strip</option>
            </select>
            <select
              aria-label="Banner placement"
              value={draft.dock}
              onChange={(e) => setDraft({ ...draft, dock: e.currentTarget.value === 'top' ? 'top' : 'bottom' })}
            >
              <option value="bottom">Bottom</option>
              <option value="top">Top</option>
            </select>
            <input
              aria-label="Banner accent colour"
              title="Accent colour"
              type="color"
              value={draft.accent}
              onChange={(e) => setDraft({ ...draft, accent: e.currentTarget.value })}
            />
          </div>
          {clean.title && <BannerPreview draft={clean} />}
          <button type="button" className="ev-banners-show" disabled={!clean.title || unchanged} onClick={show}>
            {onAir ? (shown ? 'Update on output' : 'Show on output') : shown ? 'Update preview' : 'Show in preview'}
          </button>
          <span>{onAir ? 'Only Show or Update changes the output.' : 'Preview clears when you stream or record.'}</span>
          <BannerTemplates
            scope={'channel:' + channel}
            draft={clean}
            canSave={!!clean.title}
            clean={cleanBanner}
            load={setDraft}
          />
        </div>
      )}
    </section>
  )
  return { panel, paint, showing: !!shown, hide }
}
