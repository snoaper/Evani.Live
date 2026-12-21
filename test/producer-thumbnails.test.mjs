import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: ['src/main/producerThumbnails.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
})
const { thumbnailBytes } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)

// Standalone grayscale JPEG containing one block, a zero DC coefficient
// and an end-of-block AC code. No external files or image service needed.
const jpeg = Buffer.from(
  'ffd8ffdb004300' +
    '01'.repeat(64) +
    'ffc0000b080001000101011100' +
    'ffc40026' +
    '0001' +
    '00'.repeat(16) +
    '1001' +
    '00'.repeat(16) +
    'ffda0008010100003f003fffd9',
  'hex',
)
const dataUrl = (bytes) => 'data:image/jpeg;base64,' + bytes.toString('base64')

test('a complete JPEG round-trips exactly and only canonical data URLs are accepted', () => {
  const valid = dataUrl(jpeg)
  assert.deepEqual(thumbnailBytes(valid), jpeg)
  for (const other of [
    undefined,
    null,
    {},
    jpeg,
    'https://example.com/image.jpg',
    valid.replace('jpeg', 'png'),
    valid + '\n',
    valid.slice(0, -1),
    valid + '=',
    valid.replace('base64,/', 'base64,_'),
  ])
    assert.throws(() => thumbnailBytes(other), /JPEG/)
})

test('incomplete frames, oversized dimensions, malformed scans and trailing data are rejected', () => {
  for (let i = 0; i < jpeg.length; i++) assert.throws(() => thumbnailBytes(dataUrl(jpeg.subarray(0, i))), /JPEG/)
  const replace = (before, after) => Buffer.from(jpeg.toString('hex').replace(before, after), 'hex')
  for (const invalid of [
    Buffer.from('ffd8ffd9', 'hex'),
    replace('ffdb0043', 'ffdbffff'),
    replace('ffc0000b', 'ffc00000'),
    replace('0800010001', '0800000001'),
    replace('0800010001', '080001ffff'),
    replace('ffda0008', 'ffda0012'),
    replace('003fffd9', '00ffd9'),
    Buffer.concat([jpeg, jpeg]),
  ])
    assert.throws(() => thumbnailBytes(dataUrl(invalid)), /JPEG/)
})

test('enforces the 2 MiB limit on decoded bytes, even when base64 padding masks the difference', () => {
  const padded = (size) => {
    const header = Buffer.from('fffe0000', 'hex')
    const comments = []
    let remaining = size - jpeg.length
    while (remaining > 0) {
      const n = Math.min(65537, remaining)
      header.writeUInt16BE(n - 2, 2)
      comments.push(Buffer.concat([header, Buffer.alloc(n - 4)]))
      remaining -= n
    }
    return Buffer.concat([jpeg.subarray(0, 2), ...comments, jpeg.subarray(2)])
  }
  const exact = padded(2 * 1024 * 1024)
  assert.equal(thumbnailBytes(dataUrl(exact)).length, exact.length)
  assert.throws(() => thumbnailBytes(dataUrl(padded(exact.length + 1))), /JPEG/)
})
