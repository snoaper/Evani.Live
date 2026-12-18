export type Rate = 'standard' | 'economy'
export type Delay = 'low' | 'ultraLow'

// H.264 video only. Audio and container overhead are additional.
export function outputKbps(height: number, rate: Rate) {
  if (rate === 'standard') return height === 1080 ? 14000 : 8000
  return height === 1080 ? 6000 : 3500
}

export const openingBufferMs = 660
