// Private video only. Device ids and source names stay in the studio process.
// Host approvals are supplied by the studio, never by a model or the renderer.
import { spawn, type ChildProcess } from 'node:child_process'
import { isCameraSourceId, webcamNameOf, webcamSourceId, type CamSettings } from '../shared/phoneCam'
import type { Rect } from '../shared/liveLayout'
import type { LineRpc } from './desktopProbeCore'
import { createJpegReader } from './cameraEffectCore'
import { screenFeedArgs } from './liveStreamCore'
import { directorCameraFrame, producerFrame } from './windowsProducerMedia'

type Kind = 'screen' | 'camera'
type Screen = { kind: 'window'; handle: string } | { kind: 'monitor'; handle: string; cropRight?: number }
export interface DirectorSourceInput {
  id: string
  slot: number
  kind: Kind
  // The existing cropped program relay takes precedence. A null relay means
  // the source is on air but unavailable; do not open it a second time.
  relay?: { pout: string; masks: Rect[]; crop?: { w: number; h: number } } | null
  screen?: Screen
}
export interface DirectorInputs {
  rpc: Pick<LineRpc, 'ask'>
  ffmpeg: string
  cam: CamSettings
  sources: readonly DirectorSourceInput[]
  validateScreen: (id: string) => Promise<boolean>
}
export interface DirectorFrame {
  kind: Kind
  slot: number
  data: string
}

type Grab = {
  source: DirectorSourceInput
  cam: CamSettings
  proc: ChildProcess
  frame?: { jpeg: Buffer; at: number }
}
type Dependencies = {
  open: (file: string, args: string[]) => ChildProcess
  effect: (proc: ChildProcess, settings: CamSettings, accept: (jpeg: Buffer) => void, fail: () => void) => Promise<void>
}
const defaults: Dependencies = {
  open: (file, args) => spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }),
  async effect(proc, settings, accept, fail) {
    const { connectCameraEffect } = await import('./cameraEffect')
    if (!proc.killed && proc.exitCode === null && proc.signalCode === null)
      connectCameraEffect(proc, null, settings, accept, fail)
  },
}

// Only listed, explicitly selected video devices. Never start a second phone
// session (that could steal the program's USB camera) or request an audio input.
export function directorGrabArgs(source: DirectorSourceInput, cam: CamSettings): string[] | null {
  if (source.relay !== undefined) return null
  if (source.kind === 'camera') {
    const name = webcamNameOf(source.id)
    if (!name || name.includes(':') || webcamSourceId(name) !== source.id) return null
    const scale = 'scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear'
    const filter = 'fps=2,' + (cam.turn ? 'hflip,vflip,' : '') + scale + ',format=yuvj420p'
    return [
      '-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'dshow', '-rtbufsize', '16M', '-i', 'video=' + name,
      '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', filter, '-threads', '1', '-q:v', '5', '-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'
    ]
  }
  const screen = source.screen
  if (!screen || !['window', 'monitor'].includes(screen.kind) || !/^[1-9]\d{0,19}$/.test(screen.handle)) return null
  if (source.id !== (screen.kind === 'monitor' ? 'screen:' : 'window:') + screen.handle) return null
  if (screen.kind === 'monitor' && screen.cropRight !== undefined &&
    (!Number.isInteger(screen.cropRight) || screen.cropRight < 1 || screen.cropRight >= 100000)) return null
  // This uses the identical GPU crop-before-resize as the active screen capture.
  // Never substitute a full monitor thumbnail when a crop or window fails.
  const args = screenFeedArgs({ video: screen, width: 640, height: 360, fps: 2 })
  args.splice(args.indexOf('-map'), 0, '-an', '-sn', '-dn')
  return args
}

function approved(inputs: DirectorInputs, ids: Set<string>) {
  const sources = new Map<string, DirectorSourceInput>()
  const slots = new Set<string>()
  for (const source of inputs.sources) {
    if (!ids.has(source.id)) continue
    if (!Number.isInteger(source.slot) || source.slot < 1 || source.slot > 4) continue
    if (source.kind === 'camera' ? !isCameraSourceId(source.id)
      : source.kind !== 'screen' || !/^(?:window|screen):[1-9]\d{0,19}$/.test(source.id)) continue
    const key = source.kind + source.slot
    if (slots.has(key) || sources.has(source.id)) return new Map<string, DirectorSourceInput>()
    slots.add(key)
    sources.set(source.id, source)
  }
  return sources
}

function sameInput(a: DirectorSourceInput, b: DirectorSourceInput | undefined, previous: CamSettings, now: CamSettings) {
  return !!b && a.id === b.id && a.slot === b.slot && a.kind === b.kind &&
    JSON.stringify(a.relay) === JSON.stringify(b.relay) && JSON.stringify(a.screen) === JSON.stringify(b.screen) &&
    (a.kind !== 'camera' || (previous.turn === now.turn && previous.background === now.background &&
      (now.background !== 'replace' || previous.backgroundImage === now.backgroundImage)))
}

// Each private grab lives for at most a few seconds without the next approved
// sample. Screen moves, changes of crop, turning off Director and new permissions
// invalidate cached pictures, including frames still being processed.
export class DirectorFeeds {
  private grabs = new Map<string, Grab>()
  private cooldown = new Map<string, number>()
  private closing = new Map<string, Promise<void>>()
  private timer?: NodeJS.Timeout
  private generation = 0
  private requested = new Set<string>()
  private until = 0

  constructor(private readonly inputs: () => DirectorInputs | null, private readonly deps: Dependencies = defaults) {}

  private retire(id: string) {
    const grab = this.grabs.get(id)
    if (!grab) return
    this.grabs.delete(id)
    grab.frame = undefined
    const proc = grab.proc
    if (proc.exitCode !== null || proc.signalCode !== null) return
    const closing = new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timeout)
        proc.off('exit', finish)
        resolve()
      }
      const timeout = setTimeout(finish, 1500)
      proc.once('exit', finish)
      try { proc.kill() } catch { finish() }
    })
    this.closing.set(id, closing)
    void closing.then(() => this.closing.delete(id))
  }

  // Give DirectShow time to release the selected camera before program capture
  // takes it. Old callbacks cannot revive the private connection during the cut.
  async release(id: string): Promise<void> {
    this.generation++
    this.cooldown.set(id, Date.now() + 4000)
    this.retire(id)
    await this.closing.get(id)
  }

  async idle(): Promise<void> {
    await Promise.all(this.closing.values())
  }

  stop(): void {
    this.generation++
    clearInterval(this.timer)
    this.timer = undefined
    this.requested.clear()
    this.cooldown.clear()
    for (const id of this.grabs.keys()) this.retire(id)
  }

  private current() {
    let input: DirectorInputs | null
    try { input = this.inputs() } catch { input = null }
    if (!input || Date.now() > this.until) {
      this.stop()
      return null
    }
    const sources = approved(input, this.requested)
    for (const [id, grab] of this.grabs) {
      if (!sameInput(grab.source, sources.get(id), grab.cam, input.cam)) this.retire(id)
    }
    return { input, sources }
  }

  private start(source: DirectorSourceInput, input: DirectorInputs) {
    const id = source.id
    if (this.grabs.has(id) || this.closing.has(id) || (this.cooldown.get(id) ?? 0) > Date.now()) return
    const args = directorGrabArgs(source, input.cam)
    if (!args || !input.ffmpeg) return
    try {
      const proc = this.deps.open(input.ffmpeg, args)
      const grab: Grab = { proc, source: structuredClone(source), cam: { ...input.cam } }
      this.grabs.set(id, grab)
      const failed = () => {
        if (this.grabs.get(id) !== grab) return
        this.cooldown.set(id, Date.now() + 5000)
        this.retire(id)
      }
      proc.once('error', failed)
      proc.once('exit', failed)
      const accept = (jpeg: Buffer) => {
        if (this.grabs.get(id) !== grab || jpeg.length > 299900 || jpeg.length < 4 ||
            jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg[2] !== 255 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return
        grab.frame = { jpeg, at: Date.now() }
      }
      if (source.kind === 'camera' && input.cam.background && input.cam.background !== 'off') {
        // Only the compositor may publish pixels while an effect is requested.
        void this.deps.effect(proc, grab.cam, accept, failed).catch(failed)
      } else {
        proc.stdout?.on('data', createJpegReader(accept))
      }
      this.timer ??= setInterval(() => this.current(), 250).unref()
    } catch {
      this.retire(id)
      this.cooldown.set(id, Date.now() + 5000)
    }
  }

  async sample(ids: readonly string[]): Promise<DirectorFrame[]> {
    if (!ids.length || ids.length > 8) {
      this.stop()
      return []
    }
    const turn = ++this.generation
    this.requested = new Set(ids)
    this.until = Date.now() + 3500
    const before = this.current()
    if (!before) return []
    const { input, sources } = before
    const cameraSettings = { ...input.cam }
    const frames = await Promise.all(structuredClone([...sources.values()]).map(async source => {
      const { id, relay } = source
      if (relay) {
        this.cooldown.delete(id)
        const data = source.kind === 'camera'
          ? await directorCameraFrame(input.rpc, relay.pout, relay.masks, relay.crop)
          : await producerFrame(input.rpc, relay.pout, relay.masks)
        return { source, data }
      }
      if (source.kind === 'screen' && relay === undefined && !this.grabs.has(id)) {
        // A window handle can be recycled while a private feed was closed.
        // Compare its current owner to the original approval before spawning.
        if (!input.validateScreen || !source.screen || this.closing.has(id) || (this.cooldown.get(id) ?? 0) > Date.now())
          return { source, data: null }
        let valid = false
        try { valid = await input.validateScreen(id) } catch { /* Missing or changed owner. */ }
        if (!valid || turn !== this.generation) return { source, data: null }
        const fresh = this.current()
        if (!fresh || fresh.input.rpc !== input.rpc || fresh.input.ffmpeg !== input.ffmpeg ||
          !sameInput(source, fresh.sources.get(id), cameraSettings, fresh.input.cam)) return { source, data: null }
      }
      this.start(source, input)
      const grab = this.grabs.get(id)
      const frame = grab?.frame
      const data = frame && Date.now() - frame.at < 2000 ? 'data:image/jpeg;base64,' + frame.jpeg.toString('base64') : null
      return { source, data, grab }
    }))
    if (turn !== this.generation) return []
    const after = this.current()
    if (!after || after.input.rpc !== input.rpc) return []
    const valid: DirectorFrame[] = []
    for (const { source, data, grab } of frames) {
      if (!data || !sameInput(source, after.sources.get(source.id), cameraSettings, after.input.cam)) continue
      if (grab && this.grabs.get(source.id) !== grab) continue
      valid.push({ kind: source.kind, slot: source.slot, data })
    }
    return valid
  }
}
