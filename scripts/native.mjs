// Rebuild the two helpers shipped with the Windows download.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use Windows x64 for the native helpers.')
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)))
process.chdir(root)
const target = path.join(root, '.tmp', 'strip-target')
const flags = [
  '-C',
  'target-feature=+crt-static',
  '--remap-path-prefix=' + (process.env.CARGO_HOME || path.join(os.homedir(), '.cargo')) + '=/cargo',
  '--remap-path-prefix=' + root + '=/evani-live',
  '--remap-path-prefix=' + os.homedir() + '=/user',
]
const env = { ...process.env, CARGO_TARGET_DIR: target, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') }
const options = { env, windowsHide: true, stdio: 'inherit' }
const args = ['--locked', '--manifest-path', 'native/strip/Cargo.toml', '--release', '--jobs', '3']
execFileSync('cargo', ['test', ...args], options)
execFileSync('cargo', ['build', ...args], options)
const binary = fs.readFileSync(path.join(target, 'release', 'evani-strip.exe'))
for (const p of [os.homedir(), root]) {
  if (binary.includes(p) || binary.includes(Buffer.from(p, 'utf16le'))) throw Error('Local path in display helper.')
}
execFileSync(process.execPath, ['android/phonecam/build.mjs'], options)
fs.writeFileSync('plugins/evani-live/assets/evani-strip.exe', binary)
console.log('Native helpers built.')
