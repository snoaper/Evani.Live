import { lstatSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { join } from 'node:path'
import { LiveProducer } from '../src/main/liveProducer'
import { cleanAgenda, producerActionOf } from '../src/shared/liveProducer'
import { producerBroadcast } from './youtube'

// Read only this value. Never populate process.env from the file or send
// the key to the renderer, an encoder or other helpers.
export function producerKey() {
  const configured = process.env.EVANI_OPENAI_API_KEY || process.env.OPENAI_API_KEY
  if (configured?.trim()) return configured.trim()
  try {
    const path = join(process.cwd(), '.env.local')
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o022 || stat.size > 65536) return ''
    return parseEnv(readFileSync(path, 'utf8')).OPENAI_API_KEY?.trim() || ''
  } catch {
    return ''
  }
}

type Session = {
  id: string
  director?: 'voice' | 'auto'
  engine: LiveProducer
  heartbeat: number
  timer?: ReturnType<typeof setInterval>
}

// Only SDP and control messages go through the local HTTP server. The
// WebRTC media peer lives in the studio, outside the broadcast canvas.
export function createProducerBridge(broadcast = producerBroadcast, getKey = producerKey) {
  let session: Session | undefined
  let owner = '',
    serial = -1
  function stop(s: Session) {
    clearInterval(s.timer)
    s.timer = undefined
    if (s.engine.view().enabled) s.engine.act({ type: 'enable', on: false })
  }
  function check(s: Session) {
    const b = broadcast()
    if (!b?.live || b.id !== s.id || s.heartbeat + 5000 < Date.now() || !s.engine.view().active) {
      stop(s)
      return false
    }
    s.engine.context({
      director: s.director,
      live: true,
      mic: true,
      safe: true,
      screenAvailable: true,
      title: b.title,
      chat: b.chat,
    })
    return true
  }
  async function receive(path: string, body: Buffer, windowId: string, sequence: number) {
    if (path === 'ready') return { ready: !!getKey() }
    if (windowId !== owner) {
      if (session) stop(session)
      owner = windowId
      serial = -1
    }
    if (!Number.isSafeInteger(sequence) || sequence < serial) return { stale: true }
    if (path === 'stop') {
      serial = sequence
      if (session) stop(session)
      return { stopped: true }
    }
    const data = JSON.parse(body.toString())
    if (path === 'sync') {
      const agenda = producerActionOf({ type: 'agenda', agenda: data?.agenda })
      if (
        !agenda ||
        data?.enabled !== true ||
        data?.mic !== true ||
        data?.safe !== true ||
        typeof data?.screen !== 'boolean'
      )
        throw Error()
      const b = broadcast()
      if (!b?.live) {
        if (session) stop(session)
        return { waiting: true }
      }
      if (!session || session.id !== b.id) {
        if (session) {
          stop(session)
          session.engine.dispose()
        }
        session = { id: b.id, heartbeat: 0, engine: new LiveProducer(cleanAgenda({}), () => {}, { keyGetter: getKey }) }
      }
      const s = session
      if (sequence !== serial) {
        stop(s)
        serial = sequence
        s.director = data.director === 'auto' && data.screen ? 'auto' : data.director === 'voice' ? 'voice' : undefined
        s.engine.context({
          director: s.director,
          live: true,
          safe: true,
          mic: true,
          screenAvailable: true,
          title: b.title,
          chat: b.chat,
        })
        s.engine.act({ type: 'screen', on: data.screen })
        s.engine.act({ type: 'enable', on: true })
        s.timer = setInterval(() => check(s), 750).unref()
      }
      s.heartbeat = Date.now()
      check(s)
      s.engine.act(agenda)
      return { view: s.engine.view(), context: s.engine.peerContext() }
    }
    if (!session || sequence !== serial || !check(session)) return { stale: true }
    const engine = session.engine
    if (path === 'offer') {
      try {
        const answer = await engine.exchange(data.sdp)
        if (!session || engine !== session.engine || sequence !== serial || !check(session)) return { stale: true }
        return { answer }
      } catch {
        return { problem: engine.view().status }
      }
    }
    if (path === 'connected') engine.status('connected')
    else if (path === 'cue') engine.cue(data)
    else throw Error()
    return { view: engine.view() }
  }
  return { receive }
}
