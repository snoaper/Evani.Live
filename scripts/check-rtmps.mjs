// Exercise the real encoder arguments over loopback. No account, device,
// recording or network destination is involved. Both ports are local only.
import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer as createTLS } from 'node:tls'

const binary = resolve(process.argv[2] || join(import.meta.dirname, '..', '.tmp', 'ffmpeg'))
const dir = mkdtempSync(join(tmpdir(), 'evani-rtmps-'))
const host = '127.0.0.1'
const seconds = 5
const children = []
const sockets = new Set()
function run(args) {
  const proc = spawn(binary, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args])
  children.push(proc)
  proc.stdin.on('error', () => {}) // Process exit codes and frame counts decide success.
  proc.stderr.resume()
  return proc
}
function track(socket) {
  sockets.add(socket)
  socket.on('error', () => socket.destroy())
  socket.on('close', () => sockets.delete(socket))
  return socket
}
let bridge, timeout
try {
  const outfile = join(dir, 'encoder.cjs')
  await build({
    entryPoints: [join(import.meta.dirname, '../preview/encoder.ts')],
    bundle: true,
    platform: 'node',
    outfile,
  })
  const { encoderArgs } = createRequire(import.meta.url)(outfile)
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-keyout',
      'key',
      '-out',
      'cert',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { cwd: dir, stdio: 'ignore' },
  )
  const reserve = createServer()
  reserve.listen(0, host)
  await once(reserve, 'listening')
  const port = reserve.address().port
  await new Promise((resolve) => reserve.close(resolve))
  const receive = run([
    '-listen',
    '1',
    '-analyzeduration',
    '200000',
    '-probesize',
    '128k',
    '-i',
    'rtmp://' + host + ':' + port + '/live2/test',
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-c',
    'copy',
    '-f',
    'framecrc',
    'pipe:1',
  ])
  let video = 0,
    audio = 0,
    connections = 0
  createInterface({ input: receive.stdout }).on('line', (line) => {
    if (line.startsWith('0,')) video++
    if (line.startsWith('1,')) audio++
  })
  bridge = createTLS({ key: readFileSync(join(dir, 'key')), cert: readFileSync(join(dir, 'cert')) }, (secure) => {
    connections++
    track(secure)
    const plain = track(connect({ host, port }))
    secure.on('close', () => plain.destroy())
    plain.on('close', () => secure.destroy())
    secure.pipe(plain).pipe(secure)
  })
  bridge.listen(0, host)
  await once(bridge, 'listening')
  const args = encoderArgs(720, 'rtmps://' + host + ':' + bridge.address().port + '/live2/test', true, 'standard')
  // The self-signed certificate is unique to this test. Never override production TLS settings.
  args.splice(-1, 0, '-tls_verify', '0')
  const output = run(args)
  const source = run([
    '-re',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo',
    '-t',
    String(seconds),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    // Account for AAC encoder priming so both tracks start at time zero.
    '-af',
    'asetpts=PTS+1024',
    '-c:a',
    'aac',
    '-movflags',
    '+empty_moov+frag_keyframe+default_base_moof',
    '-frag_duration',
    '250000',
    '-f',
    'mp4',
    'pipe:1',
  ])
  source.stdout.pipe(output.stdin)
  const exits = children.map(async (child) => {
    const [code] = await once(child, 'close')
    if (code !== 0) throw Error('A local test process failed. Check FFmpeg codecs and protocol support.')
  })
  await Promise.race([
    Promise.all(exits),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('Encrypted output stalled. Received ' + video + ' video frames.')), 12000)
    }),
  ])
  if (connections !== 1 || video !== seconds * 30 || audio < seconds * 45)
    throw Error('Incomplete encrypted output: ' + JSON.stringify({ connections, video, audio }))
  console.log('RTMPS loopback passed with', video, 'video frames and', audio, 'audio packets in one connection.')
} finally {
  clearTimeout(timeout)
  for (const child of children) if (child.exitCode == null && !child.signalCode) child.kill('SIGKILL')
  for (const socket of sockets) socket.destroy()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
