import { outputKbps, type Rate } from './output'

// FFmpeg diagnostics can contain the ingestion URL and stream key. Only
// expose categories and numeric progress. Do not retain raw stderr or log it.
export function encoderProblem(text: string) {
  if (/unknown encoder|encoder .* not found|unrecognized option/i.test(text))
    return 'The local encoder lacks a required video or audio codec.'
  if (/EBML header|moov atom|invalid data found|could not find codec parameters|invalid as first byte/i.test(text))
    return 'The encoder could not read the video from this browser.'
  if (/[Tt]ls|handshake|certificate/i.test(text))
    return 'The secure connection to YouTube failed. Check your network and system clock.'
  if (/denied|forbidden|not authori[sz]ed|invalid stream|already publishing|badname/i.test(text))
    return 'YouTube refused the encoder connection. Check the stream in YouTube Studio.'
  if (
    /broken pipe|reset by peer|network|timed out|connection (?:refused|failed)|error opening output|input\/output error/i.test(
      text,
    )
  )
    return 'The encoder lost its connection to YouTube. Check the network and YouTube Studio.'
  if (/no such file|permission denied|could not start/i.test(text)) return 'The local encoder could not start.'
  return ''
}

type FrameChanges = { duplicated: number | null; dropped: number | null }
type Sample = { at: number; frames: number; bytes: number; dup?: number; drop?: number }

// Keep only known progress fragments between reads. Diagnostic text can
// contain credentials and a partial line must never become a valid progress key.
const prefixes = ['frame=', 'total_size=', 'dup_frames=', 'drop_frames=', 'progress=continue', 'progress=end']
function progressFragment(tail: string) {
  if (prefixes.some((field) => field.startsWith(tail.replace(/\r$/, '')))) return tail
  if (/^(?:frame|total_size|dup_frames|drop_frames)= {0,16}\d{0,16}\r?$/.test(tail)) return tail
  return '!' // discard the rest of this line
}

export function observeEncoder(
  proc: import('node:child_process').ChildProcess,
  report: (fps: number, kbps: number, changes?: FrameChanges) => void,
  end: (message: string) => void,
  now: () => number = () => performance.now(),
  onAdvance?: () => void,
) {
  let reason = '',
    done = false,
    partial = ''
  let frames: number | undefined, bytes: number | undefined, dup: number | undefined, drop: number | undefined
  let advancedFrames = 0,
    advancedBytes = 0
  const recent: Sample[] = []
  function sample() {
    if (frames === undefined || bytes === undefined) return
    // FFmpeg's fps and bitrate are averages since startup. A long-running
    // show would hide a recent stall. Use the last four wall-clock seconds.
    const at = now()
    const prev = recent.at(-1)
    if (prev && (frames < prev.frames || bytes < prev.bytes)) {
      recent.length = 0
      advancedFrames = advancedBytes = 0
    }
    // Audio alone can increment total_size. A rolling average can remain
    // positive for seconds after video stops. Require both counters to move.
    if (frames > advancedFrames && bytes > advancedBytes) {
      advancedFrames = frames
      advancedBytes = bytes
      onAdvance?.()
    }
    recent.push({ at, frames, bytes, dup, drop })
    while (recent.length > 2 && (recent[1].at <= at - 4000 || recent.length > 32)) recent.shift()
    const first = recent[0]
    const ms = at - first.at
    if (ms < 1000) return
    const fps = Math.round(((frames - first.frames) * 1000) / ms)
    const kbps = Math.round(((bytes - first.bytes) * 8) / ms)
    if (fps >= 500 || kbps >= 1000000) return
    // These are FFmpeg's output cadence corrections, not camera drops.
    const duplicated = dup !== undefined && first.dup !== undefined && dup >= first.dup ? dup - first.dup : null
    const dropped = drop !== undefined && first.drop !== undefined && drop >= first.drop ? drop - first.drop : null
    if (duplicated === null && dropped === null) report(fps, kbps)
    else report(fps, kbps, { duplicated, dropped })
  }
  proc.stderr?.setEncoding('utf8')
  proc.stderr?.on('data', (text: string) => {
    const error = encoderProblem(text)
    if (error) reason = error
    const lines = (partial + text).split('\n')
    partial = progressFragment(lines.pop() ?? '')
    for (const line of lines) {
      if (/^progress=(?:continue|end)\r?$/.test(line)) {
        sample()
        frames = bytes = dup = drop = undefined
        continue
      }
      const stat = /^(frame|total_size|dup_frames|drop_frames)=\s*(\d+)\r?$/.exec(line)
      if (!stat || !Number.isSafeInteger(Number(stat[2]))) continue
      if (stat[1] === 'frame') frames = Number(stat[2])
      else if (stat[1] === 'dup_frames') dup = Number(stat[2])
      else if (stat[1] === 'drop_frames') drop = Number(stat[2])
      else bytes = Number(stat[2])
    }
  })
  const fail = () => {
    if (done) return
    done = true
    end(reason || 'The encoder stopped before YouTube confirmed the end. Check YouTube Studio.')
  }
  proc.once('error', () => {
    reason = 'The local encoder could not start.'
    fail()
  })
  proc.once('close', fail)
  // Draining stderr on close gives a more specific cause than the pipe error.
  proc.stdin?.once('error', () => setTimeout(fail, 250).unref())
}

export function encoderArgs(height: number, destination: string, mp4 = false, profile: Rate = 'economy') {
  const rate = outputKbps(height, profile) + 'k'
  return [
    '-nostdin',
    '-nostats',
    '-progress',
    'pipe:2',
    '-loglevel',
    'error',
    '-fflags',
    '+genpts',
    '-probesize',
    '128k',
    '-analyzeduration',
    '200000',
    '-f',
    mp4 ? 'mov' : 'webm',
    // Bound decoder frame threading before -i. Automatic VP8 decode
    // queues on many-core Macs can consume most of the opening reserve
    // and feed the encoder in bursts. x264 keeps its own thread count.
    '-threads',
    '2',
    '-i',
    'pipe:0',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    // MediaRecorder delivers bursts. Pace the decoded frames on their
    // timestamps before encoding. A long discontinuity resets this clock.
    '-vf',
    mp4 ? 'fps=30,realtime=limit=0.6' : 'realtime=limit=0.6',
    '-r',
    '30',
    '-fps_mode',
    'cfr',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-sc_threshold',
    '0',
    '-bf',
    '0',
    '-b:v',
    rate,
    // A peak cap alone lets a static screen fall to a few kbps. Signal
    // constant bitrate and let x264 fill the gaps at the selected rate.
    '-minrate',
    rate,
    '-x264-params',
    'nal-hrd=cbr',
    '-maxrate',
    rate,
    '-bufsize',
    rate,
    // MediaRecorder timestamps can wobble a few milliseconds even when the
    // decoded samples are continuous. Use the sample clock for AAC and correct
    // sustained drift gradually (up to 96 samples/s, or 0.2% at 48 kHz).
    '-af',
    'aresample=48000:async=96:min_comp=0.010:min_hard_comp=0.100:comp_duration=1',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-b:a',
    '128k',
    '-flush_packets',
    '1',
    '-f',
    'flv',
    destination,
  ]
}
