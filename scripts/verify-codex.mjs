import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const host = spawn('codex', ['app-server', '--stdio'], { cwd: root, windowsHide: true, stdio: 'pipe' })
const lines = createInterface({ input: host.stdout })
host.stderr.on('data', (s) => {
  for (const l of String(s).split('\n'))
    if (l.includes('evani_live') || l.includes('evani-live')) console.error(l.slice(-400))
})
let seq = 0
const waiting = new Map()
lines.on('line', (line) => {
  const msg = JSON.parse(line)
  if (waiting.has(msg.id)) {
    waiting.get(msg.id)(msg)
    waiting.delete(msg.id)
  }
})
function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timeout = setTimeout(() => reject(Error(method + ' timed out')), 35000)
    waiting.set(id, (result) => {
      clearTimeout(timeout)
      if (result.error) reject(Error(JSON.stringify(result.error)))
      else resolve(result.result)
    })
    host.stdin.write(JSON.stringify({ method, id, params }) + '\n')
  })
}
try {
  await call('initialize', {
    clientInfo: { name: 'evani_live_check', title: 'Evani Live installation check', version: '1.3.0' },
    capabilities: { experimentalApi: true },
  })
  host.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
  const { plugin } = await call('plugin/read', {
    marketplacePath: path.resolve(root, '.agents/plugins/marketplace.json'),
    pluginName: 'evani-live',
  })
  console.log(
    'Codex plugin',
    plugin.summary.name,
    plugin.skills.map((s) => s.name),
    plugin.mcpServers,
  )
  assert.ok(plugin.skills.some((s) => s.name.split(':').pop() === 'evani-live'))
  assert.ok(plugin.mcpServers.includes('evani_live'))
  const { composerIcon, logo, logoDark } = plugin.summary.interface
  assert.ok(composerIcon && logo && logoDark)
  assert.equal(composerIcon, logo)
  assert.equal(logoDark, logo)
  console.log('Composer and light/dark logos', logo)
  const status = await call('mcpServerStatus/list', { serverName: 'evani_live' })
  const result = status.data.find((s) => s.name === 'evani_live')
  console.log('Codex MCP', result?.name, result?.pluginId, result?.toolsError, Object.keys(result?.tools ?? {}))
  assert.ok(result?.tools?.live_open && result?.tools?.live_status)
  assert.ok(result.tools.live_connect_google && result.tools.live_google_status)
  assert.ok(result.tools.live_inspect && result.tools.live_mixer && result.tools.live_youtube && result.tools.live_deck_press)
  assert.ok(result.tools.live_control)
  assert.equal(Object.keys(result.tools).length, 47)
} finally {
  host.stdin.end()
  const timer = setTimeout(() => host.kill(), 3000)
  host.once('close', () => clearTimeout(timer))
}
