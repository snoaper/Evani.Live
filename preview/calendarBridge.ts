import { once } from 'node:events'
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Only create can include a 2 MiB JPEG expanded to a base64 data URL.
const maxRequest = 3 * 1024 * 1024
const maxDetails = 32 * 1024
const maxResponse = 4 * 1024 * 1024
const uncertain = { error: 'Could not confirm the result. Check the calendar before trying again.' }

// A crash may leave the socket name behind. Never unlink a listening studio,
// a symlink, another user's socket or a replacement created during the probe.
async function prepare(root: string) {
  const uid = process.getuid?.()
  const directory = join(root, 'CalendarBridge')
  const path = join(directory, 'calendar.sock')
  // Darwin's sockaddr_un has 104 bytes including the trailing null.
  if (uid === undefined || Buffer.byteLength(path) > 103) throw Error()
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const parent = lstatSync(root)
  if (!parent.isDirectory() || parent.uid !== uid || parent.mode & 0o022) throw Error()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const dir = lstatSync(directory)
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700) throw Error()
  const previous = lstatSync(path, { throwIfNoEntry: false })
  if (!previous) return path
  if (!previous.isSocket() || previous.uid !== uid || previous.nlink !== 1) throw Error()
  const probe = createConnection(path)
  try {
    await once(probe, 'connect', { signal: AbortSignal.timeout(1000) })
    throw Error()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw Error()
    const current = lstatSync(path)
    if (previous.ino !== current.ino || previous.dev !== current.dev) throw Error()
    unlinkSync(path)
    return path
  } finally {
    probe.destroy()
  }
}

function reply(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed || res.writableEnded) return
  const body = JSON.stringify(value)
  if (!body || Buffer.byteLength(body) > maxResponse) throw Error()
  res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close', 'Cache-Control': 'no-store' })
  res.end(body)
}

function permitted(input: unknown, size: number) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const { action, confirm, extras } = input as Record<string, unknown>
  if (size > maxDetails) {
    if (action !== 'create' || !extras || typeof extras !== 'object' || !('thumbnail' in extras)) return false
    if (typeof extras.thumbnail !== 'string' || !extras.thumbnail) return false
  }
  if (action === 'create' || action === 'update') return confirm === 'SCHEDULE'
  if (action === 'scheduleShort') return confirm === 'SCHEDULE_SHORT'
  if (action === 'planShort' || action === 'removeShort') return true
  return action === 'list' || action === 'save' || action === 'remove'
}

// This listener never joins the web router. Only the scheduling handler is
// available here. The handler validates drafts, event versions and channel.
export async function startCalendarBridge(
  run: (input: unknown) => Promise<unknown>,
  root = join(homedir(), 'Library', 'Application Support', 'Evani Live'),
) {
  const path = await prepare(root)
  const server = createServer(
    {
      maxHeaderSize: 2048,
      headersTimeout: 5000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
    },
    async (req, res) => {
      const size = Number(req.headers['content-length'])
      if (
        req.method !== 'POST' ||
        req.url !== '/calendar' ||
        req.headers.origin !== undefined ||
        req.headers['content-type'] !== 'application/json' ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > maxRequest
      ) {
        req.resume()
        return reply(res, 400, { error: 'Expected one bounded JSON calendar request.' })
      }
      let input: unknown
      try {
        const bytes: Buffer[] = []
        for await (const chunk of req) bytes.push(chunk)
        input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(bytes)))
        if (!permitted(input, size)) throw Error()
      } catch {
        return reply(res, 400, { error: 'Invalid calendar action or missing schedule confirmation.' })
      }
      if (!req.complete || res.destroyed) return
      // A disconnected or slow write may still have reached YouTube. Never
      // replay it or serialize an exception from the upstream client.
      const isShort = (input as { action: string }).action.endsWith('Short')
      if (isShort) req.socket.setTimeout(550_000)
      const timeout = setTimeout(() => reply(res, 504, uncertain), isShort ? 540_000 : 60_000).unref()
      try {
        reply(res, 200, await run(input))
      } catch {
        reply(res, 500, uncertain)
      } finally {
        clearTimeout(timeout)
      }
    },
  )
  server.maxRequestsPerSocket = 1
  server.maxConnections = 8
  server.setTimeout(65_000)
  server.listen(path)
  await once(server, 'listening')
  try {
    chmodSync(path, 0o600)
  } catch {
    server.close()
    throw Error()
  }
  server.on('error', () => server.close())
  return server.unref()
}
