import { spawn } from 'node:child_process'
import { encoderArgs, observeEncoder } from './encoder'
import type { Rate } from './output'

export { verticalStreams, sameDestination } from '../src/main/verticalStreams'

// The portrait encoder has its own lifecycle, input and progress clock.
// Never forward diagnostics (they can contain the stream key) to the page.
export function startVerticalEncoder(
  encoder: string,
  url: string,
  options: { height: number; mp4?: boolean; rate?: Rate },
  failed: (issue: string) => void,
  progress?: () => void,
) {
  const proc = spawn(encoder, encoderArgs(options.height, url, options.mp4 === true, options.rate), {
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  const closed = new Promise<void>((resolve) => proc.once('close', () => resolve()))
  let lastAdvance = Date.now()
  let stopped = false
  function stop(issue = '') {
    if (stopped) return
    stopped = true
    proc.stdin.end()
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 3000).unref()
    if (issue) failed(issue)
  }
  // observeEncoder reports only known, sanitized categories. Preserve those
  // so a browser format or network issue isn't presented as a bad key.
  const fail = (reason = 'The portrait encoder stopped accepting video.') => stop('Vertical output stopped. ' + reason)
  observeEncoder(
    proc,
    () => {},
    fail,
    undefined,
    () => {
      lastAdvance = Date.now()
      if (!stopped) progress?.()
    },
  )
  return {
    closed,
    stop,
    check(now: number) {
      if (now - lastAdvance > 15000) stop('Vertical encoder stalled. Check YouTube Studio.')
    },
    async write(chunk: Buffer) {
      if (stopped) throw Error()
      try {
        await new Promise<void>((resolve, reject) =>
          proc.stdin.write(chunk, (error) => (error ? reject(error) : resolve())),
        )
        if (stopped) throw Error()
      } catch {
        fail()
        throw Error()
      }
    },
  }
}
