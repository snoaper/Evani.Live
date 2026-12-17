import type { LiveRoom, RoomMember, RoomSignal, RoomState } from '../../shared/liveRoom'

const slots = ['camera', 'microphone', 'screen'] as const
export type RoomMediaSlot = (typeof slots)[number]
export type RoomTracks = Partial<Record<RoomMediaSlot, MediaStreamTrack>>
type Peer = {
  link: RTCPeerConnection
  files: RTCDataChannel | null
  tracks: RoomTracks
  ice: RTCIceCandidateInit[]
  incoming: Promise<void>
}
const slotFor = (index: number) => slots[index]

export function roomTrackAllowed(member: RoomMember | undefined, slot: RoomMediaSlot) {
  if (!member?.permissions[slot]) return false
  if (slot === 'camera') return member.camera
  if (slot === 'microphone') return member.microphone && !member.muted
  return member.sharing
}

type Options = {
  signal: (room: string, peer: string, signal: RoomSignal) => Promise<unknown>
  changed: () => void
  file: (peer: string, data: string | ArrayBuffer) => Promise<void>
  lost: (peer: string) => void
  status: (text: string) => void
}

export function createRoomPeers(options: Options) {
  const links = new Map<string, Peer>()
  let active: LiveRoom | null = null
  let me = ''
  let local: RoomTracks = {}

  function closePeer(id: string) {
    const peer = links.get(id)
    if (!peer) return
    links.delete(id)
    peer.files?.close()
    peer.link.close()
    options.lost(id)
  }

  function publishTracks(peer: Peer) {
    const self = active?.members.find((m) => m.id === me)
    return Promise.all(
      peer.link.getTransceivers().map((slot, index) => {
        const kind = slotFor(index)
        const want = kind && roomTrackAllowed(self, kind) ? (local[kind] ?? null) : null
        return slot.sender.track === want ? Promise.resolve() : slot.sender.replaceTrack(want)
      }),
    )
  }
  function bindFiles(id: string, peer: Peer, channel: RTCDataChannel) {
    if (peer.files || channel.label !== 'evani-files') return channel.close()
    peer.files = channel
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = 192 * 1024
    channel.onopen = options.changed
    channel.onclose = () => {
      options.lost(id)
      options.changed()
    }
    // Serialize writes. Close a peer that floods the receiver instead of retaining arbitrary data.
    let queued = 0
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (!(typeof data === 'string' || data instanceof ArrayBuffer)) return
      if (++queued > 48 || (typeof data === 'string' && data.length > 2000)) return channel.close()
      peer.incoming = peer.incoming
        .then(async () => {
          if (links.get(id) === peer && channel.readyState === 'open') await options.file(id, data)
        })
        .catch(() => channel.close())
        .finally(() => {
          queued--
        })
    }
  }

  function sendSignal(id: string, peer: Peer, signal: RoomSignal) {
    if (links.get(id) !== peer || !active) return Promise.resolve()
    return options.signal(active.id, id, signal).then(() => undefined)
  }

  async function offer(id: string, peer: Peer) {
    const pc = peer.link
    pc.addTransceiver('video', { direction: 'sendrecv' })
    pc.addTransceiver('audio', { direction: 'sendrecv' })
    pc.addTransceiver('video', { direction: 'sendrecv' })
    bindFiles(id, peer, pc.createDataChannel('evani-files'))
    await publishTracks(peer)
    const sdp = await pc.createOffer()
    await pc.setLocalDescription(sdp)
    if (sdp.sdp) await sendSignal(id, peer, { type: 'offer', sdp: sdp.sdp })
  }

  function peerOf(id: string): Peer {
    const old = links.get(id)
    if (old) return old
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      bundlePolicy: 'max-bundle',
    })
    const peer: Peer = { link: pc, files: null, tracks: {}, ice: [], incoming: Promise.resolve() }
    links.set(id, peer)
    pc.onconnectionstatechange = () => {
      if (links.get(id) !== peer) return
      if (pc.connectionState === 'failed')
        options.status('A direct connection failed. Check your network or try a shared private network.')
      options.changed()
    }
    pc.ondatachannel = (event) => bindFiles(id, peer, event.channel)
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return
      void sendSignal(id, peer, {
        type: 'ice',
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
      }).catch(() => options.status('Could not send connection information.'))
    }
    pc.ontrack = (event) => {
      const slot = slotFor(pc.getTransceivers().indexOf(event.transceiver))
      if (!slot) return
      peer.tracks[slot] = event.track
      options.changed()
      event.track.onmute = options.changed
      event.track.onunmute = options.changed
      event.track.onended = () => {
        if (peer.tracks[slot] === event.track) delete peer.tracks[slot]
        options.changed()
      }
    }
    if (me < id) void offer(id, peer).catch(() => options.status('Could not start the peer connection.'))
    return peer
  }

  return {
    sync(state: RoomState | null) {
      const room = state?.room ?? null
      if (active?.id !== room?.id) for (const id of [...links.keys()]) closePeer(id)
      active = room
      me = state?.profile.id ?? ''
      const wanted = new Set(room?.members.map((m) => m.id) ?? [])
      for (const id of [...links.keys()]) if (!wanted.has(id)) closePeer(id)
      for (const id of wanted) if (id !== me) peerOf(id)
      for (const peer of links.values())
        void publishTracks(peer).catch(() => options.status('A media track could not be shared.'))
      options.changed()
    },
    setTracks(tracks: RoomTracks) {
      local = { ...tracks }
      return Promise.all([...links.values()].map(publishTracks))
    },
    async signal(room: string, id: string, signal: RoomSignal) {
      if (active?.id !== room || !active.members.some((m) => m.id === id && id !== me)) return
      const { link, ice } = peerOf(id)
      if (signal.type === 'ice') {
        const { candidate, sdpMid, sdpMLineIndex } = signal
        if (link.remoteDescription) await link.addIceCandidate({ candidate, sdpMid, sdpMLineIndex })
        else if (ice.length < 72) ice.push({ candidate, sdpMid, sdpMLineIndex })
        return
      }
      if ((signal.type === 'offer') !== id < me) return
      await link.setRemoteDescription(signal)
      if (link.getTransceivers().length !== slots.length) throw Error('Unsupported room media layout.')
      for (const candidate of ice.splice(0)) await link.addIceCandidate(candidate).catch(() => undefined)
      if (signal.type === 'offer') {
        for (const slot of link.getTransceivers()) slot.direction = 'sendrecv'
        const peer = links.get(id)
        if (!peer || peer.link !== link) return
        await publishTracks(peer)
        const answer = await link.createAnswer()
        await link.setLocalDescription(answer)
        if (answer.sdp) await sendSignal(id, peer, { type: 'answer', sdp: answer.sdp })
      }
    },
    tracks: (id: string) => links.get(id)?.tracks ?? {},
    channel: (id: string) => links.get(id)?.files ?? null,
    connection: (id: string) => links.get(id)?.link.connectionState ?? 'new',
  }
}
