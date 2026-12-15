// Run from the repository root. A temporary, muted test studio uses only test bars.
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const plugin = path.resolve(process.env.EVANI_TEST_PLUGIN || 'plugins/evani-live')
const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.evani_live
const version = JSON.parse(fs.readFileSync(path.join(plugin, '.codex-plugin/plugin.json'), 'utf8')).version
const tmp = path.resolve('.tmp')
fs.mkdirSync(tmp, { recursive: true })
const dir = fs.mkdtempSync(path.join(tmp, 'latency-'))
const folder = path.join(dir, 'Test project')
fs.mkdirSync(folder)
const env = {
  ...process.env,
  VIBEDECK_HEADLESS: '1',
  EVANI_LIVE_TEST_DIR: dir,
  EVANI_LIVE_UI_TEST: '0',
  EVANI_LIVE_FFMPEG: path.join(dir, 'disabled.exe'),
}
const client = new Client({ name: 'studio-latency', version: '1.0' })
const n = 100
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args })
  if (r.isError) throw Error(name + ' ' + r.content[0].text.slice(0, 200))
  return r.content[0].text
}
const round = (x) => Number(x.toFixed(2))
async function measure(label, fn) {
  const samples = []
  for (let i = 0; i < n + 10; i++) {
    const start = performance.now()
    await fn(i)
    const elapsed = performance.now() - start
    if (i >= 10) samples.push(elapsed)
  }
  samples.sort((a, b) => a - b)
  const pct = (q) => round(samples[Math.ceil(n * q) - 1])
  console.log(label, { median: pct(0.5), p95: pct(0.95), p99: pct(0.99) })
}
const chain = (i) => [
  { tool: 'live_scene', args: { op: 'pick', id: i % 2 ? 'screen-only' : 'main' } },
  { tool: 'live_set_options', args: { mic: !!(i % 2) } },
  { tool: 'live_mixer', args: { desktop: { volume: i % 2 ? 0.5 : 0.8 } } },
]
let open = false
try {
  const t = performance.now()
  await client.connect(new StdioClientTransport({ command: manifest.command, args: manifest.args, cwd: plugin, env }))
  const { tools } = await client.listTools()
  const start = performance.now()
  await call('live_open', { folder })
  open = true
  console.log({ version, n, unit: 'ms', mcpStart: round(start - t), windowOpen: round(performance.now() - start) })
  await call('live_set_source', { id: 'test:bars' })
  await call('live_scene', { op: 'standard' })
  await call('live_set_options', { privacy: 'private', desktopAudio: false, mic: false })
  await wait(500)
  await measure('studio read', () => call('live_studio'))
  await measure('mic change', (i) => call('live_set_options', { mic: !!(i % 2) }))
  await measure('scene switch', (i) => call('live_scene', chain(i)[0].args))
  await measure('3 changes + read, separate', async (i) => {
    for (const a of chain(i)) await call(a.tool, a.args)
    const result = JSON.parse(await call('live_studio'))
    assert.equal(result.mic, !!(i % 2))
    assert.equal(result.sceneId, chain(i)[0].args.id)
  })
  if (tools.some((t) => t.name === 'live_control')) {
    await measure('quick read', () => call('live_control'))
    await measure('3 changes + read, grouped', async (i) => {
      const { state } = JSON.parse(await call('live_control', { steps: chain(i) }))
      assert.equal(state.mic, !!(i % 2))
      assert.equal(state.sceneId, chain(i)[0].args.id)
      assert.equal(state.desktopVolume, chain(i)[2].args.desktop.volume)
    })
  }
} finally {
  if (open) await call('live_window', { page: 'close' }).catch(() => {})
  await client.close()
}
