// Build the local studio's private binary without changing Homebrew or system FFmpeg.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

if (process.platform !== 'darwin') throw Error('This encoder build targets macOS.')
const target = resolve(process.argv[2] || join(import.meta.dirname, '..', '.tmp', 'ffmpeg'))
if (existsSync(target)) throw Error('Choose a new output file. Existing encoders are kept intact.')
const folder = mkdtempSync(join(tmpdir(), 'evani-encoder-'))
const prefix = join(folder, 'opt')
const jobs = '-j' + Math.min(12, availableParallelism())
const env = {
  ...process.env,
  PATH: join(prefix, 'bin') + ':' + process.env.PATH,
  PKG_CONFIG_PATH: join(prefix, 'lib/pkgconfig'),
  PKG_CONFIG_ALLOW_SYSTEM_CFLAGS: '1',
  PKG_CONFIG_ALLOW_SYSTEM_LIBS: '1',
  GIT_TERMINAL_PROMPT: '0',
}
function run(cwd, command, ...args) {
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}
function download(url, expected, file) {
  run(
    folder,
    'curl',
    '--fail',
    '--silent',
    '--show-error',
    '--location',
    '--retry',
    '2',
    '--proto',
    '=https',
    '-o',
    file,
    url,
  )
  const hash = createHash('sha256')
    .update(readFileSync(join(folder, file)))
    .digest('hex')
  if (hash !== expected) throw Error('Checksum mismatch for ' + file)
}
function dependency(name, ...flags) {
  const dir = join(folder, name)
  run(dir, './configure', '--prefix=' + prefix, ...flags)
  run(dir, 'make', jobs)
  run(dir, 'make', 'install')
}

try {
  console.log('Building isolated pkgconf and x264…')
  download(
    'https://distfiles.ariadne.space/pkgconf/pkgconf-3.0.11.tar.xz',
    'd0cd841bc8e55b9da888106c00dc256d05b7d1d8e5a46f4be4eb4c5125bd2dc4',
    'pkgconf.tar.xz',
  )
  run(folder, 'tar', '-xf', 'pkgconf.tar.xz')
  dependency('pkgconf-3.0.11', '--disable-shared', '--enable-static')
  if (!existsSync(join(prefix, 'bin/pkg-config'))) run(join(prefix, 'bin'), 'ln', '-s', 'pkgconf', 'pkg-config')
  const x264 = 'b35605ace3ddf7c1a5d67a2eb553f034aef41d55'
  run(folder, 'git', 'init', '-q', 'x264')
  run(folder, 'git', '-C', 'x264', 'fetch', '--depth=1', 'https://code.videolan.org/videolan/x264.git', x264)
  run(folder, 'git', '-C', 'x264', 'checkout', '--detach', x264)
  dependency('x264', '--enable-static', '--disable-cli', '--enable-pic', '--bit-depth=8')

  console.log('Building FFmpeg 9.1 with the Secure Transport RTMPS fix…')
  download(
    'https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz',
    '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433',
    'ffmpeg.tar.xz',
  )
  run(folder, 'tar', '-xf', 'ffmpeg.tar.xz')
  const ffmpeg = join(folder, 'ffmpeg-9.1')
  // Only this file changes in the upstream fix. Preserve its exact verified contents.
  const revision = 'd06aa67601044d78b1914b77905c8fd550943670'
  const tls = 'libavformat/tls_securetransport.c'
  download(
    'https://raw.githubusercontent.com/FFmpeg/FFmpeg/' + revision + '/' + tls,
    '4cb558f73d0b82fdcb723f00d285eb83533ed85f56d237f93bd589e7cd44412e',
    join('ffmpeg-9.1', tls),
  )
  run(
    ffmpeg,
    './configure',
    '--disable-doc',
    '--disable-debug',
    '--disable-ffplay',
    '--disable-ffprobe',
    '--disable-autodetect',
    '--enable-zlib',
    '--enable-securetransport',
    '--disable-devices',
    '--enable-indev=lavfi',
    '--enable-gpl',
    '--enable-libx264',
    '--enable-static',
    '--disable-shared',
    '--extra-cflags=-I' + prefix + '/include',
    '--extra-ldflags=-L' + prefix + '/lib',
  )
  run(ffmpeg, 'make', jobs, 'ffmpeg')
  const binary = join(ffmpeg, 'ffmpeg')
  run(ffmpeg, 'codesign', '--verify', binary)
  console.log('Testing encrypted output on loopback…')
  execFileSync(process.execPath, [join(import.meta.dirname, 'check-rtmps.mjs'), binary], { stdio: 'inherit' })
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(binary, target, constants.COPYFILE_EXCL)
  console.log('Built', target)
} catch (error) {
  if (error.stderr) console.error(String(error.stderr).slice(-1600))
  throw Error('Encoder build failed at ' + (error.path || error.message))
} finally {
  rmSync(folder, { recursive: true, force: true })
}
