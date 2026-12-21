import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// Keep the studio preview and the isolated stream compositor on the same local runtime.
export async function buildCamera(dist) {
  const out = path.join(dist, 'camera')
  const vision = 'node_modules/@mediapipe/tasks-vision'
  const model = fs.readFileSync('assets/segmentation/selfie_segmenter.tflite')
  if (createHash('sha256').update(model).digest('hex') !== '191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b')
    throw Error('Unexpected camera segmentation model')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'selfie_segmenter.tflite'), model)
  for (const name of ['LICENSE', 'NOTICE', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm'])
    fs.copyFileSync(path.join(vision, name), path.join(out, path.basename(name)))
  fs.copyFileSync('src/renderer/camera.html', path.join(out, 'camera.html'))
  fs.copyFileSync('src/renderer/camera-preload.cjs', path.join(out, 'camera-preload.cjs'))
  await build({
    entryPoints: ['src/renderer/src/cameraStream.ts'],
    platform: 'browser',
    bundle: true,
    minify: true,
    target: 'es2023',
    outfile: path.join(out, 'camera.js'),
  })
}
