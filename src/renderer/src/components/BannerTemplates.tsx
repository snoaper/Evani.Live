import { useEffect, useState } from 'react'
import { bannerName, readTemplates, templateKey, type NamedBanner } from '../../../shared/bannerTemplates'
import './bannerTemplates.css'

type Props<T> = {
  scope: string
  draft: T
  clean: (raw: unknown) => T
  load: (value: T) => void
  disabled?: boolean
  canSave?: boolean
}

export function BannerTemplates<T>(props: Props<T>) {
  return <Library key={props.scope} {...props} />
}

function Library<T>({ scope, draft, clean, load, disabled, canSave = true }: Props<T>) {
  const key = templateKey(scope)
  const [name, setName] = useState('')
  const [ask, setAsk] = useState<'remove' | 'replace'>()
  const [notice, setNotice] = useState('')
  function read() {
    try {
      const raw = localStorage.getItem(key)
      return { raw, items: readTemplates(raw, clean) }
    } catch {
      return undefined
    }
  }
  const [library, setLibrary] = useState(read)
  const items = library?.items ?? []
  const title = bannerName(name)
  const match = items.find((t) => t.name.toLowerCase() === title.toLowerCase())
  useEffect(() => {
    function refresh(e: StorageEvent) {
      if (e.key !== key && e.key !== null) return
      setLibrary(read())
      setAsk(undefined)
      setNotice('Templates changed in another window.')
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [key, clean])

  function changeName(value: string) {
    setName(value)
    setAsk(undefined)
    setNotice('')
  }
  function choose(name: string) {
    changeName(name)
    const template = items.find((t) => t.name === name)
    if (template) load(clean(template.value))
  }

  function save(remove = false) {
    if (disabled || !title || !library || (!remove && !canSave)) return
    if (!match && items.length >= 40) return setNotice('Remove a template to save another.')
    const next: NamedBanner<T>[] = items.filter((t) => t !== match)
    if (!remove) next.unshift({ name: title, value: clean(draft) })
    setAsk(undefined)
    try {
      if (localStorage.getItem(key) !== library.raw) {
        setLibrary(read())
        return setNotice('Templates changed. Check the list and try again.')
      }
      const raw = JSON.stringify(next)
      if (raw.length > 150000) throw Error()
      localStorage.setItem(key, raw)
      setLibrary({ raw, items: next })
      setName(remove ? '' : title)
      setNotice(remove ? 'Template removed.' : 'Template saved on this device.')
    } catch {
      setNotice('Unable to save. Check local storage.')
    }
  }

  return (
    <div className="ev-template-library" role="group" aria-label="Banner templates">
      {!!items.length && (
        <div>
          <select
            aria-label="Load banner template"
            value=""
            disabled={disabled}
            onChange={(e) => choose(e.currentTarget.value)}
          >
            <option value="">Load a template…</option>
            {items.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
          {match && (
            <button type="button" disabled={disabled} onClick={() => setAsk('remove')}>
              Remove
            </button>
          )}
        </div>
      )}
      <div>
        <input
          type="text"
          aria-label="Banner template name"
          maxLength={40}
          placeholder="Template name"
          value={name}
          onChange={(e) => changeName(e.currentTarget.value)}
        />
        <button
          type="button"
          disabled={!title || disabled || !library || !canSave}
          onClick={() => (match ? setAsk('replace') : save())}
        >
          {match ? 'Update' : 'Save template'}
        </button>
      </div>
      {ask && match ? (
        <div role="group" aria-label="Confirm template change">
          <span>
            {ask === 'remove' ? 'Remove' : 'Replace'} “{match.name}”?
          </span>
          <button
            type="button"
            disabled={disabled || (!canSave && ask === 'replace')}
            onClick={() => save(ask === 'remove')}
          >
            Yes
          </button>
          <button type="button" onClick={() => setAsk(undefined)}>
            Cancel
          </button>
        </div>
      ) : (
        (notice || !library) && <span role="status">{notice || 'Saved templates are unavailable on this device.'}</span>
      )}
    </div>
  )
}
