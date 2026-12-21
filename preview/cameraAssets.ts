import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'

const files = new Map([
  ['/camera/vision_wasm_internal.js', 'text/javascript; charset=utf-8'],
  ['/camera/vision_wasm_internal.wasm', 'application/wasm'],
  ['/camera/selfie_segmenter.tflite', 'application/octet-stream'],
])

// Only the packaged model and its exact runtime are public. In particular,
// never expose the Electron preload script or user-provided backgrounds.
export function serveCameraAsset(req: IncomingMessage, res: ServerResponse, html: string) {
  const name = req.url || ''
  const type = files.get(name)
  if (!type || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  try {
    const data = readFileSync(join(dirname(html), name))
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length })
    res.end(req.method === 'GET' ? data : undefined)
  } catch {
    res.writeHead(404).end()
  }
  return true
}
