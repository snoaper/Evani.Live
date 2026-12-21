// Structured subscription jobs accept one schema-bound message and no tools.
export function readCodexJSON(output: string, limit: number): unknown {
  let message: string | undefined
  let completed = false
  for (const line of output.trim().split('\n')) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    if (completed) throw Error()
    if (event.type === 'thread.started' || event.type === 'turn.started') continue
    if (event.type === 'turn.completed') {
      completed = true
      continue
    }
    if (event.type !== 'item.started' && event.type !== 'item.completed') throw Error()
    if (event.item.type === 'reasoning') continue
    if (event.item.type !== 'agent_message') throw Error()
    if (event.type === 'item.started') continue
    if (message !== undefined || typeof event.item.text !== 'string' || event.item.text.length > limit) throw Error()
    message = event.item.text
  }
  if (!completed || !message) throw Error()
  return JSON.parse(message)
}

export function textJobArgs() {
  const flags = [
    'features.apps=false',
    'features.plugins=false',
    'features.hooks=false',
    'features.unified_exec=false',
    'features.view_image=false',
    'features.image_generation=false',
    'features.multi_agent_v2=false',
    'features.multi_agent=false',
    'mcp_servers={}',
    'project_doc_max_bytes=0',
  ]
  return flags.flatMap((flag) => ['-c', flag])
}
