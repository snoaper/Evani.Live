import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { buildCamera } from './build-camera.mjs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const plugin = 'plugins/evani-live',
  out = plugin + '/dist'
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('This build targets Windows x64.')
const runtime = plugin + '/runtime'
const require = createRequire(import.meta.url)
const version = require('electron/package.json').version
const installed = fs.existsSync(runtime + '/version') && fs.readFileSync(runtime + '/version', 'utf8').trim()
if (!fs.existsSync(runtime + '/electron.exe') || installed !== version) {
  // The Electron package installs its platform runtime when it is first required.
  const exe = require('electron')
  if (path.basename(exe) !== 'electron.exe') throw Error('Expected the Windows Electron distribution.')
  fs.cpSync(path.dirname(exe), runtime, { recursive: true })
}
fs.mkdirSync(out, { recursive: true })
function loadText() {
  return {
    name: 'text',
    setup(b) {
      // esbuild prints custom namespace paths in the bundle. Keep the public
      // artifact independent of the absolute path to the checkout.
      b.onResolve({ filter: /\?raw$/ }, (a) => ({
        path: path.relative(process.cwd(), path.resolve(a.resolveDir, a.path.slice(0, -4))).replaceAll('\\', '/'),
        namespace: 'raw',
      }))
      b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }))
    },
  }
}
const opts = {
  bundle: true,
  target: 'es2023',
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [loadText()],
}
await build({
  ...opts,
  entryPoints: { desktop: 'src/main/desktop.ts', server: 'src/server.ts', preload: 'src/preload.ts', roomService: 'src/roomService.ts' },
  platform: 'node',
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  format: 'cjs',
  outdir: out,
  outExtension: { '.js': '.cjs' },
})
await build({ ...opts, entryPoints: ['src/main/linkLane.ts'], platform: 'node', outfile: out + '/linkLane.cjs' })
await build({
  ...opts,
  entryPoints: ['src/renderer/src/start.tsx'],
  jsx: 'automatic',
  minify: true,
  platform: 'browser',
  outfile: out + '/studio.js',
})
fs.copyFileSync('src/renderer/index.html', out + '/index.html')
await buildCamera(out)
fs.copyFileSync('src/renderer/public/live-music-tap.js', out + '/live-music-tap.js')
await build({
  ...opts,
  entryPoints: ['src/main/catalog.ts'],
  platform: 'node',
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  outfile: '.tmp/catalog.cjs',
})
const { catalog: tools } = require('../.tmp/catalog.cjs')
if (!tools.some((t) => t.name === 'live_status') || new Set(tools.map((t) => t.name)).size !== tools.length)
  throw Error('Invalid tool catalog')
fs.writeFileSync(out + '/tools.json', JSON.stringify(tools, null, 2))
console.log('Built Evani Live with ' + (tools.length + 1) + ' MCP tools.')
