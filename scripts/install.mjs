import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const marketplace = 'evani-live-local'
const plugin = path.join(root, 'plugins', 'evani-live')
const run = (...args) => execFileSync('codex', args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim()
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('This package requires Windows x64.')
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 12)) throw Error('Install Node.js 22.12 or later.')
for (const file of ['runtime/electron.exe', 'dist/desktop.cjs', 'dist/server.cjs', 'dist/tools.json']) {
  if (!fs.existsSync(path.join(plugin, file)))
    throw Error('Missing ' + file + '. Build the plugin before installing from source.')
}
const locations = run('plugin', 'marketplace', 'list')
const line = locations.split(/\r?\n/).find((l) => l.trim().startsWith(marketplace + ' '))
if (line) {
  const existing = line.trim().slice(marketplace.length).trim()
  if (path.resolve(existing).toLowerCase() !== path.resolve(root).toLowerCase())
    throw Error('Evani Live is already registered at ' + existing + '. Install updates from that folder.')
} else {
  console.log(run('plugin', 'marketplace', 'add', path.resolve(root)))
}
console.log(run('plugin', 'add', 'evani-live@' + marketplace))
const { installed } = JSON.parse(run('plugin', 'list', '--marketplace', marketplace, '--json'))
if (!installed.some((p) => p.name === 'evani-live' && p.enabled)) throw Error('Codex did not enable Evani Live.')
console.log('Evani Live is enabled. In a new chat, ask Codex to open Evani Live for this project.')
