import { ASSET_SCHEME } from './viewer'

// Only the picker creates these names. Settings never contain a path, data
// URL or arbitrary video URL, even when a template is restored from disk.
export const CAMERA_VIDEO_HOST = 'camera-video'
export function isCameraVideo(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{32}\.(mp4|webm)$/.test(id)
}

export function cameraVideoUrl(id: string): string {
  if (!isCameraVideo(id)) throw Error('Choose a local camera background video.')
  return ASSET_SCHEME + '://' + CAMERA_VIDEO_HOST + '/' + id
}
