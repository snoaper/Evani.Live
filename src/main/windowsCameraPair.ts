import type { ChildProcess } from 'node:child_process'
import { CAMERA_STALE_MS } from './camFeedCore'
import type { CameraCapture } from './phoneCam'

// Only the mixer can write to the broadcast relay. Feed two complete NV12
// pictures per output frame in left/right order. This needs just stdin on
// Windows, where extra numbered Unix-style pipes aren't portable.
export function composeCameraPair(
  { width, height, output }: { width: number; height: number; output: string },
  open: (tile: 'left' | 'right', width: number) => CameraCapture | null,
  spawn: (args: string[]) => ChildProcess,
  kill: (proc: ChildProcess) => void,
): CameraCapture | null {
  if (!(width > 0 && height > 0 && width % 2 === 0 && height % 2 === 0)) return null
  // NV12 needs even chroma boundaries. For 854px, use two 428px tiles
  // and trim the two surplus columns from the outside of the second one.
  const half = Math.ceil(width / 4) * 2
  const size = half * height * 3 / 2
  const tiles: CameraCapture[] = []
  let mixer: ChildProcess | undefined
  let stopped = false
  let watchdog: NodeJS.Timeout | undefined
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(watchdog)
    // Break blocked reads and writes too. FFmpeg can otherwise stay in
    // shutdown waiting for a full pipe to drain or for another frame.
    for (const tile of tiles) {
      tile.frames?.destroy()
      tile.stop()
    }
    if (mixer) {
      mixer.stdin?.destroy()
      kill(mixer)
    }
  }
  try {
    for (const side of ['left', 'right'] as const) {
      const tile = open(side, half)
      if (tile) tiles.push(tile)
      if (!tile?.frames || tile.proc.killed) {
        stop()
        return null
      }
    }
    mixer = spawn([
      '-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'nv12',
      '-video_size', `${half}x${height}`, '-framerate', '60', '-i', 'pipe:0',
      '-filter_complex', `[0:v]tile=2x1:nb_frames=2,crop=${width}:${height}:0:0,split[air][pair];[pair]fps=8,scale=640:360[preview]`,
      '-map', '[air]', '-an',
      '-fps_mode', 'passthrough', '-flush_packets', '1', '-pix_fmt', 'nv12', '-f', 'rawvideo', '-y', output,
      '-map', '[preview]', '-an', '-q:v', '7', '-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1',
    ])
    const input = mixer.stdin
    if (!input) {
      stop()
      return null
    }
    mixer.once('exit', stop)
    mixer.once('error', stop)
    input.on('error', stop)
    // Allow time for DirectShow and both optional segmentation models to start.
    watchdog = setTimeout(stop, 10_000).unref()
    let started = false
    const latest: (Buffer | null)[] = [null, null]
    function flush() {
      const [left, right] = latest
      if (stopped || !left || !right || !input || input.writableNeedDrain) return
      latest.fill(null)
      input.write(left)
      input.write(right)
      if (!started) {
        started = true
        clearTimeout(watchdog)
        watchdog = setTimeout(stop, CAMERA_STALE_MS).unref()
      } else watchdog?.refresh()
    }
    input.on('drain', flush)
    tiles.forEach(({ proc, frames }, index) => {
      proc.once('exit', stop)
      proc.once('error', stop)
      frames!.on('error', stop)
      frames!.once('end', stop)
      frames!.on('readable', () => {
        // A pipe read can split either plane anywhere. Drop stale *whole*
        // pictures while the other camera or the relay is slower.
        while (!stopped) {
          const picture: Buffer | null = frames!.read(size)
          if (!picture) break
          if (picture.length !== size) return stop()
          latest[index] = picture
        }
        flush()
      })
    })
    return { proc: mixer, stop }
  } catch {
    stop()
    return null
  }
}
