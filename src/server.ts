import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { userData, testing, readEndpoint, pipePrefix } from './paths'

const plugin = path.resolve(__dirname, '..')
const tools = [
  {
    name: 'live_open',
    description:
      'Open or reconnect to Evani Live on Windows for the current project. Supply its absolute local folder. Opening never starts a broadcast.',
    inputSchema: {
      type: 'object',
      properties: { folder: { type: 'string', minLength: 1 } },
      required: ['folder'],
      additionalProperties: false,
    },
  },
  ...JSON.parse(fs.readFileSync(path.join(__dirname, 'tools.json'), 'utf8')),
]
let connection: string | undefined
function invoke(address: { id: string; token: string }, message: object): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePrefix + address.id)
    socket.setEncoding('utf8')
    socket.setTimeout(85000, () => socket.destroy(Error('Studio did not answer in time.')))
    socket.on('error', reject)
    socket.on('connect', () => socket.write(JSON.stringify({ ...message, token: address.token }) + '\n'))
    let data = ''
    socket.on('data', (part) => {
      data += part
      if (data.length > 2000000) socket.destroy(Error('Studio response too large.'))
    })
    socket.on('end', () => {
      try {
        resolve(JSON.parse(data))
      } catch {
        reject(Error('The studio closed before answering.'))
      }
    })
  })
}
async function open(folder: unknown) {
  if (process.platform !== 'win32') throw Error('Evani Live requires Windows.')
  if (typeof folder !== 'string' || !/^[a-z]:[\\/]/i.test(folder) || !fs.statSync(folder).isDirectory())
    throw Error('Supply an existing local project folder, including its drive letter.')
  const dir = fs.realpathSync.native(folder)
  const attach = async (address: NonNullable<ReturnType<typeof readEndpoint>>) => {
    const result = await invoke(address, { name: 'live_open', folder: dir })
    if (!result.isError) connection = address.id
    return result
  }
  connection = undefined
  const old = readEndpoint()
  if (old) {
    try {
      return await attach(old)
    } catch (e: any) {
      if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e
    }
  }
  const exe = path.join(plugin, 'runtime', 'electron.exe')
  const env: NodeJS.ProcessEnv = { ...process.env, EVANI_LIVE_PROJECT: dir }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const child = spawn(
    exe,
    [path.join(__dirname, 'desktop.cjs'), '--user-data-dir=' + userData, ...(testing ? ['--mute-audio'] : [])],
    { detached: true, windowsHide: true, stdio: 'ignore', env, cwd: plugin },
  )
  let error: Error | undefined
  child.on('error', (e) => {
    error = e
  })
  child.unref()
  for (let i = 0; i < 450; i++) {
    await wait(100)
    if (error) throw error
    const address = readEndpoint()
    if (address && address.id !== old?.id) return await attach(address)
    if (child.exitCode) break
  }
  throw Error('Could not start Evani Live. Check the runtime and startup-error.txt in ' + userData)
}
const server = new Server({ name: 'evani-live', version: '1.1.0' }, { capabilities: { tools: {}, resources: {} } })
const guide = { uri: 'evani-live://studio/guide', name: 'Evani Live setup and rehearsal', mimeType: 'text/markdown' }
server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [guide] }))
server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: [] }))
server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
  if (params.uri !== guide.uri) throw Error('Unknown resource')
  return {
    contents: [{ uri: guide.uri, mimeType: guide.mimeType, text: fs.readFileSync(path.join(plugin, 'README.md'), 'utf8') }],
  }
})
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }) => {
  try {
    if (!tools.some((t) => t.name === name)) throw Error('Unknown Evani Live tool.')
    if (name === 'live_open') return await open(args.folder)
    const address = readEndpoint()
    if (!connection || address?.id !== connection)
      throw Error('Call live_open with this project folder before using studio controls.')
    const result = await invoke(address, { name, args })
    if (name.startsWith('live_google_') || name === 'live_connect_google') {
      if (result.isError && result.content?.[0]?.text === 'Unknown studio tool.')
        throw Error('An older Evani Live window is open. When you are offline, close it and ask Codex to open Evani Live again.')
    }
    return result
  } catch (e: any) {
    return { isError: true, content: [{ type: 'text', text: String(e.message).slice(0, 600) }] }
  }
})
server.connect(new StdioServerTransport()).catch(() => {
  process.exitCode = 1
})
