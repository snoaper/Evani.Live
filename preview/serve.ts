import { designCodexAgenda } from '../src/main/codexAgenda'
import { rewriteScript } from '../src/main/codexScript'
import { generateLineup, lineupError } from '../src/main/codexLineup'
import { currentStyleAccount, studioSpeakingProfile } from './youtube'
import { generateThumbnails } from '../src/main/codexThumbnails'
import { createPlannerBridge } from '../src/main/plannerBridge'
import { createProducerBridge, producerKey } from './producerBridge'
import { createMacProducerKey } from './macProducerKey'
import { serveCameraAsset } from './cameraAssets'
import { serveShowWindow } from './showWindow'
import { screenRequest } from './screens'
import { createIntroStore } from './introStore'
import { createStudioOwner } from './studioOwner'
import { isBroadcasting, StaleAccount, startYouTube, youtube, youtubeConnectionView } from './youtube'
import { youtubeReturnPage } from './youtubeReturn'
import { hasLocalWriter, searchCopy } from './searchCopy'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer, type IncomingMessage } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const host = '127.0.0.1:41783'
const html = join(__dirname, 'Evani-Studio.html')
const owner = createStudioOwner(isBroadcasting)
const keys = createMacProducerKey(producerKey)
const producer = createProducerBridge(undefined, keys.current)
const planner = createPlannerBridge(() => !isBroadcasting(), keys.current)
// The store checks this guard again immediately before committing an upload.
// A former window cannot replace the new owner's intro with a late write.
const introRequest = new AsyncLocalStorage<IncomingMessage>()
const intro = createIntroStore({
  isBroadcasting: () => {
    const request = introRequest.getStore()
    return isBroadcasting() || (!!request && !owner.owns(request))
  },
})
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.headers.host !== host) return res.writeHead(403).end()
  try {
    // The approval tab must not become a second studio with its own draft
    // and screen watcher. The original studio already polls channel status.
    if (req.url === '/google-return' && req.method === 'GET') {
      return res
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer',
        })
        .end(youtubeReturnPage(youtubeConnectionView()))
    }
    if (req.url === '/' && ['GET', 'HEAD'].includes(req.method || '')) {
      const page = readFileSync(html)
      return res
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
        })
        .end(page)
    }
    if (serveShowWindow(req, res)) return
    if (serveCameraAsset(req, res, html)) return
    if (req.url?.startsWith('/intro/media/') && (req.method === 'GET' || req.method === 'HEAD'))
      return await intro.request(req, res)
    // Restrict the loopback bridge to this studio.
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host || req.headers['x-evani-studio'] !== '1')
      return res.writeHead(403).end()
    if (req.url === '/studio/open') return owner.open(req, res)
    if (req.url === '/studio/status') {
      req.resume()
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(owner.status()))
    }
    if (!owner.owns(req)) {
      req.resume()
      return res.writeHead(423).end()
    }
    if (req.url?.startsWith('/producer/')) {
      const op = req.url.slice('/producer/'.length)
      // Planning offers can carry the validated show plus WebRTC SDP.
      const limit = op === 'key' ? 1024 : op === 'agenda-style' ? 6*1024*1024 : op === 'lineup' || op === 'plan' ? 512*1024 : op === 'offer' || op === 'rewrite' ? 100000 : 32768
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > limit) return res.writeHead(413).end()
        chunks.push(chunk)
      }
      await keys.ready
      if (!owner.owns(req)) return res.writeHead(423).end()
      const ownerId = String(req.headers['x-evani-window'])
      const body = Buffer.concat(chunks)
      if (op === 'speaking-profile' || op === 'rewrite' || op === 'lineup') {
        const input = JSON.parse(body.toString())
        const owns = () => !res.destroyed && owner.owns(req)
        const send = (data: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
        if (op === 'speaking-profile') {
          if (input?.action !== 'status' && isBroadcasting()) return send({error:'Edit your profile off air.'})
          return send(await studioSpeakingProfile(input, () => owns() && (input?.action === 'status' || !isBroadcasting())))
        }
        const revision = input?.revision
        if (op === 'lineup') {
          // A local show needs no YouTube account. Only use a speaking guide
          // from the channel that still owns this request.
          const current = () => owns() && !isBroadcasting() && (!revision || currentStyleAccount(revision))
          if (!current()) return send({ error: 'Reopen the lineup off air and check the connected channel.' })
          const saved = revision ? await studioSpeakingProfile({ action: 'status', revision }, current) : undefined
          if (!current() || saved?.cancelled) return res.writeHead(409).end()
          const result = await generateLineup(input.brief, saved?.profile)
            .then(proposal => ({ proposal }))
            .catch(error => ({ error: lineupError(error) }))
          if (!current()) return res.writeHead(409).end()
          return send(result)
        }
        if (!currentStyleAccount(revision)) return send({error:'Connect the channel and set up Speak like me in Computer settings.'})
        const result = await studioSpeakingProfile({action:'status',revision}, owns)
        if (!owns() || !currentStyleAccount(revision)) return res.writeHead(409).end()
        if (!result.profile) return send({error: result.error || 'Set up Speak like me in Computer settings first.'})
        const response = await rewriteScript(input.script, result.profile)
          .then(script => ({script}))
          .catch(e => ({error:e instanceof Error ? e.message : 'Could not rewrite this script.'}))
        if (!owns() || !currentStyleAccount(revision)) return res.writeHead(409).end()
        return send(response)
      }
      if (op === 'key') {
        const result = await keys.request(JSON.parse(body.toString()), () => owner.owns(req) && !isBroadcasting() && !planner.busy())
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
      }
      if(op === 'agenda-style') {
        const result = await designCodexAgenda(JSON.parse(body.toString()))
          .then(style=>({style}))
          .catch(e=>({error:e instanceof Error?e.message:'Could not design the agenda.'}))
        if(res.destroyed || !owner.owns(req))return res.writeHead(423).end()
        return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result))
      }
      if (op === 'thumbnails') {
        if (isBroadcasting()) return res.writeHead(409).end()
        const { title } = JSON.parse(body.toString())
        const result = await generateThumbnails(title)
          .then((images) => ({ images }))
          .catch((e) => ({ error: e instanceof Error ? e.message : 'Thumbnail generation failed.' }))
        if (res.destroyed || !owner.owns(req)) return res.writeHead(423).end()
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
      }
      const result = op === 'plan'
        ? await planner.receive(JSON.parse(body.toString()), ownerId)
        : await producer.receive(op, body, ownerId, Number(req.headers['x-producer-sequence']))
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    }
    if (req.url?.startsWith('/intro/')) return await introRequest.run(req, () => intro.request(req, res))
    if (req.url?.startsWith('/youtube/') || req.url === '/seo') {
      const parts: Buffer[] = []
      let size = 0
      const limit = req.url === '/seo' || req.url === '/youtube/connect' ? 32_768 : 4 * 1024 * 1024
      for await (const chunk of req) {
        if ((size += chunk.length) > limit) return res.writeHead(413).end()
        parts.push(chunk)
      }
      // Ownership can change while a request body is still arriving. Check
      // again before dispatching any action, particularly /youtube/start.
      if (!owner.owns(req)) return res.writeHead(423).end()
      const body = Buffer.concat(parts)
      if (req.url === '/seo') {
        const cancel = new AbortController()
        res.once('close', () => cancel.abort())
        const draft = await searchCopy(body, cancel.signal)
        if (res.destroyed) return
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(draft))
      }
      if (req.url === '/youtube/start') {
        const clip = intro.current()
        const reviewed = JSON.parse(body.toString()).introId ?? null
        if (reviewed !== (clip?.id ?? null) || (clip?.enabled && clip.unavailable)) return res.writeHead(412).end()
      }
      const value = await youtube(req.url.slice(9), body)
      if (req.url === '/youtube/state') Object.assign(value, { localWriter: hasLocalWriter() })
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    if (req.url?.startsWith('/watch/') || req.url?.startsWith('/sound/')) owner.trackRelay(res)
    return await screenRequest(req, res)
  } catch (error) {
    if (!res.headersSent) res.writeHead(error instanceof StaleAccount ? 409 : 503)
    res.end()
  }
}).listen(41783, '127.0.0.1', () => {
  void startYouTube()
  console.log('Evani Live studio http://' + host + '/')
})
