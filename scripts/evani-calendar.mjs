import { lstatSync } from 'node:fs'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

const help = `Evani Live calendar for this Mac

Open Evani Live in Codex first. List upcoming broadcasts and saved local drafts with

  node scripts/evani-calendar.mjs list

For a single action, pipe one JSON object to stdin or redirect a file. For example,

node scripts/evani-calendar.mjs <<'JSON'
{"action":"save","fields":{"title":"Game night","description":"Play along","start":"2030-05-01T18:00:00+02:00","privacy":"private","madeForKids":null}}
JSON

Use an RFC 3339 start time with Z or an explicit timezone offset. Privacy can be
private, unlisted or public. Set madeForKids to true or false before scheduling.

  list    Returns a snapshot with accountRevision, drafts and upcoming events.
  save    Saves fields as a local draft. Include id and version to edit it.
  remove  Removes only a local draft by id and version.
  create  Schedules on YouTube. Provide fields, accountRevision and
          "confirm":"SCHEDULE". Include a draft's id and version to publish
          that draft and remove the local copy on success. Optional extras
          may contain tags (comma-separated), categoryId and thumbnail
          (JPEG data URL, up to 2 MiB before encoding). Use empty strings
          for omitted values when sending extras.
  update  Uses the same fields and confirmation as create. Include the
          YouTube event's id and version from a fresh list.

Shorts require the current accountRevision from list.
  planShort      Provide an absolute local MP4 path in "path" and "fields"
                 with title, description and tags (a string array). Saves
                 a local time with randomized 18–24 hour spacing.
  removeShort    Provide id and start to remove a local plan only.
  scheduleShort  With approval for automatic public release, send id and
                 start from the saved plan, madeForKids (boolean) and
                 "confirm":"SCHEDULE_SHORT". Uploads privately to YouTube
                 with a future publication time. Check review items in Studio.

The result is JSON. Review the calendar before repeating an unconfirmed action.
This command cannot start a broadcast, delete a YouTube event or sign in.
Never include an OAuth token, client secret or stream key.`

function socketPath() {
  const root = join(homedir(), 'Library', 'Application Support', 'Evani Live')
  const directory = join(root, 'CalendarBridge')
  const path = join(directory, 'calendar.sock')
  const uid = process.getuid?.()
  if (uid === undefined || Buffer.byteLength(path) > 103) throw Error()
  const parent = lstatSync(root)
  if (!parent.isDirectory() || parent.uid !== uid || parent.mode & 0o022) throw Error()
  const dir = lstatSync(directory)
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700) throw Error()
  const socket = lstatSync(path)
  if (!socket.isSocket() || socket.uid !== uid || socket.nlink !== 1 || (socket.mode & 0o777) !== 0o600) throw Error()
  return path
}

async function readJson(stream, limit) {
  let size = 0
  const parts = []
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limit) throw Error()
    parts.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
}

async function message(args) {
  if (args.length === 1 && args[0] === 'list') return { action: 'list' }
  if (args.length || process.stdin.isTTY) throw Error()
  const timeout = setTimeout(() => process.stdin.destroy(Error()), 10_000)
  try {
    const input = await readJson(process.stdin, 3 * 1024 * 1024)
    if (
      !['list', 'save', 'remove', 'create', 'update', 'planShort', 'scheduleShort', 'removeShort'].includes(
        input?.action,
      )
    )
      throw Error()
    if (input.action === 'scheduleShort' && input.confirm !== 'SCHEDULE_SHORT') throw Error()
    if (['create', 'update'].includes(input.action) && input.confirm !== 'SCHEDULE') throw Error()
    if (!(input.action === 'create' && input.extras?.thumbnail) && Buffer.byteLength(JSON.stringify(input)) > 32 * 1024)
      throw Error()
    return input
  } finally {
    clearTimeout(timeout)
  }
}

function call(path, input) {
  const body = Buffer.from(JSON.stringify(input))
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: path,
      method: 'POST',
      path: '/calendar',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Connection: 'close' },
      agent: false,
      signal: AbortSignal.timeout(input.action.endsWith('Short') ? 550_000 : 65_000),
    })
    req.on('error', reject)
    req.once('response', async (res) => {
      try {
        const value = await readJson(res, 4 * 1024 * 1024)
        if (!value || typeof value !== 'object' || (res.statusCode !== 200 && !value.error)) throw Error()
        resolve(value)
      } catch {
        reject(Error())
      }
    })
    req.end(body)
  })
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return console.log(help)
  let problem = 'Expected list or one calendar request on stdin. Run with --help for the JSON format.'
  try {
    const input = await message(args)
    problem = 'The private calendar is unavailable. Open Evani Live in Codex on this Mac.'
    const path = socketPath()
    problem = 'Could not confirm the result. Check the calendar before trying again.'
    const reply = await call(path, input)
    console.log(JSON.stringify(reply))
    if (reply.error) process.exitCode = 1
  } catch {
    // Network errors may include a private path. Never print the input or exception.
    console.error(problem)
    process.exitCode = 1
  }
}

await main(process.argv.slice(2))
