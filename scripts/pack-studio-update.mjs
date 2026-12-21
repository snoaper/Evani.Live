// node scripts/pack-studio-update.mjs [output.zip]
// Rebuild the desktop JS for use with an existing official Windows 1.4.1 release.
// Safe on Mac. Never imports electron, runs a native helper or contacts a service.
import { build } from 'esbuild'
import { buildCamera } from './build-camera.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
delete process.env.EVANI_OPENAI_API_KEY
delete process.env.OPENAI_API_KEY
const target = path.resolve(process.argv[2] || 'release/Evani-Live-Studio-Windows-Update.zip')
if (path.extname(target) !== '.zip') throw Error('Expected an output ZIP path.')
fs.mkdirSync('.tmp', { recursive: true })
const work = fs.mkdtempSync(path.resolve('.tmp/studio-package-'))
const stage = path.join(work, 'payload')
const dist = path.join(stage, 'dist')
const desktopFiles = [
  'desktop.cjs',
  'index.html',
  'linkLane.cjs',
  'live-music-tap.js',
  'preload.cjs',
  'roomService.cjs',
  'server.cjs',
  'studio.css',
  'studio.js',
  'tools.json',
]
const cameraFiles = [
  'LICENSE',
  'NOTICE',
  'camera-preload.cjs',
  'camera.html',
  'camera.js',
  'selfie_segmenter.tflite',
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
]
const files = [...desktopFiles, ...cameraFiles.map((name) => 'camera/' + name)]
const digest = (value) => createHash('sha256').update(value).digest('hex')
const rawText = {
  name: 'text',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (a) => ({
      path: path.relative(process.cwd(), path.resolve(a.resolveDir, a.path.slice(0, -4))).replaceAll('\\', '/'),
      namespace: 'raw',
    }))
    b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }))
  },
}
const noElectron = {
  name: 'catalog-only-electron-placeholder',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'placeholder' }))
    b.onLoad({ filter: /.*/, namespace: 'placeholder' }, () => ({
      contents: 'module.exports=Object.freeze({})',
      loader: 'js',
    }))
  },
}
async function bundle() {
  fs.mkdirSync(dist, { recursive: true })
  const opts = {
    bundle: true,
    target: 'es2023',
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [rawText],
  }
  await build({
    ...opts,
    entryPoints: {
      desktop: 'src/main/desktop.ts',
      server: 'src/server.ts',
      preload: 'src/preload.ts',
      roomService: 'src/roomService.ts',
    },
    platform: 'node',
    external: ['electron', 'bufferutil', 'utf-8-validate'],
    format: 'cjs',
    outdir: dist,
    outExtension: { '.js': '.cjs' },
  })
  await build({ ...opts, entryPoints: ['src/main/linkLane.ts'], platform: 'node', outfile: path.join(dist, 'linkLane.cjs') })
  await build({
    ...opts,
    entryPoints: ['src/renderer/src/start.tsx'],
    jsx: 'automatic',
    minify: true,
    platform: 'browser',
    outfile: path.join(dist, 'studio.js'),
  })
  fs.copyFileSync('src/renderer/index.html', path.join(dist, 'index.html'))
  fs.copyFileSync('src/renderer/public/live-music-tap.js', path.join(dist, 'live-music-tap.js'))
  await buildCamera(dist)
  const result = await build({
    ...opts,
    entryPoints: ['src/main/catalog.ts'],
    platform: 'node',
    format: 'cjs',
    external: ['bufferutil', 'utf-8-validate'],
    plugins: [rawText, noElectron],
    outfile: path.join(work, 'catalog.cjs'),
    write: false,
  })
  const code = result.outputFiles[0].text
  assert.ok(!code.includes('require("electron")'), 'Catalog must not load Electron')
  const require = createRequire(import.meta.url)
  const mod = { exports: {} }
  const restricted = (specifier) => {
    if (/^electron(?:\/|$)/.test(specifier)) throw Error('No Electron allowed at packaging time.')
    return require(specifier)
  }
  new Function('module', 'exports', 'require', '__filename', '__dirname', code)(
    mod,
    mod.exports,
    restricted,
    path.join(work, 'catalog.cjs'),
    work,
  )
  const { catalog } = mod.exports
  assert.equal(catalog.length, 46)
  assert.equal(new Set(catalog.map((t) => t.name)).size, 46)
  assert.ok(catalog.some((t) => t.name === 'live_status'))
  fs.writeFileSync(path.join(dist, 'tools.json'), JSON.stringify(catalog, null, 2))
  assert.deepEqual(fs.readdirSync(dist).sort(), [...desktopFiles, 'camera'].sort())
  assert.deepEqual(fs.readdirSync(path.join(dist, 'camera')).sort(), [...cameraFiles].sort())
  const hashes = {}
  for (const name of files) {
    const data = fs.readFileSync(path.join(dist, name))
    if (name.endsWith('.js') || name.endsWith('.cjs')) new Script(data.toString('utf8'), { filename: name })
    if (name.endsWith('.wasm')) {
      assert.ok(WebAssembly.validate(data), 'Invalid camera WebAssembly')
      assert.ok(
        fs.readFileSync(path.join(dist, 'camera/vision_wasm_internal.js'), 'utf8').includes(digest(data)),
        'Camera WASM loader and binary differ',
      )
    }
    hashes[name] = digest(data)
  }
  for (const [name, marker] of [
    ['desktop.cjs', 'gpt-live-1.2'],
    ['desktop.cjs', 'p-agenda'],
    ['desktop.cjs', '/v1/live/sessions'],
    ['preload.cjs', 'live:producerReply'],
    ['studio.js', 'RTCPeerConnection'],
    ['studio.js', 'onProducerCommand'],
    ['desktop.cjs', 'live:verticalOptions'],
    ['desktop.cjs', 'Slave muxer #1 failed'],
    ['desktop.cjs', 'Retrying widescreen only'],
    ['preload.cjs', 'live:verticalOptions'],
    ['studio.js', 'liveVerticalOptions'],
    ['studio.js', 'Wide + custom 9:16'],
    ['studio.js', 'Preview 9:16 off air'],
    ['studio.js', 'Current scene'],
    ['studio.js', 'Manage selected scene'],
    ['studio.js', 'Delete scenes'],
    ['desktop.cjs', 'Delete scenes'],
    ['studio.js', 'YouTube Studio link, watch link or video ID'],
    ['desktop.cjs', 'studio:planVoice'],
    ['preload.cjs', 'studio:planVoice'],
    ['studio.js', 'planVoice'],
    ['studio.js', 'Draft my shows'],
    ['studio.js', 'Camera background'],
    ['desktop.cjs', 'studio:openAIKey'],
    ['desktop.cjs', 'studio:speakingProfile'],
    ['desktop.cjs', 'studio:lineup'],
    ['desktop.cjs', 'studio:buildLineup'],
    ['studio.js', 'Build lineup'],
    ['studio.js', 'lp-context'],
    ['studio.js', 'lp-panel'],
    ['studio.js', 'scriptExcerpt'],
    ['studio.js', 'Open lineup file'],
    ['desktop.cjs', 'studio:segmentWindow'],
    ['studio.js', 'Save lineup'],
    ['studio.js', 'Save to Planner'],
    ['studio.js', 'Review YouTube schedule'],
    ['desktop.cjs', 'Set up segments'],
    ['studio.js', 'Speak like me'],
    ['desktop.cjs', 'Follow my voice'],
    ['desktop.cjs', 'camera-preload.cjs'],
    ['camera/camera.js', 'selfie_segmenter.tflite'],
  ]) {
    assert.ok(fs.readFileSync(path.join(dist, name), 'utf8').includes(marker), 'Missing ' + marker + ' in ' + name)
  }
  return hashes
}

// Copied verbatim into update.mjs. Inputs are the existing install, the
// extracted update directory, and the per-file checksums built into the
// installer. The fixture runs this same transaction on a private file tree.
function update(root, packageDir, hashes, version, restore, rename = fs.renameSync) {
  function check(condition, message) {
    if (!condition) throw Error(message)
  }
  const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false })
  const assertFile = (file) => check(stat(file)?.isFile(), 'Missing or unexpected file: ' + file)
  const assertDir = (file) => check(stat(file)?.isDirectory(), 'Missing or unexpected directory: ' + file)
  const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
  const plugin = path.join(root, 'plugins/evani-live')
  const manifest = path.join(plugin, '.codex-plugin/plugin.json')
  const dst = path.join(plugin, 'dist')
  // Keep the original backup name so an earlier Producer upgrade can roll
  // all the way back in a single step without a second copy of the release.
  const backup = path.join(root, 'Evani-1.4.1-before-Producer')
  const original = path.join(backup, 'dist')
  const savedManifest = path.join(backup, 'plugin.json')
  const savedHashes = path.join(backup, 'SHA256.json')
  for (const name of [
    'plugins',
    'plugins/evani-live',
    'plugins/evani-live/.codex-plugin',
    'plugins/evani-live/dist',
    'plugins/evani-live/runtime',
    'plugins/evani-live/assets',
  ]) {
    assertDir(path.join(root, name))
  }
  for (const file of ['scripts/install.mjs', 'scripts/verify-codex.mjs', '.agents/plugins/marketplace.json'])
    assertFile(path.join(root, file))
  for (const file of ['runtime/electron.exe', 'runtime/version', 'assets/evani-strip.exe', 'assets/evani-phonecam.jar'])
    assertFile(path.join(plugin, file))
  assertFile(manifest)
  check(
    fs.readFileSync(path.join(plugin, 'runtime/version'), 'utf8').trim().replace(/^v/, '') === '44.5.1',
    'Expected the official Electron 44.5.1 runtime.',
  )
  const current = json(manifest)
  check(current.name === 'evani-live', 'Expected an Evani Live installation.')
  const release = current.version === '1.4.1'
  const preview = /^1\.4\.2-(?:producer|studio)\.a[a-f0-9]{12}$/.test(current.version)
  check(release || preview, 'Expected the official 1.4.1 release, a Producer preview or a Studio preview.')
  check(!restore || !release, 'Already on 1.4.1.')

  // Only install known regular files. 1.4.1 and the Producer preview have
  // no camera subdirectory. A restore deliberately excludes all new files.
  const all = Object.keys(hashes)
  const base = all.filter((name) => !name.includes('/'))
  function verify(folder, names, expected) {
    assertDir(folder)
    if (names.length > base.length) assertDir(path.join(folder, 'camera'))
    const actual = {}
    for (const name of names) {
      const file = path.join(folder, name)
      assertFile(file)
      actual[name] = sha(file)
      if (expected) check(actual[name] === expected[name], 'Checksum mismatch in ' + name)
    }
    return actual
  }
  const first = release && !stat(backup)
  let originals
  if (!first) {
    assertDir(backup)
    assertFile(savedManifest)
    const saved = json(savedManifest)
    check(saved.version === '1.4.1' && saved.name === 'evani-live', 'Invalid 1.4.1 backup.')
    // A previous Producer installer did not store this checksum file.
    if (stat(savedHashes)) {
      assertFile(savedHashes)
      const recorded = json(savedHashes)
      check(recorded.manifest === sha(savedManifest) && recorded.files, 'Invalid backed-up plugin manifest.')
      originals = verify(original, base, recorded.files)
    } else originals = verify(original, base)
  }
  const installed = verify(dst, base)
  if (current.version === version && !restore) {
    verify(dst, all, hashes)
    return 'This Studio build is already installed.'
  }
  const source = restore ? original : path.join(packageDir, 'dist')
  const names = restore ? base : all
  const expected = restore ? originals : hashes
  verify(source, names, expected)
  const incoming = fs.mkdtempSync(path.join(root, '.prepare-evani-'))
  const prepared = path.join(incoming, 'dist')
  const next = path.join(incoming, 'plugin.json')
  let previous
  const moves = []
  function move(a, b) {
    rename(a, b)
    moves.push([a, b])
  }
  try {
    for (const name of names) {
      const file = path.join(prepared, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.copyFileSync(path.join(source, name), file)
    }
    verify(prepared, names, expected)
    if (restore) fs.copyFileSync(savedManifest, next)
    else fs.writeFileSync(next, JSON.stringify({ ...current, version }, null, 2) + '\n')
    const manifestHash = sha(next)
    if (first) {
      fs.mkdirSync(backup)
      previous = backup
      fs.writeFileSync(savedHashes, JSON.stringify({ manifest: sha(manifest), files: installed }, null, 2) + '\n')
    } else previous = fs.mkdtempSync(path.join(root, 'Evani-Studio-previous-'))
    move(dst, path.join(previous, 'dist'))
    move(manifest, path.join(previous, 'plugin.json'))
    move(prepared, dst)
    move(next, manifest)
    verify(dst, names, expected)
    check(sha(manifest) === manifestHash, 'Plugin manifest did not install correctly.')
  } catch (error) {
    // All renames stay on the installation volume. If Windows has locked
    // a file and rollback itself fails, never delete either recovery folder.
    try {
      for (const [a, b] of moves.reverse()) fs.renameSync(b, a)
    } catch {
      throw Error('Update interrupted. Keep ' + previous + ' and ' + incoming + ' for manual recovery. ' + error.message)
    }
    if (previous) {
      if (first) fs.rmSync(savedHashes, { force: true })
      fs.rmdirSync(previous)
    }
    fs.rmSync(incoming, { force: true, recursive: true })
    throw error
  }
  fs.rmdirSync(incoming)
  return (restore ? 'Restored 1.4.1.' : 'Installed ' + version + '.') + ' Previous files saved in ' + previous
}

function installer(hashes, version) {
  return [
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    "import { fileURLToPath } from 'node:url'",
    "import { createHash } from 'node:crypto'",
    update.toString(),
    'const hashes=' + JSON.stringify(hashes, null, 2),
    'const version=' + JSON.stringify(version),
    'try {',
    "  const [major,minor]=process.versions.node.split('.').map(Number)",
    "  if(process.platform!=='win32' || process.arch!=='x64' || major<22 || (major===22 && minor<12)) throw Error('Use Windows x64 with Node 22.12 or newer.')",
    '  const args=process.argv.slice(2)',
    "  if(!args[0] || !path.isAbsolute(args[0]) || args.length>2 || (args[1] && args[1]!=='--restore')) throw Error('Supply the absolute path to the existing Evani Live folder and optional --restore.')",
    '  const root=fs.realpathSync(args[0])',
    '  if(process.env.APPDATA){',
    "    const flag=fs.statSync(path.join(process.env.APPDATA,'Evani Live Codex','live-stream.json'),{throwIfNoEntry:false})",
    "    if(flag && Math.abs(Date.now()-flag.mtimeMs)<35000) throw Error('An active broadcast was detected. Wait until it has ended.')",
    '  }',
    "  console.log(update(root,path.dirname(fileURLToPath(import.meta.url)),hashes,version,args[1]==='--restore'))",
    "  console.log('From your original Evani Live folder run node scripts/install.mjs and then node scripts/verify-codex.mjs.')",
    '} catch(error) { console.error(error.message); process.exitCode=1 }',
    '',
  ].join('\r\n')
}

function fixture(hashes, version) {
  const root = path.join(work, 'existing')
  const base = path.join(root, 'plugins/evani-live')
  const data = (file) => path.join(base, file)
  const write = (file, value = 'fixture') => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value)
  }
  const backup = path.join(root, 'Evani-1.4.1-before-Producer')
  const manifest = data('.codex-plugin/plugin.json')
  const current = () => JSON.parse(fs.readFileSync(manifest, 'utf8')).version
  const label = (version) => JSON.stringify({ name: 'evani-live', version })
  const launch = (restore = false) => update(root, stage, hashes, version, restore)
  for (const name of ['scripts/install.mjs', 'scripts/verify-codex.mjs', '.agents/plugins/marketplace.json'])
    write(path.join(root, name))
  for (const name of ['assets/evani-strip.exe', 'assets/evani-phonecam.jar', 'runtime/electron.exe']) write(data(name))
  write(data('runtime/version'), '44.5.1')
  write(manifest, label('1.4.1'))
  for (const name of desktopFiles) write(data('dist/' + name))
  const assertOriginal = () => {
    for (const name of desktopFiles) assert.equal(fs.readFileSync(data('dist/' + name), 'utf8'), 'fixture')
    assert.equal(current(), '1.4.1')
    assert.equal(fs.existsSync(data('dist/camera')), false)
    assert.equal(fs.readFileSync(data('assets/evani-strip.exe'), 'utf8'), 'fixture')
  }
  assert.throws(
    () => update(root, stage, { ...hashes, 'camera/vision_wasm_internal.wasm': 'bad' }, version, false),
    /Checksum mismatch/,
  )
  assertOriginal()
  let moves = 0
  assert.throws(
    () =>
      update(root, stage, hashes, version, false, (from, to) => {
        if (++moves === 4) throw Error('Simulated locked manifest')
        fs.renameSync(from, to)
      }),
    /Simulated locked manifest/,
  )
  assertOriginal()
  assert(!fs.existsSync(backup))
  assert.match(launch(), /Installed/)
  assert.equal(current(), version)
  assert.match(launch(), /already installed/)
  const previous = version === '1.4.2-studio.a000000000000' ? '1.4.2-studio.a111111111111' : '1.4.2-studio.a000000000000'
  write(manifest, label(previous))
  assert.match(launch(), /Installed/)
  assert.equal(current(), version)
  const saved = path.join(backup, 'dist/studio.js')
  write(saved, 'damaged')
  assert.throws(() => launch(true), /Checksum mismatch/)
  assert.equal(current(), version)
  write(saved)
  assert.match(launch(true), /Restored/)
  assertOriginal()
  // Simulate the old Producer package which includes neither a camera
  // directory nor original checksums, and preserve its base backup.
  fs.unlinkSync(path.join(backup, 'SHA256.json'))
  write(manifest, label('1.4.2-producer.a1080b8ce874d'))
  write(data('dist/studio.js'), 'old producer')
  assert.match(launch(), /Installed/)
  for (const name of files) assert.equal(digest(fs.readFileSync(data('dist/' + name))), hashes[name])
  assert.match(launch(true), /Restored/)
  assertOriginal()
  assert.match(launch(), /Installed/)
}

function guide(version) {
  return String.raw`EVANI LIVE    /    STUDIO UPDATE FOR WINDOWS
Build ${version}    |    Windows x64

Before you start
Use the original, permanent folder for the official Evani Live v1.4.1 package,
a previous Producer preview or a Studio update. It should contain .agents,
scripts and plugins. Keep your native helpers and Electron runtime there.
Use the same Node.js 22.12+ and Codex CLI as before. This update installs
the desktop bundles and local camera engine. Projects and settings stay put.

Install
1. Wait until your stream ends. Exit Evani Live and the Codex desktop app.
2. Extract this ZIP into a separate folder. Open PowerShell in that new folder.
3. Set $studio below to your original Evani Live folder. If unsure, run
   codex plugin marketplace list and look for evani-live-local.

   $studio = "C:\Your original Evani Live folder"
   node .\update.mjs "$studio"

4. Once the update succeeds, refresh the local plugin and verify its tools.
   Run these commands in the same PowerShell window, one at a time.

   node "$studio\scripts\install.mjs"
   node "$studio\scripts\verify-codex.mjs"

5. Reopen Codex and use a new chat for Evani Live. The verification checks
   the plugin connection. It does not open devices or start a broadcast.

Set up Producer
While off air, open Computer settings and find OpenAI API key. Choose
Add key, paste a project key with GPT-Live-1.2 access and click Save key.
Windows stores an encrypted copy under your account. Use Change key or
Remove to manage it. The saved value stays hidden.

Voice planning and live cues use this key. Agenda and timed reading work
without one. You can also set EVANI_OPENAI_API_KEY or OPENAI_API_KEY in
the environment inherited by Codex and Evani Live. Restart Codex after
changing the environment. Removing a saved key leaves external settings
intact. This ZIP contains no key. Keep keys out of chat and templates.

Plan a show
1. While off air, open Planner and click Producer. Choose Talk to Producer
   to share microphone audio with GPT-Live-1.2. The producer speaks back.
   Allow up to $1 per planning conversation, about 20 minutes.
2. Talk through up to three show ideas. Click Draft my shows. Wait for the
   readback to finish, then choose End conversation.
3. Check each title, suggested time and private agenda. Ambiguous dates stay blank.
   Set Suggested start in your local time zone and click Save draft on each
   show you want to keep. This saves to your calendar locally. Schedule on
   YouTube separately after checking the time, audience and visibility.

Choose from three thumbnails
Sign into the current Codex CLI with ChatGPT on this PC. During the off-air
conversation, say "Make three thumbnails" for a draft or "Make thumbnails for
my next stream" for the next linked YouTube event. Codex uses the title and
your subscription. There is no Images API fallback. Voice remains metered.
Say "Number two" for a draft. Review and save the draft after the call.
For a linked event check its name, channel and start time on screen, then
say "Publish number two" to replace only its thumbnail without going live.

Lineup and rehearsal
Talk to Producer opens below the lineup. Click in the large private
script to edit while you talk. You can switch segments during the call.
Start conversation shares your microphone and the current show with
OpenAI. This includes unsaved edits, timing, scripts, shots, public
links, selected segment, notes and the transcript in the panel.
During a call, Producer follows the selected topic, timing, shot and
short script excerpts. Restart the call for a fresh full copy.
Build lineup ends voice planning and sends the full draft, notes,
conversation and any saved speaking guide to your Codex subscription.
Review the scripts and links, then choose Use lineup. Verify links
before you go live.
Open lineup file loads an Evani JSON proposal locally for review.

While off air, open Project Setup, Planner, then Lineup. Set the title,
description, local date and start time. Add topics, private scripts,
shots and optional HTTPS links. Set Minutes for estimated start times.
Move a segment to move all of its details together.
Rehearse the order. Preview link opens a muted game window. Bring it
forward to test the page. Return to editing and adjust. Choose Save to
Planner for a dated plan or Save lineup for the project default.
Review YouTube schedule opens a separate confirmation before publishing.
For a saved plan choose Load today’s plan in Live Studio. Check sound.

Leave the show window prepared and approve it and each required source
with + Allow in Director. Keep automatic or voice cuts off. In Dynamic
open Agenda, then Set up segments. Choose exact shots and Check setup.
Start checks sources again. Next switches views and moves the script on.
Use window brings the game forward. You play until you choose Next.
Step away leaves audio and picture on while you improvise. Resume goes
back to your segment. Finish ends the guide and keeps the stream live.

Private agenda and producer
Choose Dynamic screen on a display wider than 16:9. Keep the studio, notes
and any browser opened from the agenda outside all captured areas.

Open Agenda on the right. Enter one topic per line. To attach a private
link, enter Camera comparison | https://example.com on a single line.
Save, then click a topic to jump to it or use Done & next. The original
1.4.1 helper accepts about 4 KB per agenda message. If a long update is
unconfirmed, your draft stays open. Shorten it and retry.

Open Templates, enter a name and click Save template. For another show in
this project, select the name and click Use. This replaces the agenda,
restores its links and resets progress. The page stays private. Choose
Update from agenda to replace the saved template.

Choose Producer for local styling or Codex to use the signed-in Codex CLI
and your ChatGPT subscription. Codex receives the channel name, available
logo and banner, title and topics. Links stay out of the design request
and live cues. Choose Open page or say "Okay, agenda today" while Producer
listens. The Windows page stays private. Save HTML includes clickable
links. A link you open can appear in a shared browser.

Use Start in Producer to share live PC microphone audio, recent filtered
chat, the show title and current and next topics with OpenAI. Sharing the
on-air screen is optional. Click Aa above the private prompts to cycle
through 22, 28 and 36 pixels. Pause stops the session. A missing private
display, muted microphone or break temporarily interrupts monitoring.

GPT-Live-1.2 has an estimated $20 per-stream limit. A three-hour active session
is about $9 for audio or $12.60 for audio and screen at the configured rates.
Check your OpenAI project usage for final charges. The desktop counter is
an estimate. Short sessions and reconnects may affect billing.

Director
Director starts Off. Only one PC microphone feeds Producer when the shot
changes. Any approved source can go on air. Check for private material
in every view before allowing a source.

1. Start Producer and open Director. Use + Allow for up to four cameras
   and four screens or windows. Choose your host first as Camera 1.
   A USB phone must already be active as the main camera or camera spot.
   Check the source numbers again after editing the selection.
2. Select Voice only for manual cuts. Video sharing is optional. Say
   "Just me", "Camera two", "Screen one" or "Back to screen" as a separate
   request. "Zoom in on me for a second" takes the host shot for five seconds.
3. If you enable screen sharing while directing, GPT-Live can see approved
   previews even while they are off air. Choose Auto + voice to let Producer
   switch among those sources. Say "Hold shot" to keep voice control and
   stop automatic cuts.

Click Turn director off above the cues to stop all Director cuts. Check
the program picture and choose a scene manually if needed. Click Pause
in Producer to stop listening too.

Speak like me
Open Computer settings, then Speak like me. Write your own guide or ask
Codex to set up your Evani Live speaking profile and review it in Live.
Choose transcripts can analyze up to 16 English TXT, SRT or VTT files on
this PC. Use UTF-8, up to 2 MB per file and 8 MB total. Save profile keeps
your guide and patterns for this Windows account. Reopen Settings to edit.

In Teleprompter, choose Edit script, then Speak like me. Only the draft
and saved profile go to subscription Codex. Check the suggested wording.
Choose Use this draft, then Save script. Keep original discards the rewrite.
For long scripts, rewrite one section at a time (3,800 encoded bytes).

Teleprompter
Open Teleprompter in the private Dynamic panel. Enter one script, choose
Save script and drag the reading marker under your camera. Choose a pace
and press Play. The default is Words per minute at 150. It works offline
and adjusts from 60 to 240.

To use Follow my voice, start Producer separately during a stream. The
reader matches nearby words in the mic transcript locally. Your saved script
stays in the panel. It waits during pauses, mute or a lost connection.
If you skip ahead, read a few words by the marker or switch to timed reading.

Hiding Teleprompter pauses it. Windows remembers the pace, speed and marker
position. Keep a separate copy as closing the Dynamic panel clears the script.

Try Dynamic off air
Open Studio tools and choose Dynamic demo. Open Teleprompter, choose Follow
my voice and click Play, then Simulate phrase to try it with the mic off.
The desktop is simulated. Clicks never reach a live source or start a broadcast.
Click inside the desktop to lock focus. Double-tap Esc to unlock the controls.

Intro and banner templates
Under Intro video, choose Save as template, enter a name and click Save.
Later, open Intro templates, choose a clip and click Use. Check the opening
switch separately. Windows remembers the original video and volume. Keep
the file in place.

In Studio tools, choose Project setup and Edit branding. Under Banner
templates, enter a name and click Save template. Use "Load a template"
to fill the editor while keeping your project logo and locks. Check the
preview, enable branding and save to apply it across scenes. During a
stream, "Save and show on stream" changes the live picture.

Camera backgrounds
In Layout, open Camera background and choose the camera. Use Blur, Replace
for JPG, PNG or WebP, or Video for a silent looping MP4, MOV, M4V or WebM.
Set up the streaming tool before importing video. To reuse an effect, click
Save as template, name it and click Save. Choose the camera you want to
change, pick a template and click Apply. Camera assignments persist across
projects. Off restores the original view.

Preview before going live. Changes made while live go on air immediately.
The local camera engine works with webcams and USB phone cameras. Effects
process up to 1280 by 720 at 30 fps. The stream retains its output size.
The cutout can miss parts of the scene. Keep private details out of frame.
The same effect applies to camera test clips. The local model, WebAssembly
runtime and licence notices are in plugins\evani-live\dist\camera.

Wide and vertical on one YouTube event
1. In YouTube Studio choose Stream now or a scheduled event with Auto-start.
   Check its audience and visibility. Give widescreen its own idle key.
2. Under Vertical canvas use Edit layout for Fit to phone width or Center crop.
   For a custom feed choose Encoder and assign a second, uniquely named idle
   reusable key to 9:16. Reserve both keys for this event.
3. In Review, click Add 9:16 · Find stream. Choose the exact event. Match
   what you chose in Studio. For Wide + custom 9:16, select the second key
   by name and use Edit 9:16 to adjust framing. Allow about twice the upload
   bandwidth and extra encoder capacity for two feeds.
4. Verify the event and key assignments in YouTube Studio before confirming.
   Evani cannot independently verify the secondary assignment. Rehearse on
   Windows before going on air. Installation never starts a broadcast.

The normal watch link plays widescreen on phones too. Vertical is for the
mobile Shorts feed. Use a public Stream now event for Shorts discovery.
Scheduled streams are excluded. YouTube decides where a stream appears.

Restore v1.4.1
The original dist folder and plugin manifest remain in Evani-1.4.1-before-Producer
inside the original installation. Keep that folder. Each subsequent update
preserves the previous version in a separate Evani-Studio-previous- folder.
To restore, close the apps and repeat steps 2 and 3 with the same $studio
path. Change the update command to

   node .\update.mjs "$studio" --restore

Then repeat steps 4 and 5. For manual recovery, keep the current files safe
and copy the saved dist folder to plugins\evani-live\dist and the saved
plugin.json to plugins\evani-live\.codex-plugin\plugin.json. Repeat steps 4 and 5.

This build passed offline packaging and recovery checks. Windows hardware,
devices and live YouTube delivery require a rehearsal on your PC.
`.replaceAll('\n', '\r\n')
}

try {
  const hashes = await bundle()
  const version = '1.4.2-studio.a' + digest(JSON.stringify(hashes)).slice(0, 12)
  fixture(hashes, version)
  fs.writeFileSync(path.join(stage, 'update.mjs'), installer(hashes, version))
  fs.writeFileSync(path.join(stage, 'READ ME FIRST.txt'), guide(version))
  execFileSync(process.execPath, ['--check', path.join(stage, 'update.mjs')])
  const notices = ['LICENSE', 'BUNDLED-LICENSES.txt', 'THIRD_PARTY_NOTICES.md', 'NATIVE-LICENSES.txt', 'LICENSE-scrcpy']
  for (const file of notices) fs.copyFileSync(path.join('plugins/evani-live', file), path.join(stage, file))
  const names = ['READ ME FIRST.txt', 'update.mjs', ...files.map((name) => 'dist/' + name), ...notices]
  for (const name of names) {
    const file = path.join(stage, name)
    const body = fs.readFileSync(file)
    const paths = [os.homedir(), process.cwd()].flatMap((p) => [p, p.replaceAll('\\', '/'), p.replaceAll('\\', '\\\\')])
    assert.ok(
      !paths.some((p) => body.includes(p)) && !/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/.test(body.toString('latin1')),
      'Private material found in ' + name,
    )
    const date = new Date(2026, 0, 1, 0, 0, 0)
    fs.utimesSync(file, date, date)
  }
  const archive = path.join(work, 'update.zip')
  const options = { cwd: stage, env: { ...process.env, COPYFILE_DISABLE: '1' } }
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-cf', archive, ...names], options)
    const entries = execFileSync('tar.exe', ['-tf', archive], { ...options, encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)
      .map((x) => x.replaceAll('\\', '/'))
    assert.deepEqual(entries, names)
  } else {
    execFileSync('zip', ['-q', '-X', archive, ...names], options)
    execFileSync('unzip', ['-tqq', archive], options)
    const entries = execFileSync('unzip', ['-Z1', archive], { ...options, encoding: 'utf8' })
      .trim()
      .split('\n')
    assert.deepEqual(entries, names)
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const ready = fs.mkdtempSync(path.join(path.dirname(target), '.evani-ready-'))
  try {
    const file = path.join(ready, 'update.zip')
    fs.copyFileSync(archive, file)
    fs.renameSync(file, target)
  } finally {
    fs.rmSync(ready, { force: true, recursive: true })
  }
  console.log(version + ' / 47 MCP tools / ' + files.length + ' dist files / preflight, backup and recovery fixture passed')
  console.log(target)
  console.log('SHA256 ' + digest(fs.readFileSync(target)))
} finally {
  fs.rmSync(work, { force: true, recursive: true })
}
