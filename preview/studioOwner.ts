import type { IncomingMessage, ServerResponse } from 'node:http'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

// One document per local bridge, including windows in other browsers. A new
// document gets a fresh ID. Neither cookies nor shared browser storage identify it.
export function createStudioOwner(isBroadcasting: () => boolean) {
  let id: string | undefined
  let connection: ServerResponse | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const relays = new Set<ServerResponse>()

  function releaseIfIdle() {
    // A disconnected keepalive must not disable encoder chunks or Stop. Reserve
    // this ID until the broadcast ends or that same page reconnects.
    if (!id || connection || isBroadcasting()) return
    id = undefined
    clearInterval(timer)
    timer = undefined
    for (const relay of relays) relay.destroy()
    relays.clear()
  }

  function tick() {
    releaseIfIdle()
    if (connection && !connection.writableNeedDrain) connection.write('keepalive\n')
  }

  function open(req: IncomingMessage, res: ServerResponse) {
    req.resume()
    releaseIfIdle()
    const candidate = req.headers['x-evani-window']
    if (typeof candidate !== 'string' || !uuid.test(candidate) || (id ? candidate !== id : isBroadcasting()))
      return res.writeHead(423).end()
    const previous = connection
    id = candidate
    connection = res
    res.once('close', () => {
      if (connection !== res) return
      connection = undefined
      releaseIfIdle()
    })
    previous?.end()
    // The small POST body is drained immediately. Only the response stays
    // open, using one HTTP/1.1 connection and no extra polling requests.
    res.setTimeout(0)
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.write('ready\n')
    timer ??= setInterval(tick, 3000).unref()
  }

  function status() {
    releaseIfIdle()
    const broadcasting = isBroadcasting()
    return { busy: !!id || broadcasting, broadcasting }
  }

  function owns(req: IncomingMessage) {
    releaseIfIdle()
    return !!id && req.headers['x-evani-window'] === id
  }

  function trackRelay(res: ServerResponse) {
    relays.add(res)
    res.once('close', () => relays.delete(res))
  }

  return { open, status, owns, trackRelay }
}
