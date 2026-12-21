import { useEffect, useMemo, useState } from 'react'
import { cleanTags } from '../../../shared/liveShow'
import {
  fromFields,
  hasSubject,
  listingFields,
  listingProblem,
  prepareListing,
  streamBrief,
  tagCost,
  type ListingFields,
  type StreamListing,
} from '../../../shared/liveSeo'
import './autoSeo.css'

export type ListingWriter = (brief: StreamListing, signal: AbortSignal) => Promise<unknown>

// One review owns one listing. Device meters and channel status refresh
// frequently, so only changes to the public brief can start another draft.
export function useListingReview(source: StreamListing, writer?: ListingWriter) {
  const [enabled, setEnabled] = useState(true)
  const [topic, setTopic] = useState('')
  const [revision, retry] = useState(0)
  const [edits, setEdits] = useState<ListingFields | null>(null)
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<{ brief: StreamListing; revision: number; value: unknown }>()
  const { title, description } = source
  const tags = source.tags.join(', ')
  const original = useMemo(() => ({ title, description, tags: cleanTags(tags) }), [title, description, tags])
  const brief = useMemo(() => streamBrief(original, topic), [original, topic])
  const subject = useMemo(() => hasSubject(brief), [brief])
  const match = result?.brief === brief && result.revision === revision
  const pending = !!writer && enabled && subject && !edits && !match && brief.description.length <= 5000
  const suggestion = match ? result.value : undefined
  useEffect(() => {
    if (!pending || !writer) return
    const cancel = new AbortController()
    const timer = window.setTimeout(
      async () => {
        let value: unknown = null
        try {
          value = await writer(brief, cancel.signal)
        } catch {
          // The text formatter works even if the local model isn't ready.
        }
        if (!cancel.signal.aborted) setResult({ brief, revision, value })
      },
      topic ? 500 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      cancel.abort()
    }
  }, [pending, writer, brief, revision, topic])

  const auto = useMemo(() => listingFields(prepareListing(brief, suggestion)), [brief, suggestion])
  const fields = useMemo(() => (enabled ? (edits ?? auto) : listingFields(original)), [enabled, edits, auto, original])
  const problem = useMemo(() => listingProblem(fields), [fields])
  const listing = useMemo(() => fromFields(fields), [fields])
  const needTopic = enabled && !subject && !edits
  const ready = !open && !pending && !needTopic && !!listing
  return {
    enabled,
    setEnabled,
    topic,
    open,
    setOpen,
    pending,
    fields,
    problem,
    listing,
    ready,
    needTopic,
    edited: !!edits,
    localModel: !!suggestion,
    changeTopic(value: string) {
      setTopic(value)
      setEdits(null)
    },
    edit(key: keyof ListingFields, value: string) {
      setEdits({ ...fields, [key]: value })
    },
    refresh() {
      setEdits(null)
      retry((n) => n + 1)
    },
  }
}

export function AutoSeo({
  review: r,
  busy,
  onDetails,
}: {
  review: ReturnType<typeof useListingReview>
  busy?: boolean
  onDetails?: () => void
}) {
  const tags = r.fields.tags
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const message = r.pending
    ? 'Writing…'
    : r.needTopic
      ? 'Add topic'
      : r.problem
        ? 'Check details'
        : r.enabled
          ? r.edited
            ? 'Edited'
            : tags.length + (tags.length === 1 ? ' tag' : ' tags')
          : 'Original'
  return (
    <section className="ev-seo" aria-label="YouTube listing">
      <div className="ev-seo-row">
        <label title="Prepare a title, description and keywords from this stream’s details">
          <input type="checkbox" checked={r.enabled} disabled={busy} onChange={(e) => r.setEnabled(e.target.checked)} />
          Auto SEO
        </label>
        <button
          type="button"
          className="ev-seo-toggle"
          aria-expanded={r.open}
          aria-label={r.open ? 'Close listing editor' : 'Review title, description and tags'}
          disabled={busy}
          onClick={() => r.setOpen(!r.open)}
        >
          <span role="status">{message}</span> <b aria-hidden="true">{r.open ? '−' : '›'}</b>
        </button>
      </div>
      {r.open && (
        <div className="ev-seo-editor">
          {r.enabled && (
            <label>
              Today’s topic
              <input
                autoFocus
                aria-label="Stream topic"
                value={r.topic}
                maxLength={180}
                disabled={busy}
                onChange={(e) => r.changeTopic(e.target.value)}
                placeholder={r.needTopic ? 'What are you streaming?' : 'Use current stream details'}
              />
            </label>
          )}
          <small>
            {!r.enabled
              ? 'Your saved details will be used as written.'
              : r.topic
                ? 'A new topic replaces text and links for this stream only.'
                : 'Edits apply to this broadcast only.'}
          </small>
          <label>
            Title
            <textarea
              aria-label="YouTube title"
              value={r.fields.title}
              rows={2}
              maxLength={100}
              readOnly={!r.enabled}
              disabled={busy}
              onChange={(e) => r.edit('title', e.target.value)}
            />
          </label>
          <label>
            Description
            <textarea
              aria-label="YouTube description"
              value={r.fields.description}
              rows={5}
              readOnly={!r.enabled}
              disabled={busy}
              onChange={(e) => r.edit('description', e.target.value)}
            />
          </label>
          <label>
            Tags <span>{tagCost(tags)}/500</span>
            <textarea
              aria-label="YouTube tags"
              value={r.fields.tags}
              rows={3}
              readOnly={!r.enabled}
              disabled={busy}
              onChange={(e) => r.edit('tags', e.target.value)}
            />
          </label>
          {r.problem && !r.needTopic && <small role="alert">{r.problem}</small>}
          {r.enabled && !r.needTopic && !r.problem && (
            <small>
              {r.edited
                ? 'Your edits take priority.'
                : r.pending
                  ? 'Writing on this Mac. Typing takes over.'
                  : r.localModel
                    ? 'Drafted on this Mac. Check the facts.'
                    : 'Prepared locally from your details.'}
            </small>
          )}
          <div className="ev-seo-actions">
            {r.enabled && (
              <button type="button" disabled={busy || r.pending || r.needTopic} onClick={r.refresh}>
                Regenerate
              </button>
            )}
            <button type="button" className="ev-seo-done" disabled={busy} onClick={() => r.setOpen(false)}>
              Done
            </button>
          </div>
          {onDetails && (
            <button type="button" disabled={busy} onClick={onDetails}>
              Edit saved details &amp; thumbnail
            </button>
          )}
        </div>
      )}
    </section>
  )
}
