import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/shared/cameraBackgrounds'
    export * from './src/shared/phoneCam'
    export { cleanLiveSettings, withComputer, computerPartOf } from './src/shared/liveStream'
  `,
  },
})
const {
  cleanCamSettings,
  cameraSettingsFor,
  migrateCameraBackground,
  cameraEffectChanged,
  editCameraLibrary,
  webcamSourceId,
  cleanLiveSettings,
  withComputer,
  computerPartOf,
} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const camera = webcamSourceId('Camera A')
const phone = 'phone:serial:1'
const other = 'phone:serial:1@2'
const video = 'a'.repeat(32) + '.mp4'
const image = 'data:image/jpeg;base64,/9j/AAAA'
const photo = { background: 'replace', backgroundImage: image }
const clip = { background: 'replace', backgroundVideo: video }

test('migration attaches the old single effect once, preserves phone controls and leaves new lenses off', () => {
  const legacy = cleanCamSettings({ ...photo, turn: true, quality: 'standard' })
  const next = migrateCameraBackground(legacy, phone)
  assert.equal(next.backgroundImage, undefined)
  assert.equal(cameraSettingsFor(next, phone).backgroundImage, image)
  assert.equal(cameraSettingsFor(next, phone).turn, true)
  assert.equal(cameraSettingsFor(next, camera).quality, 'standard')
  assert.equal(cameraSettingsFor(next, other).background, 'off')
  assert.equal(cameraSettingsFor(next, camera).backgroundImage, undefined)
  assert.equal(migrateCameraBackground(next, camera), next)
  assert.equal(migrateCameraBackground(legacy, null), legacy)
})

test('camera preferences survive restart and cross-project settings sync without changing other cameras', () => {
  let library = editCameraLibrary(undefined, camera, { set: clip })
  library = editCameraLibrary(library, phone, { set: photo })
  const base = cleanLiveSettings({ cameraId: camera, cam: { backgroundLibrary: library } })
  const next = cleanLiveSettings(
    { cam: { backgroundLibrary: editCameraLibrary(library, phone, { set: { background: 'blur' } }) } },
    base,
  )
  const restored = withComputer(base, JSON.parse(JSON.stringify(computerPartOf(next))))
  const local = cameraSettingsFor(restored.cam, camera)
  assert.equal(local.backgroundVideo, video)
  assert.equal(local.backgroundImage, undefined)
  assert.equal(local.backgroundLibrary, undefined)
  assert.equal(cameraEffectChanged(cameraSettingsFor(base.cam, camera), local), false)
  assert.equal(cameraEffectChanged(cameraSettingsFor(base.cam, phone), cameraSettingsFor(restored.cam, phone)), true)
  assert.equal(cameraEffectChanged(local, { ...local, backgroundVideo: 'b'.repeat(32) + '.webm' }), true)
  assert.equal(cameraSettingsFor(restored.cam, phone).background, 'blur')
  assert.equal(cameraSettingsFor(restored.cam, other).background, 'off')
})

test('video paths, byte strings and invalid image IDs cannot replace the masked picture with raw video', () => {
  for (const backgroundVideo of [
    'https://example.com/room.mp4',
    'C:\\Videos\\a.mp4',
    'data:video/mp4;base64,abc',
    video + '?bad',
    video.toUpperCase(),
  ]) {
    const settings = cleanCamSettings({
      backgroundLibrary: {
        styles: [{ background: 'replace', backgroundVideo }],
        cameras: { [camera]: 0, [phone]: 99, other: 0 },
        templates: [],
      },
    })
    assert.equal(cameraSettingsFor(settings, camera).background, 'blur')
    assert.equal(cameraSettingsFor(settings, phone).background, 'blur')
    assert.equal(settings.backgroundLibrary.cameras.other, undefined)
    assert.equal(JSON.stringify(settings).includes(backgroundVideo), false)
  }
  assert.equal(cleanCamSettings(clip, cleanCamSettings(photo)).backgroundImage, undefined)
  assert.equal(cleanCamSettings(photo, cleanCamSettings(clip)).backgroundVideo, undefined)
})

test('removing the media on an active camera falls back to blur, and a forgotten photo is discarded', () => {
  const active = editCameraLibrary(undefined, camera, { set: photo })
  const removed = editCameraLibrary(active, camera, { set: { backgroundImage: '' } })
  const restored = cleanCamSettings({ backgroundLibrary: removed })
  assert.equal(cameraSettingsFor(restored, camera).background, 'blur')
  assert.equal(JSON.stringify(restored).includes(image), false)
})

test('named templates share media, but changing a camera or deleting a template keeps other assignments intact', () => {
  let library = editCameraLibrary(undefined, camera, { set: photo })
  library = editCameraLibrary(library, camera, { save: '  Studio   lights  ' })
  assert.equal(library.templates[0].name, 'Studio lights')
  assert.throws(() => editCameraLibrary(library, camera, { save: 'studio LIGHTS' }))
  library = editCameraLibrary(library, phone, { apply: 'Studio lights' })
  assert.equal(JSON.stringify(library).split(image).length, 2)
  library = editCameraLibrary(library, camera, { set: clip })
  library = editCameraLibrary(library, camera, { save: 'Moving backdrop' })
  library = editCameraLibrary(library, camera, { remove: 'Studio lights' })
  library = editCameraLibrary(library, other, { apply: 'Moving backdrop' })
  library = editCameraLibrary(library, camera, { set: { background: 'off' } })
  const restored = cleanCamSettings({ backgroundLibrary: library })
  assert.equal(cameraSettingsFor(restored, camera).background, 'off')
  assert.equal(cameraSettingsFor(restored, phone).backgroundImage, image)
  assert.equal(cameraSettingsFor(restored, other).backgroundVideo, video)
  assert.equal(cameraSettingsFor(restored, other).backgroundImage, undefined)
  assert.equal(JSON.stringify(restored).includes('Studio lights'), false)
  assert.deepEqual(
    restored.backgroundLibrary.templates.map((t) => t.name),
    ['Moving backdrop'],
  )
})
