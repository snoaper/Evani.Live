import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AgendaTemplates } from '../shared/agendaTemplates'

// The native strip uses NavigateToString, so it has no stable web origin.
// Keep one template library beside the private agendas for each project.
export function windowsAgendaTemplates(dir: string, projectId: string) {
  const folder = path.join(dir, 'agendas')
  const file = path.join(folder, 'templates-' + createHash('sha256').update(projectId).digest('hex') + '.json')
  return new AgendaTemplates({
    read() {
      const info = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!info) return null
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error()
      return fs.readFileSync(file, 'utf8')
    },
    write(text) {
      fs.mkdirSync(folder, { recursive: true })
      const temp = path.join(folder, randomUUID() + '.tmp')
      try {
        fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
        fs.renameSync(temp, file)
      } finally {
        fs.rmSync(temp, { force: true })
      }
    },
  })
}
