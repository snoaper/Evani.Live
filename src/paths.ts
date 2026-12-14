import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
export const testing = process.env.VIBEDECK_HEADLESS === '1'
export const userData =
  testing && process.env.EVANI_LIVE_TEST_DIR
    ? path.resolve(process.env.EVANI_LIVE_TEST_DIR)
    : path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Evani Live Codex')
if (testing && !process.env.EVANI_LIVE_TEST_DIR) throw Error('A separate test directory is required.')
export const endpoint = path.join(userData, 'studio.json')
export const pipePrefix = '\\\\.\\pipe\\evani-live-'
export function readEndpoint() {
  try {
    const data = JSON.parse(fs.readFileSync(endpoint, 'utf8'))
    if (/^[a-f0-9]{32}$/.test(data.id) && /^[a-f0-9]{64}$/.test(data.token)) return data
  } catch {}
  return null
}
