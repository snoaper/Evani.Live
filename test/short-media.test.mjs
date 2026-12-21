import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bundle = fs.mkdtempSync(join(tmpdir(), 'short-media-module-'))
const outfile = join(bundle, 'media.cjs')
await build({ entryPoints: ['preview/shortMedia.ts'], bundle: true, platform: 'node', outfile })
const { readShort } = createRequire(import.meta.url)(outfile)
fs.rmSync(bundle, { recursive: true, force: true })

function box(type, body, extended = false) {
  const size = extended ? 16 : 8
  const head = Buffer.alloc(size)
  head.writeUInt32BE(extended ? 1 : size + body.length)
  head.write(type, 4)
  if (extended) head.writeBigUInt64BE(BigInt(size + body.length), 8)
  return Buffer.concat([head, body])
}

function movie({
  version = 0,
  duration = 22000,
  scale = 1000,
  width = 1080,
  height = 1920,
  rotation = false,
  handler = 'vide',
  data = Buffer.from('video'),
  repeat = false,
} = {}) {
  const mvhd = Buffer.alloc(version ? 112 : 100)
  mvhd[0] = version
  mvhd.writeUInt32BE(scale, version ? 20 : 12)
  if (version) mvhd.writeBigUInt64BE(BigInt(duration), 24)
  else mvhd.writeUInt32BE(duration, 16)
  const tkhd = Buffer.alloc(version ? 96 : 84)
  tkhd[0] = version
  const dim = tkhd.length - 8
  tkhd.writeUInt32BE(width * 65536, dim)
  tkhd.writeUInt32BE(height * 65536, dim + 4)
  tkhd.writeInt32BE(65536, dim - 36 + (rotation ? 4 : 0))
  tkhd.writeInt32BE(rotation ? -65536 : 65536, dim - 36 + (rotation ? 12 : 16))
  const hdlr = Buffer.alloc(24)
  hdlr.write(handler, 8)
  const track = box('trak', Buffer.concat([box('tkhd', tkhd), box('mdia', box('hdlr', hdlr))]))
  const moov = box('moov', Buffer.concat([box('mvhd', mvhd), track, ...(repeat ? [track] : [])]), version === 1)
  return Buffer.concat([box('ftyp', Buffer.from('isom0000isommp42')), moov, box('mdat', data)])
}

function fixture(t) {
  const tmp = fs.mkdtempSync(join(tmpdir(), 'short-media-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const path = join(tmp, 'DO_NOT_EXPOSE.mp4')
  const write = (bytes) => fs.writeFileSync(path, bytes)
  return { path, tmp, write }
}

test('reads exact approved portrait bytes, including long headers and rotated phone clips', (t) => {
  const { path, write } = fixture(t)
  for (const options of [{}, { version: 1, duration: 180000 }, { width: 1920, height: 1080, rotation: true }]) {
    const sample = movie(options)
    write(sample)
    assert.deepEqual(readShort(path), sample)
  }
})

test('rejects invalid duration, orientation, streams, missing samples and malformed or spoofed box sizes', (t) => {
  const { path, write } = fixture(t)
  for (const opts of [
    { scale: 0 },
    { duration: 0 },
    { version: 1, duration: 180001 },
    { version: 2 },
    { duration: 180001 },
    { width: 1920 },
    { height: 720 },
    { width: 0 },
    { rotation: true },
    { handler: 'soun' },
    { repeat: true },
    { data: Buffer.alloc(0) },
  ]) {
    write(movie(opts))
    assert.throws(() => readShort(path), /vertical MP4/)
  }
  const badChild = movie()
  badChild.writeUInt32BE(9999, badChild.indexOf('tkhd') - 4)
  const extended = movie({ version: 1 })
  extended.writeBigUInt64BE(0xffffffffffffffffn, extended.indexOf('moov') + 4)
  for (const sample of [
    badChild,
    extended,
    box('mdat', movie()),
    movie().subarray(0, -1),
    Buffer.concat([movie(), Buffer.alloc(3)]),
  ]) {
    write(sample)
    assert.throws(() => readShort(path), /vertical MP4/)
  }
})

test('rejects links, oversize files, directories, foreign owners and paths without disclosing details', (t) => {
  const { path, tmp, write } = fixture(t)
  const reject = (p) =>
    assert.throws(
      () => readShort(p),
      (e) => /256 MiB/.test(e.message) && !e.message.includes('DO_NOT_EXPOSE'),
    )
  write(movie())
  reject('DO_NOT_EXPOSE.mp4')
  reject(null)
  const link = join(tmp, 'link.mp4')
  fs.symlinkSync(path, link)
  reject(link)
  const alt = join(tmp, 'video.mp4')
  fs.linkSync(path, alt)
  reject(alt)
  fs.unlinkSync(alt)
  fs.mkdirSync(alt)
  reject(alt)
  const text = join(tmp, 'media.txt')
  fs.copyFileSync(path, text)
  reject(text)
  const old = fs.fstatSync
  const mock = t.mock.method(fs, 'fstatSync', (fd) => ({ ...old(fd), uid: process.getuid() + 1 }))
  reject(path)
  mock.mock.restore()
  fs.truncateSync(path, 256 * 1024 * 1024 + 1)
  reject(path)
})

test('refuses to upload a file that changes while it is being read', (t) => {
  const { path, write } = fixture(t)
  write(movie())
  const original = fs.readSync
  t.mock.method(fs, 'readSync', (...args) => {
    const count = original(...args)
    fs.appendFileSync(path, 'extra')
    return count
  })
  assert.throws(() => readShort(path), /256 MiB/)
})
