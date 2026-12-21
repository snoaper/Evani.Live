// Package only the marketplace, plugin, documentation and two installation scripts.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const plugin = 'plugins/evani-live'
const output = 'release/Evani-Live-Codex-win-x64.zip'
const files = [
  '.agents/plugins/marketplace.json',
  'README.md',
  'LICENSE',
  'docs/studio.png',
  'scripts/install.mjs',
  'scripts/verify-codex.mjs',
  ...[
    '.codex-plugin/plugin.json',
    '.mcp.json',
    'skills/evani-live/SKILL.md',
    'assets/icon.png',
    'assets/evani-strip.exe',
    'assets/evani-phonecam.jar',
    'assets/evani-phonecam.json',
    'dist/desktop.cjs',
    'dist/camera',
    'dist/index.html',
    'dist/linkLane.cjs',
    'dist/roomService.cjs',
    'dist/live-music-tap.js',
    'dist/preload.cjs',
    'dist/server.cjs',
    'dist/studio.css',
    'dist/studio.js',
    'dist/tools.json',
    'LICENSE',
    'LICENSE-scrcpy',
    'BUNDLED-LICENSES.txt',
    'NATIVE-LICENSES.txt',
    'THIRD_PARTY_NOTICES.md',
    'README.md',
    'runtime',
  ].map((p) => plugin + '/' + p),
]
for (const name of [...files, plugin + '/runtime/electron.exe']) {
  if (!fs.existsSync(name)) throw Error('Missing ' + name + '. Run npm run build:full first.')
}
const jar = fs.readFileSync(plugin + '/assets/evani-phonecam.jar')
const expected = JSON.parse(fs.readFileSync(plugin + '/assets/evani-phonecam.json', 'utf8')).sha256
if (createHash('sha256').update(jar).digest('hex') !== expected) throw Error('Phone camera helper hash mismatch')
fs.mkdirSync('release', { recursive: true })
execFileSync('tar.exe', ['-a', '-cf', output, ...files], { windowsHide: true, stdio: 'inherit' })
const digest = createHash('sha256')
for await (const chunk of fs.createReadStream(output)) digest.update(chunk)
fs.writeFileSync('release/SHA256SUMS.txt', digest.digest('hex') + '  Evani-Live-Codex-win-x64.zip\n')
console.log('Packaged ' + output)
