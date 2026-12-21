import { useEffect, useRef } from 'react'
import type { MacScreen } from './macScreens'
import type { Peer } from './link'

export function LinkedScreen({ peer, selected, pick }: { peer: Peer; selected: boolean; pick: () => void }) {
  return (
    <button className="ev-linked" title={'Evani Link · ' + peer.name} aria-pressed={selected} onClick={pick}>
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9 15l6-6m-5 0 3-3a4.25 4.25 0 0 1 6 6l-3 3m-2 0-3 3a4.25 4.25 0 0 1-6-6l3-3" />
      </svg>
      <span>{peer.name}</span>
      <b>Evani Link</b>
    </button>
  )
}

interface Props {
  peers: Peer[]
  status: string
  active: string
  choose: (id: string) => void
  screens: MacScreen[]
  sound: boolean
  includeSound: (yes: boolean) => void
  stop: (id: string) => void
  pending: boolean
  localPicker: () => void
  back: () => void
  live: boolean
}

export function ScreenSources(p: Props) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
    panel.current?.focus({ preventScroll: true })
  }, [])
  return (
    <aside
      className="ev-checkout ev-screen-list"
      ref={panel}
      tabIndex={-1}
      aria-label="Choose a screen"
      onKeyDown={(e) => {
        if (e.key === 'Escape') p.back()
      }}
    >
      <header>
        <h2>Choose a screen</h2>
        <button aria-label="Close screen list" onClick={p.back}>
          ×
        </button>
      </header>
      {p.live && <div role="status">Switching changes the live picture and its desktop sound immediately.</div>}
      <h3>Linked computers</h3>
      {p.peers.map((peer) => (
        <LinkedScreen
          key={peer.id}
          peer={peer}
          selected={p.active === 'link:' + peer.id}
          pick={() => p.choose('link:' + peer.id)}
        />
      ))}
      {!!p.peers.length && (
        <p>Desktop input follows shared PC sound. Mute it in Live independently of the Link viewer.</p>
      )}
      {!p.peers.length && (
        <p role="status">
          {p.status === 'No shared screens'
            ? 'On the other PC, open Evani Link → Screens and share its screen.'
            : p.status === 'Unavailable'
              ? 'Open Evani Link on this computer to find shared screens.'
              : p.status}
        </p>
      )}
      <h3>This Mac</h3>
      {p.screens.map((s) => (
        <div className="ev-mac-choice" key={s.id}>
          <button className="ev-local-source" aria-pressed={p.active === s.id} onClick={() => p.choose(s.id)}>
            {s.name}
          </button>
          <button className="ev-unshare" aria-label={'Stop sharing ' + s.name} onClick={() => p.stop(s.id)}>
            Stop sharing
          </button>
        </div>
      ))}
      <label className="ev-line">
        Include desktop audio
        <input type="checkbox" checked={p.sound} onChange={(e) => p.includeSound(e.currentTarget.checked)} />
      </label>
      {p.sound && <p>Enable Share audio if offered. Sharing system audio may include other apps.</p>}
      <button
        className="ev-local-source"
        disabled={p.pending || !navigator.mediaDevices?.getDisplayMedia}
        onClick={p.localPicker}
      >
        {p.screens.length ? 'Add another Mac screen or window' : 'Choose a Mac screen or window'}
      </button>
      <p>
        {p.screens.length
          ? 'Switch between approved screens here. They stay shared until you stop them or leave this tab.'
          : 'Approve each Mac screen once, then switch here. Linked computers open directly.'}
      </p>
      <button className="ev-record-local" onClick={() => p.choose('sample')}>
        Show test picture
      </button>
    </aside>
  )
}
