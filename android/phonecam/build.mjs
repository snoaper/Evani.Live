// Build the Android 12+ phone camera helper with the installed JDK and Android SDK.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true })
const WORK = fs.mkdtempSync(path.join(ROOT, '.tmp', 'phonecam-'))
const OUT = path.join(ROOT, 'plugins', 'evani-live', 'assets')
const VERSION = 1 // raise with every change to src/: the PC copies the jar again when it differs
const MIN_SDK = 31 // Android 12: Camera2 sessions with SessionConfiguration, AttributionSource
const win = process.platform === 'win32'

function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) {
    console.error(`${path.basename(cmd)} failed:\n${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`)
    process.exit(1)
  }
  return r.stdout
}

const sdk = [
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
].find((d) => d && fs.existsSync(d))
if (!sdk) throw new Error('No Android SDK (set ANDROID_HOME)')
const byVersion = (a, b) => b.localeCompare(a, undefined, { numeric: true })
const d8Name = win ? 'd8.bat' : 'd8'
const buildTools = fs
  .readdirSync(path.join(sdk, 'build-tools'))
  .sort(byVersion)
  .map((v) => path.join(sdk, 'build-tools', v))
  .find((d) => fs.existsSync(path.join(d, d8Name)))
if (!buildTools) throw new Error('No Android build-tools with d8')
const platform = fs
  .readdirSync(path.join(sdk, 'platforms'))
  .sort(byVersion)
  .map((p) => path.join(sdk, 'platforms', p, 'android.jar'))
  .find((f) => fs.existsSync(f))
if (!platform) throw new Error('No Android platform (android.jar)')
const jdkBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : ''
const jdk = (n) =>
  jdkBin && fs.existsSync(path.join(jdkBin, `${n}${win ? '.exe' : ''}`)) ? path.join(jdkBin, `${n}${win ? '.exe' : ''}`) : n

const classes = path.join(WORK, 'classes')
const dex = path.join(WORK, 'dex')
fs.mkdirSync(classes, { recursive: true })
fs.mkdirSync(dex, { recursive: true })

const srcDir = path.join(HERE, 'src')
const sources = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.java')) sources.push(p)
  }
}
walk(srcDir)
console.log(`${sources.length} sources, build-tools ${path.basename(buildTools)}, ${path.basename(path.dirname(platform))}`)

run(jdk('javac'), [
  '-source',
  '8',
  '-target',
  '8',
  '-Xlint:-options',
  '-encoding',
  'UTF-8',
  '-bootclasspath',
  [platform, path.join(buildTools, 'core-lambda-stubs.jar')].join(path.delimiter),
  '-d',
  classes,
  ...sources,
])
const classFiles = []
const walkC = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walkC(p)
    else if (e.name.endsWith('.class')) classFiles.push(p)
  }
}
walkC(classes)
run(jdk('java'), [
  '-cp',
  path.join(buildTools, 'lib', 'd8.jar'),
  'com.android.tools.r8.D8',
  '--release',
  '--min-api',
  String(MIN_SDK),
  '--lib',
  platform,
  '--output',
  dex,
  ...classFiles,
])

fs.mkdirSync(OUT, { recursive: true })
const jar = path.join(OUT, 'evani-phonecam.jar')

// A dex jar is a zip holding classes.dex; the JDK's jar tool makes it (no manifest needed).
run(jdk('jar'), ['--create', '--no-manifest', '--date=2026-01-01T00:00:00Z', '--file', jar, '-C', dex, 'classes.dex'])
const bytes = fs.readFileSync(jar)
const info = {
  version: VERSION,
  minSdk: MIN_SDK,
  size: bytes.length,
  sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
}
fs.writeFileSync(path.join(OUT, 'evani-phonecam.json'), `${JSON.stringify(info, null, 2)}\n`)
console.log(`Built ${path.relative(ROOT, jar)} (${bytes.length} bytes)`)
