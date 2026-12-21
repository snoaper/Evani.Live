import { studioHeaders } from './windowId'

// Normalize the three previews once. Publishing uses these exact JPEGs.
export async function thumbnailJpeg(url: string) {
  if (!/^data:image\/(png|jpeg);base64,/.test(url)) throw Error('Could not read the thumbnail.')
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const factor = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight)
  const w = image.naturalWidth * factor
  const h = image.naturalHeight * factor
  canvas.getContext('2d')!.drawImage(image, (1280 - w) / 2, (720 - h) / 2, w, h)
  return canvas.toDataURL('image/jpeg', 0.9)
}

export async function generateThumbnails(title: string): Promise<string[]> {
  const response = await fetch('/producer/thumbnails', {
    method: 'POST',
    headers: studioHeaders,
    body: JSON.stringify({ title }),
    signal: AbortSignal.timeout(440000),
  })
  if (!response.ok) throw Error('Could not reach the studio for thumbnails.')
  const result = await response.json()
  if (result.error) throw Error(result.error)
  if (result.images?.length !== 3) throw Error('Codex did not return three images.')
  return Promise.all(result.images.map(thumbnailJpeg))
}
