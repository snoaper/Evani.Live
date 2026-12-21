const prefix = 'data:image/jpeg;base64,'
const maxBytes = 2 * 1024 * 1024
const maxBase64 = 4 * Math.ceil(maxBytes / 3)

// Check JPEG framing at both boundaries. Buffer.from alone tolerates missing
// padding, stray characters and partial data. A scan can contain escaped FFs,
// restart markers or additional segments in a progressive image.
function completeJpeg(bytes: Buffer) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  let frame = false,
    scanned = false,
    inScan = false
  let i = 2
  while (i < bytes.length) {
    if (inScan) i = bytes.indexOf(0xff, i)
    if (bytes[i] !== 0xff) return false
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++]
    if (inScan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue
    if (marker === 0xd9) return scanned && i === bytes.length
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || i + 2 > bytes.length) return false
    inScan = false
    const length = bytes.readUInt16BE(i)
    if (length < 2 || i + length > bytes.length) return false
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (frame || length < 11 || length !== 8 + bytes[i + 7] * 3) return false
      const height = bytes.readUInt16BE(i + 3),
        width = bytes.readUInt16BE(i + 5)
      if (!height || !width || width > 4096 || height > 4096) return false
      frame = true
    } else if (marker === 0xda) {
      if (!frame || length < 8 || length !== 6 + bytes[i + 2] * 2 || i + length + 2 >= bytes.length) return false
      if (bytes[i + length] === 0xff && bytes[i + length + 1] !== 0) return false
      scanned = inScan = true
    }
    i += length
  }
  return false
}

export function thumbnailBytes(image: unknown): Buffer {
  const invalid = 'Use a complete JPEG thumbnail up to 2 MB.'
  if (typeof image !== 'string' || image.length > prefix.length + maxBase64 || !image.startsWith(prefix))
    throw new Error(invalid)
  const base64 = image.slice(prefix.length)
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > maxBytes || bytes.toString('base64') !== base64 || !completeJpeg(bytes)) throw new Error(invalid)
  return bytes
}
