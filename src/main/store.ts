import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Project } from '../shared/types'
export const headless = process.env.VIBEDECK_HEADLESS === '1'
export const parseProjectId = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null
let current: Project
export function selectProject(folder: string) {
  if (!path.isAbsolute(folder) || !fs.statSync(folder).isDirectory()) throw Error('Choose an existing folder.')
  const dir = fs.realpathSync.native(folder)
  const id = createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 32)
  current = Object.freeze({ id, path: dir, name: path.basename(dir) || dir })
  return current
}
export const findProject = (id: string) => (current?.id === id ? current : null)
export const getState = () => ({ projects: current ? [current] : [] })
