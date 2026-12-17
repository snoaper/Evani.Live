import { useEffect, useRef, useState, type DragEvent } from 'react'
import {
  ROOM_PERMISSIONS,
  ROOM_SIZE,
  type RoomCommand,
  type RoomMember,
  type RoomPermission,
  type RoomState,
} from '../../../shared/liveRoom'
import { api, errorText } from '../util'
import { createRoomPeers, roomTrackAllowed, type RoomMediaSlot, type RoomTracks } from '../liveRoomPeers'
import { createRoomTransfers } from '../liveRoomTransfers'
import { createRoomProgram } from '../liveRoomProgram'
import type { Act } from './LiveStudio'
import '../liveGroup.css'

const permissionName: Record<RoomPermission, string> = {
  camera: 'Camera',
  microphone: 'Mic',
  screen: 'Screen',
  files: 'Files',
}

export default function LiveGroup({ visible, onAir, act }: { visible: boolean; onAir: boolean; act: Act }) {
  const [state, setState] = useState<RoomState | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [hostingHere, setHostingHere] = useState(false)
  const [url, setUrl] = useState('ws://127.0.0.1:7926')
  const [name, setName] = useState('')
  const [friendCode, setFriendCode] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [monitor, setMonitor] = useState(false)
  const [screens, setScreens] = useState<{ id: string; name: string }[]>([])
  const [selectedScreen, setSelectedScreen] = useState('')
  const [mediaBusy, setMediaBusy] = useState(false)
  const [program, setProgram] = useState<{ on: boolean; fps?: number; height?: number }>({ on: false })
  const [, redraw] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const actual = useRef<RoomState | null>(null)
  const local = useRef<RoomTracks>({})
  const refs = useRef<ReturnType<typeof makeControllers> | null>(null)
  const active = state?.room
  const self = active?.members.find((member) => member.id === state?.profile.id)
  const owner = !!self && active?.owner === self.id
  const filesEnabled = !!self?.permissions.files

  function makeControllers() {
    const changed = () => redraw((count) => count + 1)
    const peers = createRoomPeers({
      signal: (room, peer, signal) => api.roomCommand({ type: 'signal', room, peer, signal }),
      changed: () => {
        picture.refresh()
        changed()
      },
      file: (peer, data) => transfers.receive(peer, data),
      lost: (peer) => transfers.lost(peer),
      status: setError,
    })
    const picture = createRoomProgram((id, kind) =>
      actual.current?.profile.id === id ? local.current[kind] : peers.tracks(id)[kind],
    )
    const transfers = createRoomTransfers(
      peers.channel,
      (peer) => {
        const s = actual.current
        return (
          s?.room?.members.some((m) => m.id === s.profile.id && m.permissions.files) === true &&
          s.room.members.some((m) => m.id === peer && m.permissions.files)
        )
      },
      changed,
      setNote,
    )
    return { peers, picture, transfers }
  }

  if (!refs.current) refs.current = makeControllers()
  const { peers, picture, transfers } = refs.current

  function stopLocal(kind: RoomMediaSlot) {
    const old = local.current[kind]
    if (old) {
      old.onended = null
      old.stop()
      delete local.current[kind]
    }
  }

  function update(next: RoomState | null) {
    const before = actual.current?.room
    const signedIn = next?.profile.id
    actual.current = next
    const me = next?.room?.members.find((m) => m.id === signedIn)
    for (const slot of ['screen', 'camera', 'microphone'] as const) {
      if (!me?.permissions[slot] || next?.room?.id !== before?.id) stopLocal(slot)
    }
    if (!me || (before && next?.room?.id !== before.id)) {
      picture.closeAudio()
      setMonitor(false)
      setProgram({ on: false })
      setScreens([])
    }
    peers.sync(next)
    picture.sync(next)
    void peers.setTracks(local.current).catch(() => undefined)
    transfers.prune()
    setState(next)
  }

  useEffect(() => {
    void api
      .roomSettings()
      .then(({ url, name, hostingHere }) => {
        setUrl(url)
        setName(name)
        setHostingHere(hostingHere)
      })
      .catch((e) => setError(errorText(e)))
    void api
      .roomState()
      .then(update)
      .catch((e) => setError(errorText(e)))
    const listen = api.onRoomEvent((event) => {
      if (event.type === 'state') {
        setConnecting(false)
        setUrl((url) => url.split('#')[0])
        update(event.state)
      } else if (event.type === 'disconnected') {
        setConnecting(false)
        update(null)
        setNote(event.message)
      } else if (event.type === 'signal') {
        void peers
          .signal(event.room, event.peer, event.signal)
          .catch(() => setError('Could not establish a connection with a guest.'))
      } else if (event.type === 'error') {
        setConnecting(false)
        setError(event.message)
      } else {
        picture.publish(event.on)
        setProgram(event)
      }
    })
    return () => {
      listen()
      for (const slot of ['screen', 'camera', 'microphone'] as const) stopLocal(slot)
      peers.sync(null)
      picture.sync(null)
      picture.closeAudio()
    }
  }, [])

  useEffect(() => {
    if (!active?.id || (!visible && !program.on)) return
    const draw = () => {
      const current = canvas.current
      if (!current) return
      if (program.on) picture.frame(current)
      else picture.draw(current)
    }
    draw()
    const timer = setInterval(draw, 1000 / (program.on ? program.fps || 30 : 15))
    return () => clearInterval(timer)
  }, [active?.id, visible, program.on, program.fps])

  const run = async (execute: () => Promise<unknown>) => {
    setError('')
    try {
      await execute()
    } catch (e) {
      setConnecting(false)
      setError(errorText(e))
    }
  }
  const command = (cmd: RoomCommand) => run(() => api.roomCommand(cmd))
  const copyCode = (code: string) =>
    run(async () => {
      await navigator.clipboard.writeText(code)
      setNote('Friend code copied.')
    })

  async function setMedia(kind: RoomMediaSlot, enabled: boolean) {
    if (!active || !self?.permissions[kind] || mediaBusy) return
    const room = active.id
    setMediaBusy(true)
    await run(async () => {
      if (enabled) {
        const wanted = actual.current?.room?.id === room
        if (!wanted) return
        let stream: MediaStream
        if (kind === 'screen') {
          if (!selectedScreen) throw Error('Choose a screen or window to share.')
          await api.roomChooseDisplay(selectedScreen)
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 30, max: 30 } },
            audio: false,
          })
        } else {
          await api.roomAllowMedia(kind)
          stream = await navigator.mediaDevices.getUserMedia(
            kind === 'camera'
              ? { video: { width: { ideal: 480 }, height: { ideal: 270 }, frameRate: { max: 24 } } }
              : { audio: { echoCancellation: true, noiseSuppression: true } },
          )
        }
        const now = actual.current
        const localMember = now?.room?.members.find((m) => m.id === now.profile.id)
        if (now?.room?.id !== room || !localMember?.permissions[kind]) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        const track = stream.getTracks()[0]
        if (!track) throw Error('Could not open this device.')
        stopLocal(kind)
        local.current[kind] = track
        track.onended = () => {
          if (local.current[kind] !== track) return
          stopLocal(kind)
          if (actual.current?.room?.id === room)
            void api.roomCommand({ type: 'media', room, kind, on: false }).catch(() => undefined)
          void peers.setTracks(local.current).catch(() => undefined)
          picture.refresh()
          redraw((n) => n + 1)
        }
        if (kind === 'screen') setScreens([])
      } else stopLocal(kind)
      try {
        await api.roomCommand({ type: 'media', room, kind, on: enabled })
      } catch (e) {
        stopLocal(kind)
        throw e
      } finally {
        await peers.setTracks(local.current)
        picture.refresh()
        redraw((n) => n + 1)
      }
    })
    setMediaBusy(false)
  }

  const toggleMonitor = () =>
    run(async () => {
      if (!monitor) await picture.enableAudio()
      picture.monitor(!monitor)
      setMonitor(!monitor)
    })

  const offer = (to: RoomMember, file: File | undefined) => {
    if (!file) return
    setError('')
    try {
      transfers.offer(to.id, file)
      setNote('File offered to ' + to.name + '.')
    } catch (error) {
      setError(errorText(error))
    }
  }
  const onDrop = (event: DragEvent<HTMLElement>, to: RoomMember) => {
    event.preventDefault()
    if (event.dataTransfer.files.length > 1) return setError('Drop one file per offer.')
    offer(to, event.dataTransfer.files[0])
  }

  const start = () => {
    if (!owner || !active?.screen || onAir) return
    const id = active.id
    act('groupGoLive', async () => {
      await picture.enableAudio()
      const photo = document.createElement('canvas')
      photo.width = 480
      photo.height = 270
      picture.draw(photo)
      return api.roomGoLive(id, photo.toDataURL('image/jpeg', 0.82))
    })
  }
  const programHeight = program.on ? program.height || 720 : 540

  return (
    <section className="live-group" hidden={!visible} aria-label="Group studio" data-test="live-group">
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {!state ? (
        <form
          className="lsu-card live-group-connect"
          onSubmit={(event) => {
            event.preventDefault()
            setConnecting(true)
            void run(() => api.roomConnect({ url: url.trim(), name }))
          }}
        >
          <h2>Group studio</h2>
          <label>
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
          </label>
          <label>
            Room service link
            <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} autoComplete="off" required />
          </label>
          <div className="live-group-toolbar">
            {hostingHere && (
              <button
                type="button"
                className="primary"
                disabled={connecting || !name.trim()}
                onClick={() => {
                  setConnecting(true)
                  void run(async () => setUrl((await api.roomConnectHosted(name)).url))
                }}
              >
                Connect to my room service
              </button>
            )}
            <button type="submit" className={hostingHere ? undefined : 'primary'} disabled={connecting || !name.trim()}>
              {connecting ? 'Connecting…' : 'Connect'}
            </button>
            <button
              type="button"
              disabled={connecting || !name.trim()}
              onClick={() => {
                setConnecting(true)
                void run(async () => {
                  const service = await api.roomLocalService()
                  setUrl(service.url)
                  await api.roomConnect({ url: service.url, name })
                })
              }}
            >
              Start local rehearsal
            </button>
          </div>
          <p className="small muted">
            Paste the private room service link from your host to connect across computers.
          </p>
        </form>
      ) : (
        <>
          <div className="live-group-toolbar">
            <h2>Group studio</h2>
            <span className="small">
              {state.profile.name} · {state.profile.id}
            </span>
            {url.startsWith('wss://') && (
              <button
                type="button"
                onClick={() => void run(async () => {
                  await api.roomCopyLink()
                  setNote('Private room service link copied. Share it with the guests you want to invite.')
                })}
              >
                Copy service link
              </button>
            )}
            <button type="button" onClick={() => void copyCode(state.profile.id)}>
              Copy friend code
            </button>
            {active ? (
              <span className="live-group-count">
                {active.members.length} / {ROOM_SIZE}
              </span>
            ) : (
              <button type="button" className="primary" onClick={() => void command({ type: 'create' })}>
                Create room
              </button>
            )}
            <button
              type="button"
              disabled={owner && (onAir || active?.broadcasting)}
              onClick={() => void run(() => api.roomDisconnect())}
            >
              Disconnect
            </button>
          </div>
          <div className="live-group-grid">
            <div className="lsu-card live-group-main">
              {state.invitation && (
                <div className="live-group-request">
                  <span>
                    {state.invitation.owner.name} invited you to a broadcast room. You choose when to turn on your
                    camera or mic.
                  </span>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void command({ type: 'join', room: state.invitation!.room, accept: true })}
                  >
                    Join
                  </button>
                  <button
                    type="button"
                    onClick={() => void command({ type: 'join', room: state.invitation!.room, accept: false })}
                  >
                    Decline
                  </button>
                </div>
              )}
              {active ? (
                <>
                  {active.broadcasting && (
                    <p className="small" role="status">
                      Broadcast started by the room owner
                    </p>
                  )}
                  <canvas
                    ref={canvas}
                    width={Math.round((programHeight * 16) / 9)}
                    height={programHeight}
                    aria-label="Group broadcast preview"
                  />
                  <div className="live-group-toolbar">
                    {(['camera', 'microphone'] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        disabled={mediaBusy || !self?.permissions[kind]}
                        aria-pressed={!!self?.[kind]}
                        onClick={() => void setMedia(kind, !self?.[kind])}
                      >
                        {permissionName[kind]} {self?.[kind] ? 'on' : 'off'}
                      </button>
                    ))}
                    {self?.sharing ? (
                      <button type="button" onClick={() => void setMedia('screen', false)}>
                        Stop sharing
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!self?.permissions.screen || mediaBusy}
                        onClick={() =>
                          void run(async () => {
                            const choices = await api.roomScreens()
                            setScreens(choices)
                            setSelectedScreen(choices[0]?.id ?? '')
                            if (!choices.length) setError('No screens or windows are available.')
                          })
                        }
                      >
                        Share screen
                      </button>
                    )}
                    <button type="button" aria-pressed={monitor} onClick={() => void toggleMonitor()}>
                      {monitor ? 'Mute room audio' : 'Listen to room'}
                    </button>
                    {owner && (
                      <button
                        type="button"
                        className="primary"
                        disabled={!active.screen || onAir || active.broadcasting}
                        onClick={start}
                      >
                        Review &amp; go live
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={owner && (onAir || active.broadcasting)}
                      onClick={() => {
                        for (const kind of ['camera', 'microphone', 'screen'] as const) stopLocal(kind)
                        void peers.setTracks(local.current).catch(() => undefined)
                        void command({ type: 'leave' })
                      }}
                    >
                      Leave room
                    </button>
                  </div>
                  {screens.length > 0 && (
                    <div className="live-group-toolbar">
                      <select
                        aria-label="Screen or window"
                        value={selectedScreen}
                        onChange={(e) => setSelectedScreen(e.target.value)}
                      >
                        {screens.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="primary"
                        disabled={mediaBusy || !self?.permissions.screen}
                        onClick={() => void setMedia('screen', true)}
                      >
                        Share selected source
                      </button>
                      <button type="button" onClick={() => setScreens([])}>
                        Cancel
                      </button>
                    </div>
                  )}
                  <div className="live-group-members">
                    {active.members.map((member) => {
                      const own = self?.id === member.id
                      const canSend =
                        !own &&
                        filesEnabled &&
                        member.permissions.files &&
                        peers.channel(member.id)?.readyState === 'open'
                      const link = own ? 'You' : peers.connection(member.id)
                      return (
                        <article
                          key={member.id}
                          className="live-group-person"
                          onDragOver={canSend ? (event) => event.preventDefault() : undefined}
                          onDrop={canSend ? (event) => onDrop(event, member) : undefined}
                        >
                          <div className="live-group-person-name">
                            <strong>{member.name}</strong>
                            <span className="muted small">
                              {member.id === active.owner
                                ? 'Owner'
                                : link === 'connected'
                                  ? 'Connected'
                                  : link === 'failed'
                                    ? 'Connection failed'
                                    : 'Connecting'}
                            </span>
                          </div>
                          <div className="small">
                            {member.muted ? 'Muted by owner' : member.microphone ? 'Mic on' : 'Mic off'}
                            {active.screen === member.id ? ' · On screen' : member.sharing ? ' · Screen ready' : ''}
                          </div>
                          {owner && !own && (
                            <fieldset>
                              <legend>Allow</legend>
                              {ROOM_PERMISSIONS.map((permission) => (
                                <label key={permission}>
                                  <input
                                    type="checkbox"
                                    checked={member.permissions[permission]}
                                    onChange={(e) =>
                                      void command({
                                        type: 'permission',
                                        room: active.id,
                                        peer: member.id,
                                        permission,
                                        on: e.target.checked,
                                      })
                                    }
                                  />
                                  {permissionName[permission]}
                                </label>
                              ))}
                            </fieldset>
                          )}
                          <div className="live-group-actions">
                            {owner && member.sharing && active.screen !== member.id && (
                              <button
                                type="button"
                                onClick={() => void command({ type: 'selectScreen', room: active.id, peer: member.id })}
                              >
                                Show screen
                              </button>
                            )}
                            {owner && !own && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void command({ type: 'mute', room: active.id, peer: member.id, on: !member.muted })
                                  }
                                >
                                  {member.muted ? 'Unmute' : 'Mute'}
                                </button>
                                <button
                                  type="button"
                                  className="danger"
                                  onClick={() => void command({ type: 'kick', room: active.id, peer: member.id })}
                                >
                                  Remove
                                </button>
                              </>
                            )}
                            {canSend && (
                              <label className="live-group-file">
                                Drop a file or choose
                                <input
                                  type="file"
                                  aria-label={'Send file to ' + member.name}
                                  onChange={(e) => {
                                    offer(member, e.target.files?.[0])
                                    e.target.value = ''
                                  }}
                                />
                              </label>
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </div>
                  {transfers.active().map((transfer) => (
                    <div className="live-group-request" key={transfer.direction + transfer.file.id}>
                      <span className="small">
                        {transfer.file.name} · {(transfer.file.size / 1024 / 1024).toFixed(2)} MB ·{' '}
                        {transfer.direction === 'incoming' ? 'From ' : 'To '}
                        {active.members.find((m) => m.id === transfer.peer)?.name ?? 'Guest'}
                      </span>
                      {transfer.status === 'offered' && transfer.direction === 'incoming' ? (
                        <>
                          <button
                            type="button"
                            className="primary"
                            onClick={() => void run(() => transfers.answer(transfer.peer, true))}
                          >
                            Accept &amp; save
                          </button>
                          <button type="button" onClick={() => void run(() => transfers.answer(transfer.peer, false))}>
                            Decline
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="small muted">
                            {transfer.status === 'offered'
                              ? 'Awaiting acceptance'
                              : transfer.status === 'saving'
                                ? 'Choose where to save'
                                : `${Math.round((100 * transfer.total) / Math.max(1, transfer.file.size))}%`}
                          </span>
                          <button type="button" onClick={() => transfers.cancel(transfer.peer, transfer.direction)}>
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </>
              ) : (
                <p className="muted">Create a room and invite up to three friends, or accept an invitation.</p>
              )}
            </div>
            <aside className="lsu-card live-group-friends">
              <h3>Friends</h3>
              <form
                className="live-group-request"
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(async () => {
                    await api.roomCommand({ type: 'friend', peer: friendCode.trim() })
                    setFriendCode('')
                  })
                }}
              >
                <input
                  aria-label="Friend code"
                  placeholder="Friend code"
                  value={friendCode}
                  maxLength={16}
                  required
                  onChange={(e) => setFriendCode(e.target.value)}
                />
                <button type="submit">Add friend</button>
              </form>
              {state.incoming.map((person) => (
                <div className="live-group-request" key={person.id}>
                  <span>{person.name} sent a friend request.</span>
                  <button type="button" onClick={() => void command({ type: 'reply', peer: person.id, accept: true })}>
                    Accept
                  </button>
                  <button type="button" onClick={() => void command({ type: 'reply', peer: person.id, accept: false })}>
                    Decline
                  </button>
                </div>
              ))}
              {state.outgoing.map((code) => (
                <p className="small muted" key={code}>
                  {code} · Request sent
                </p>
              ))}
              {state.friends.map((friend) => {
                const inRoom = active?.members.some((m) => m.id === friend.id)
                const invited = active?.invites.includes(friend.id)
                return (
                  <div key={friend.id} className="live-group-request">
                    <span>
                      {friend.name}{' '}
                      <small className="muted">{inRoom ? 'In room' : friend.online ? 'Online' : 'Offline'}</small>
                    </span>
                    {active && owner && (
                      <button
                        type="button"
                        disabled={!friend.online || inRoom || invited || active.members.length >= ROOM_SIZE}
                        onClick={() => void command({ type: 'invite', room: active.id, peer: friend.id })}
                      >
                        {invited ? 'Invited' : 'Invite'}
                      </button>
                    )}
                  </div>
                )
              })}
            </aside>
          </div>
        </>
      )}
    </section>
  )
}
