import { useEffect, useState, type ReactNode } from 'react'
import { studioHeaders } from './windowId'
import './studioWindow.css'

// Only mount the recorder, device hooks and source watchers in the owner.
// Visibility, focus and moving the existing tab are not ownership changes.
export function StudioWindow({ children }: { children: ReactNode }) {
  const [attempt, retry] = useState(0)
  const [state, set] = useState<'checking' | 'open' | 'busy' | 'offline'>('checking')
  useEffect(() => {
    let active = true
    let pending: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    async function connect() {
      const controller = (pending = new AbortController())
      const timeout = setTimeout(() => controller.abort(), 6500)
      const current = () => active && controller === pending
      try {
        const response = await fetch('/studio/open', {
          method: 'POST',
          headers: studioHeaders,
          signal: controller.signal,
        })
        if (!current()) return
        if (response.status === 423) {
          set('busy')
          return
        }
        if (!response.ok || !response.body) throw Error()
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let greeting = ''
        while (!greeting.includes('\n')) {
          const part = await reader.read()
          if (part.done || !current()) throw Error()
          greeting += part.value
        }
        if (!greeting.startsWith('ready\n')) throw Error()
        clearTimeout(timeout)
        failures = 0
        set('open')
        while (current()) {
          if ((await reader.read()).done) break
        }
      } catch {
        // A brief transport loss should not unmount the active encoder.
      } finally {
        clearTimeout(timeout)
        controller.abort()
      }
      if (!current()) return
      if (++failures >= 4) set((current) => (current === 'open' ? current : 'offline'))
      timer = setTimeout(connect, Math.min(3000, 300 * failures))
    }
    const leave = () => {
      clearTimeout(timer)
      const old = pending
      pending = undefined
      old?.abort()
    }
    const resume = (e: PageTransitionEvent) => {
      if (e.persisted) {
        set('checking')
        void connect()
      }
    }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', resume)
    void connect()
    return () => {
      active = false
      leave()
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', resume)
    }
  }, [attempt])
  if (state === 'open') return children
  return (
    <main className="ev-window">
      <section role="status">
        <strong>Evani Live</strong>
        {state === 'checking' ? (
          <h1>Opening studio…</h1>
        ) : state === 'busy' ? (
          <>
            <h1>The studio is already open</h1>
            <p>Use the original tab to control your picture and sound. You can pop that tab out in Codex.</p>
            <p>To switch to this window, close the other studio when you’re offline, then try again.</p>
            <button
              onClick={() => {
                set('checking')
                retry((n) => n + 1)
              }}
            >
              Try again
            </button>
          </>
        ) : (
          <>
            <h1>Reconnecting to the studio…</h1>
            <p>Keep this tab open while the local connection recovers.</p>
          </>
        )}
      </section>
    </main>
  )
}
