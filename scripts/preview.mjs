import { build } from 'esbuild'
import { buildCamera } from './build-camera.mjs'
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { release } from 'node:os'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const dynamic = process.argv.includes('--dynamic')
const local = process.argv.includes('--local')
const file = dynamic ? '.tmp/Evani-Dynamic-Demo.html' : local ? '.tmp/Evani-Studio.html' : '.tmp/Evani-Live.html'
const { outputFiles } = await build({
  entryPoints: [dynamic ? 'preview/dynamic.tsx' : local ? 'preview/local.tsx' : 'preview/demo.tsx'],
  bundle: true,
  jsx: 'automatic',
  minify: true,
  write: false,
  outfile: 'demo.js',
  loader: { '.png': 'dataurl' },
})
const read = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
mkdirSync('.tmp', { recursive: true })
if (local) await buildCamera('.tmp')
writeFileSync(
  file,
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'${local ? " 'self' 'wasm-unsafe-eval'" : ''}; style-src 'unsafe-inline'; img-src data: blob:; ${local ? "frame-src 'self'; " : ''}media-src ${local ? "'self' " : ''}blob: mediastream:; connect-src ${local ? "'self'" : "'none'"}"><title>Evani Live · ${dynamic ? 'Dynamic demo' : local ? 'Local studio' : 'Offline preview'}</title><style>${read('.css')}</style><div id="root"></div><script>${read('.js')}</script></html>`,
)
console.log('Built ' + file)

// Keep the helper stable between UI/bridge builds. Keychain access belongs
// to this executable, and credentials only travel over its private pipes.
if (local && process.platform === 'darwin') {
  const source = 'preview/YouTubeKeychain.swift'
  for (const service of ['youtube', 'openai']) {
    const path = '.tmp/evani-' + service + '-keychain'
    if ((statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= statSync(source).mtimeMs) continue
    const flags = service === 'openai' ? ['-D', 'OPENAI_KEY'] : []
    const result = spawnSync(
      'xcrun',
      ['swiftc', ...flags, '-parse-as-library', '-O', '-framework', 'Security', source, '-o', path],
      { timeout: 60_000 },
    )
    if (result.status !== 0) {
      rmSync(path, { force: true })
      console.warn('Keychain helper unavailable for ' + service + '.')
    } else {
      chmodSync(path, 0o700)
      console.log('Built ' + path)
    }
  }
}

// On supported Macs build an optional Apple Intelligence writer. The pure
// TypeScript path needs no toolchain, downloads, sign-in or model.
if (local && process.platform === 'darwin' && process.arch === 'arm64' && Number(release().split('.')[0]) >= 25) {
  const path = '.tmp/evani-seo'
  const source = 'preview/SearchCopy.swift'
  if ((statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < statSync(source).mtimeMs) {
    const result = spawnSync(
      'xcrun',
      ['swiftc', '-parse-as-library', '-O', '-target', 'arm64-apple-macos26.0', source, '-o', path],
      { timeout: 60_000 },
    )
    if (result.status !== 0) {
      rmSync(path, { force: true })
      console.warn('Apple Foundation Models unavailable. Auto SEO will use the bundled text formatter.')
    } else console.log('Built ' + path)
  }
}

if (local)
  await build({ entryPoints: ['preview/serve.ts'], bundle: true, platform: 'node', outfile: '.tmp/evani-server.cjs' })
