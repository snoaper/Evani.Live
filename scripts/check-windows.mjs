// Device-free checks for Windows x64. No channel, OpenAI key or running studio required.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Run these checks on Windows x64.')
const options = { stdio: 'inherit', windowsHide: true }
const suites = readdirSync('test')
  .filter(name => /^(windows-|planner-|producer-|codex-thumbnails|thumbnail-voice).*\.test\.mjs$/.test(name))
  .map(name => 'test/' + name)
if (suites.length < 10) throw Error('Missing Windows studio test files.')
execFileSync(process.execPath, ['--test', '--test-concurrency=2', ...suites], options)
execFileSync('cargo', ['test', '--locked', '--manifest-path', 'native/strip/Cargo.toml'], options)
execFileSync(process.execPath, ['scripts/pack-studio-update.mjs'], options)
