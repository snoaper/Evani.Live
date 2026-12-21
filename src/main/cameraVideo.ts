import { dialog, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { cameraVideoUrl, isCameraVideo, CAMERA_VIDEO_HOST } from '../shared/cameraVideo'
import { addAssetHostHandler } from './assetProtocol'
import { serveMediaFile } from './assetServe'

const invalid = 'Choose a local MP4, MOV or WebM video with a playable video track.'
const absent = () => new Response('Not found', { status: 404 })

async function localFolder(dir: string) {
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Camera video folder unavailable.')
}

// Use a fixed demuxer so a renamed playlist cannot trigger additional reads.
// Remux only the picture: no audio, subtitles, cover art or chapter metadata.
// This works without a second encoder even while the GPU is busy streaming.
export async function importCameraVideo(ffmpeg: string, dir: string, file: string): Promise<{ id: string }> {
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file) || !/\.(?:mp4|mov|m4v|webm)$/i.test(file)) throw Error(invalid)
  const input = await lstat(file)
  if (!input.isFile() || !input.size || input.size > 8 * 1024 ** 3) throw Error(invalid)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await localFolder(dir)
  const webm = /\.webm$/i.test(file)
  const id = randomBytes(16).toString('hex') + (webm ? '.webm' : '.mp4')
  const output = path.join(dir, id)
  const args = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-n',
    '-protocol_whitelist',
    'file',
    '-f',
    webm ? 'matroska' : 'mov',
    '-i',
    file,
    '-map',
    '0:V:0',
    '-c:v',
    'copy',
    '-an',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-map_metadata:s:v',
    '-1',
    '-map_chapters',
    '-1',
    '-abort_on',
    'empty_output',
    ...(webm ? [] : ['-movflags', '+faststart']),
    output,
  ]
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(ffmpeg, args, { windowsHide: true, timeout: 120000 }, (error) => (error ? reject(error) : resolve()))
    })
    return { id }
  } catch {
    await unlink(output).catch(() => undefined)
    throw Error(invalid)
  }
}

// Byte ranges let Chromium loop and seek without putting video bytes in
// settings, crossing IPC with a file path or buffering the entire asset.
export async function cameraVideoResponse(request: Request, dir: string): Promise<Response> {
  const id = new URL(request.url).pathname.slice(1)
  if (
    (request.method !== 'GET' && request.method !== 'HEAD') ||
    !isCameraVideo(id) ||
    request.url !== cameraVideoUrl(id)
  )
    return absent()
  try {
    await localFolder(dir)
    const file = path.join(dir, id)
    if (!(await lstat(file)).isFile()) return absent()
    return await serveMediaFile(request, file)
  } catch {
    return absent()
  }
}

export function registerCameraVideo(root: string, window: () => BrowserWindow | null, tool: () => string | null) {
  const dir = path.join(root, 'camera-videos')
  addAssetHostHandler((request) =>
    new URL(request.url).hostname === CAMERA_VIDEO_HOST ? cameraVideoResponse(request, dir) : null,
  )
  return async () => {
    const win = window()
    if (!win || win.isDestroyed()) return null
    const ffmpeg = tool()
    if (!ffmpeg) throw Error('Set up the streaming tool before importing a video background.')
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose a camera background video',
      properties: ['openFile'],
      filters: [{ name: 'Videos', extensions: ['mp4', 'm4v', 'mov', 'webm'] }],
    })
    if (result.canceled || !result.filePaths[0] || win.isDestroyed()) return null
    // Do not expose FFmpeg diagnostics or the original path to the studio.
    try {
      return await importCameraVideo(ffmpeg, dir, result.filePaths[0])
    } catch {
      throw Error(invalid)
    }
  }
}
