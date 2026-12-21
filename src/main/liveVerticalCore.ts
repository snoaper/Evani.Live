// The Windows relay already excludes the Dynamic panel. Portrait is a second
// composition of the same relay inputs, never a second desktop capture.
import { cleanPortrait, screenRect, type PortraitLayout } from '../../preview/portrait'
import type { StreamStack } from './liveStreamCore'

export type VerticalEncoder = {
  mode: 'custom'
  output: string
  layout?: PortraitLayout
  camera?: { w: number; h: number }
  full?: boolean
  host?: boolean
  pair?: boolean // false arms live switching, omitted skips the two-camera branch
}
export const portraitPairCommand = (on: boolean): string => `coverlay@portraitPair -1 enable ${on ? 1 : 0}\n`
const even = (n: number) => Math.round(n / 2) * 2
const pixels = (n: number) => Math.max(2, even(n))

// Match the fractional fit-to-fill interpolation in the portrait editor. Clamp
// at each edge after rounding for the chroma subsampling used by H.264.
export function portraitGeometry(sourceW: number, sourceH: number, layout: PortraitLayout) {
  const r = screenRect(layout, sourceW / sourceH)
  const width = sourceH,
    height = sourceW
  const w = pixels(r.w * width),
    h = pixels(r.h * height)
  const x = even((width - w) * layout.x),
    y = even((height - h) * layout.y)
  const camera = layout.camera
  const cw = pixels(camera.w * width),
    ch = pixels(camera.h * height)
  return {
    width,
    height,
    scale: { w, h },
    crop: { w: Math.min(width, w), h: Math.min(height, h), x: Math.max(0, -x), y: Math.max(0, -y) },
    pad: { x: Math.max(0, x), y: Math.max(0, y) },
    camera: {
      w: cw,
      h: ch,
      x: Math.min(width - cw, even(width * camera.x)),
      y: Math.min(height - ch, even(height * camera.y)),
    },
  }
}

export function portraitGraph(
  plan: VerticalEncoder,
  sourceW: number,
  sourceH: number,
  text: string[],
  st?: StreamStack,
): string {
  const { width, height, scale, crop, pad, camera } = portraitGeometry(sourceW, sourceH, cleanPortrait(plan.layout))
  // A directed camera is the main video relay, not the camera spot. Keep
  // that path separate from screen framing, banner and cached PiP pixels.
  const face = Math.min(sourceW, pixels((sourceH * width) / height))
  const pair = plan.pair !== undefined
  const parts: string[] = [
    pair
      ? '[portraitBase]split=4[portraitRoot][directorHost][pairLeft][pairRight]'
      : '[portraitBase]split=2[portraitRoot][directorHost]',
    `[directorHost]crop=${face}:${sourceH},scale=${width}:${height},setsar=1[hostCanvas]`,
  ]
  if (pair) {
    // Both cameras arrive side by side in the primary relay. Center-crop
    // each half to fill its tile, then scale the stack once. Stay inside
    // each camera even with odd half-widths such as 854 / 2.
    const half = Math.floor(sourceW / 4) * 2
    const aspect = width / (height / 2)
    const w = Math.min(half, pixels(sourceH * aspect))
    const h = Math.min(sourceH, pixels(half / aspect))
    const x = even((half - w) / 2)
    parts.push(
      `[pairLeft]crop=${w}:${h}:${x}[pairTop]`,
      `[pairRight]crop=${w}:${h}:${sourceW - w - x}[pairBottom]`,
      `[pairTop][pairBottom]vstack,scale=${width}:${height},setsar=1[pairCanvas]`,
    )
  }
  let current = '[portraitRoot]'
  for (const id of ['screen', 'banner'] as const) {
    const layer = st?.[id]
    if (!layer) continue
    const next = '[after_' + id + ']'
    parts.push(
      `${current}[portrait_${id}]overlay@portrait_${id}=x=${Math.round(layer.x)}:y=${Math.round(layer.y)}:eof_action=repeat:format=yuv420:alpha=straight:enable=${layer.on === false ? 0 : 1}${next}`,
    )
    current = next
  }

  // Trim the unseen edges before scaling. A filled 1080 x 1920 portrait
  // otherwise resamples a 3414 x 1920 frame and throws most of it away.
  const sw = pixels((sourceW * crop.w) / scale.w),
    sh = pixels((sourceH * crop.h) / scale.h)
  const sx = Math.min(sourceW - sw, even((sourceW * crop.x) / scale.w))
  const sy = Math.min(sourceH - sh, even((sourceH * crop.y) / scale.h))
  parts.push(
    `${current}crop=${sw}:${sh}:${sx}:${sy},scale=${crop.w}:${crop.h},pad=${width}:${height}:${pad.x}:${pad.y}:color=0x101821,setsar=1[portraitCanvas]`,
  )
  current = '[portraitCanvas]'
  if (st?.camera) {
    // The RGBA camera pipe is the size of the full landscape frame. The
    // actual cutout is at its top left, before the landscape overlay moves it.
    const { w, h, x, y } = camera
    const spotW = Math.min(st.camera.width, pixels(plan.camera?.w ?? st.camera.width))
    const spotH = Math.min(st.camera.height, pixels(plan.camera?.h ?? st.camera.height))
    parts.push(`[portrait_camera]crop@portraitSpot=${spotW}:${spotH}:0:0,split=2[spotInput][soloInput]`)
    parts.push(
      `[spotInput]scale=${w}:${h}:force_original_aspect_ratio=increase:force_divisible_by=2:eval=frame,crop=${w}:${h},setsar=1[portraitSpot]`,
    )
    parts.push(
      `${current}[portraitSpot]overlay@portrait_camera=x=${x}:y=${y}:eof_action=repeat:format=yuv420:alpha=straight:enable=${st.camera.on === false ? 0 : 1}[portraitWithCamera]`,
    )
    current = '[portraitWithCamera]'
    // Camera-only scenes can be a full-size camera over a still running
    // desktop. Replace the whole portrait with an opaque camera picture.
    parts.push(
      `[soloInput]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:eval=frame,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x101821:eval=frame,format=yuv420p,setsar=1[portraitCover]`,
    )
  } else {
    // If the camera relay couldn't open, a camera-only scene must still
    // cover the desktop. Use the existing clock, never a new capture.
    parts.push(`${current}split=2[portraitNormal][coverTime]`)
    parts.push('[coverTime]drawbox=x=0:y=0:w=iw:h=ih:color=0x101821:t=fill[portraitCover]')
    current = '[portraitNormal]'
  }
  parts.push(
    `${current}[portraitCover]overlay@portraitCover=x=0:y=0:eof_action=repeat:format=yuv420:enable=${plan.full ? 1 : 0}[portraitScene]`,
  )
  let scene = `[portraitScene][hostCanvas]overlay@directorHost=x=0:y=0:eof_action=repeat:format=yuv420:enable=${plan.host ? 1 : 0}`
  if (pair) {
    parts.push(scene + '[portraitSingle]')
    scene = `[portraitSingle][pairCanvas]overlay@portraitPair=x=0:y=0:eof_action=repeat:format=yuv420:enable=${plan.pair ? 1 : 0}`
  }
  parts.push([scene, 'format=nv12', ...text].join(',') + '[portrait]')
  return parts.join(';')
}

// tee maps the already encoded common audio (2) to both destinations. A
// blocked vertical endpoint loses packets rather than holding the main feed.
// A primary error still propagates to the normal keeper and recovery path.
export function dualOutputArgs(primary: string, secondary: string) {
  const output = (v: string) => {
    if (!v || /[\[\]'|\u0000-\u001f]/.test(v)) throw Error('Invalid dual stream destination.')
    return v.replace(/\\/g, '/')
  }
  const main = output(primary),
    phone = output(secondary)
  if (main === phone || (main.startsWith('rtmps://') && main.split('/').at(-1) === phone.split('/').at(-1))) {
    throw Error('Choose a different vertical encoder.')
  }
  return [
    '-flags:v',
    '+global_header',
    '-f',
    'tee',
    '-fifo_options',
    'queue_size=180:drop_pkts_on_overflow=1:restart_with_keyframe=1',
    '[f=flv:flvflags=no_duration_filesize:select=0,2:onfail=abort]' +
      main +
      '|[f=flv:flvflags=no_duration_filesize:select=1,2:use_fifo=1:onfail=ignore]' +
      phone,
  ]
}
