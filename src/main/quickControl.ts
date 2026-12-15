import fs from 'node:fs'
import { z } from 'zod'
import type { Project } from '../shared/types'
import { tool, type StudioTool } from './tool'
import { controlState, groupSaves } from './liveStream'

// Only fast controls. External actions, scripts, setup helpers and slow probes
// have their own tools. Each step uses the original validator and handler.
const allowed = [
  'live_scene',
  'live_layout',
  'live_mixer',
  'live_set_options',
  'live_set_details',
  'live_set_source',
  'live_output',
  'live_devices',
  'live_production',
  'live_window',
  'live_banner',
  'live_branding',
  'live_music',
  'live_intro',
  'live_show_details',
  'live_hotkey',
  'live_set_thumbnail',
  'live_defaults',
] as const
const separate = new Set(['test', 'pick', 'import', 'pickLogo', 'draft', 'cancelDraft', 'close', 'help'])
const step = z.strictObject({
  tool: z.enum(allowed),
  args: z.record(z.string(), z.unknown()).describe('The same arguments as that tool, including action when required.'),
})
const problem = (e: unknown) => (e instanceof Error ? e.message : 'Studio command failed.')

export function quickControl(project: Project, tools: StudioTool[]) {
  const handlers = new Map(tools.map((t) => [t.name, t]))
  return tool(
    'live_control',
    'Fast path. Supply the absolute project folder to open or reconnect and act in one call. Omit steps for compact state. Otherwise run up to 16 ordered controls and get the resulting state. All schemas are checked first. Stops on runtime error or review, retaining earlier changes. Use dedicated tools for native dialogs, drafts, tests and chat.',
    { folder: z.string().min(1).optional(), steps: z.array(step).max(16).optional() },
    async ({ folder, steps = [] }: { folder?: string; steps?: z.infer<typeof step>[] }) => {
      if (folder !== undefined && folder !== project.path && fs.realpathSync.native(folder) !== project.path)
        throw Error('This studio is attached to a different project.')
      const actions = steps.map(({ tool, args }, index) => {
        try {
          const selected = handlers.get(tool)
          if (!selected) throw Error('Control unavailable.')
          const action = args.action as { op?: string } | undefined
          if (separate.has(String(action?.op ?? args.page))) throw Error('Use this tool separately.')
          return { tool, run: selected.prepare(args) }
        } catch (e) {
          throw Error('Step ' + (index + 1) + ' (' + tool + '): ' + problem(e) + ' No steps ran.')
        }
      })
      const results: { tool: string; message: string }[] = []
      let failedStep: number | undefined
      let state = controlState(project)
      if (actions.length && state.confirmation) throw Error('Finish the pending review first. No steps ran.')
      const apply = async () => {
        for (const { tool, run } of actions) {
          try {
            const result = await run()
            results.push({ tool, message: String(result.content[0]?.text ?? '').slice(0, 1000) })
            if (result.isError) failedStep = results.length
          } catch (e) {
            results.push({ tool, message: problem(e) })
            failedStep = results.length
          }
          state = controlState(project)
          if (failedStep || state.confirmation) break
        }
      }
      if (actions.length > 1) await groupSaves(project, apply)
      else if (actions.length) await apply()
      const result = { project: project.path, state, results, failedStep, skipped: steps.length - results.length }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!failedStep }
    },
  )
}
