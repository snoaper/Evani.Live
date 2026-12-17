import { BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { studioWindow } from './liveStream'
const wait = (n: number) => new Promise((resolve) => setTimeout(resolve, n))
export async function checkWindow(win: BrowserWindow, dir: string) {
  const js = (s: string) => win.webContents.executeJavaScript(s)
  const report = []
  for (let i = 0; i < 80; i++) {
    if (await js("!!document.querySelector('.live-panel')")) break
    await wait(100)
  }
  if (process.env.EVANI_TEST_FEED === '1') {
    // On a fresh Windows install the encoder probes can take longer than the
    // preview itself. Wait for the studio to finish those checks first.
    const tool = await js(`(async () => {
      const {id} = await window.studio.project()
      let view = await window.studio.liveView(id)
      for (let i=0; i<120 && view.tool.state==='checking'; i++) {
        await new Promise(resolve => setTimeout(resolve, 500))
        view = await window.studio.liveView(id)
      }
      return view.tool
    })()`)
    for (let i = 0; i < 600; i++) {
      if (await js("!!document.querySelector('.live-stage-feed.on')")) break
      await wait(100)
    }
    const video = await js(
      "(()=>{const c=document.querySelector('.live-stage-feed.on'); if(!c) return null;const p=c.getContext('2d').getImageData(0,20,c.width,1).data;return {width:c.width,height:c.height,colors:new Set(p).size}})()",
    )
    fs.writeFileSync(path.join(dir, 'feed.json'), JSON.stringify({ tool, ...video }))
  }
  for (const width of [1280, 700, 2560]) {
    win.setContentSize(width, Math.max(800, width / 2))
    for (const tab of ['studio', 'project', 'computer']) {
      await js("document.querySelector('[data-test=live-tab-" + tab + "]')?.click()")
      await wait(350)
      const state = await js(
        "(()=>{const p=document.querySelector('.live-panel');return {width:innerWidth,tab:p?.dataset.tab,overflow:p?p.scrollWidth-p.clientWidth:-1,words:document.body.innerText.slice(0,200)}})()",
      )
      report.push(state)
      fs.writeFileSync(path.join(dir, tab + '-' + width + '.png'), (await win.webContents.capturePage()).toPNG())
      if (tab === 'computer') {
        await js("document.querySelector('[data-test=lsu-youtube]')?.scrollIntoView({block:'center'})")
        await wait(120)
        const ready = await js(`(() => {
          const button = document.querySelector('[data-test=live-yt-signin]')
          const panel = document.querySelector('.google-panel')
          const key = document.querySelector('[data-test=live-yt-key-input]')
          return {
            caption: button?.textContent?.trim(),
            overflow: panel && panel.scrollWidth - panel.clientWidth,
            visible: !!button && button.checkVisibility() && button.getBoundingClientRect().bottom <= innerHeight,
            keyCollapsed: !!key && key.closest('details')?.open === false && !key.checkVisibility()
          }
        })()`)
        if (ready.caption !== 'Connect Google' || ready.overflow > 1 || !ready.visible || !ready.keyCollapsed)
          fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Google connection panel at ' + width + ' ' + JSON.stringify(ready) + '\n')
        fs.writeFileSync(path.join(dir, 'google-' + width + '.png'), (await win.webContents.capturePage()).toPNG())
      }
    }
  }
  const group = await js(`(async () => {
    const wait = () => new Promise(resolve => setTimeout(resolve, 70))
    const until = async check => {
      for (let i=0; i<35; i++) {
        if (check()) return true
        await wait()
      }
      return false
    }
    document.querySelector('[data-test=live-tab-group]')?.click()
    if (!await until(() => document.querySelector('[data-test=live-group]')?.checkVisibility())) return 'opening the Group Studio tab'
    const panel = document.querySelector('[data-test=live-group]')
    const name=panel.querySelector('input')
    if (!name || !panel.textContent.includes('Start local rehearsal')) return 'finding the Connect form'
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'Group test')
    name.dispatchEvent(new Event('input',{bubbles:true}))
    const button = text => [...panel.querySelectorAll('button')].find(el => el.textContent === text)
    if (!await until(() => button('Start local rehearsal')?.disabled === false)) return 'enabling local rehearsal'
    button('Start local rehearsal').click()
    if (!await until(() => button('Create room'))) return 'connecting to local rehearsal'
    button('Create room').click()
    if (!await until(() => panel.querySelector('canvas')?.checkVisibility())) return 'creating the room preview'
    if (panel.querySelector('.live-group-count')?.textContent !== '1 / 4') return 'checking room size'
    button('Leave room').click()
    if (!await until(() => button('Create room'))) return 'leaving the room'
    button('Disconnect').click()
    return ''
  })()`)
  if (group) fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Group studio failed while ' + group + '.\n')
  // Exercise the same navigation messages as live_window, including changing
  // pages within a single tab. There is no generic DOM control exposed to MCP.
  for (const [page, target] of [
    ['planner', 'lpl-planner'], ['scripts', 'lsc-scripts'], ['branding','lsu-branding-sheet'],
    ['deck','lsu-deck-sheet'], ['scenes','lsu-scenes-sheet'], ['intro','lsu-intro-sheet'],
    ['apiKey','public-key-panel'], ['mixer','ls-mixer-body'], ['fullPreview','live-stage-big-view'],
    ['studio','live-studio'], ['computer','live-body-computer']
  ]) {
    studioWindow(page)
    const found = await js(`(async () => {
      for (let i=0; i<40; i++) {
        await new Promise(resolve => setTimeout(resolve, 50))
        const el=document.querySelector('[data-test="${target}"]')
        if (el && el.checkVisibility() && (el.tagName !== 'DETAILS' || el.open)) return true
      }
      return false
    })()`)
    if (!found) fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Navigation failed for '+page+'\n')
    if (page === 'planner' && process.env.EVANI_TEST_REQUESTS === '1') {
      const ready = await js(`(async () => {
            const get = name => document.querySelector('[data-test="lpl-'+name+'"]')
            for(let i=0; i<80 && !get('art-calendar')?.naturalWidth; i++) await new Promise(r=>setTimeout(r,50))
            get('art-calendar')?.closest('button')?.click()
            for(let i=0; i<80 && !get('art-editor')?.naturalWidth; i++) await new Promise(r=>setTimeout(r,50))
            return !!get('art-calendar')?.naturalWidth && !!get('art-editor')?.naturalWidth
              && get('art-editor').src === get('art-calendar').src && get('save')?.disabled
          })()`)
      if (!ready) fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Expected saved thumbnail in calendar and editor\n')
      else {
        for (const width of [700, 1280, 2560]) {
          win.setContentSize(width, Math.max(800, width / 2))
          await wait(120)
          const fits = await js(`(() => {
                const image=document.querySelector('[data-test=lpl-art-editor]')
                image.scrollIntoView({block:'center'})
                const row=image.closest('.lpl-thumb-row')
                return image.clientWidth >= 140 && row.scrollWidth <= row.clientWidth + 1
                  && document.querySelector('.lpl').scrollWidth <= document.querySelector('.lpl').clientWidth + 1
              })()`)
          if (!fits) fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Thumbnail layout at ' + width + '\n')
          await wait(120)
          fs.writeFileSync(path.join(dir, 'planner-' + width + '.png'), (await win.webContents.capturePage()).toPNG())
        }
        const enlarged = await js(`(async () => {
              document.querySelector('[data-test=lpl-zoom]').click()
              const d = document.querySelector('[data-test=lpl-viewer]')
              const big = d.querySelector('img')
              await big.decode().catch(()=>{})
              const ok = d.open && big.naturalWidth > 0 && big.clientWidth > document.querySelector('[data-test=lpl-art-editor]').clientWidth
              d.querySelector('button').click()
              return ok && !d.open
            })()`)
        if (!enlarged) fs.appendFileSync(path.join(dir, 'ui-errors.txt'), 'Could not enlarge or dismiss thumbnail\n')
      }
    }
  }
  if (process.env.EVANI_TEST_REQUESTS === '1')
    await js(
      "window.studio.project().then(p=>{window.studio.liveShow(p.id,{op:'draft',value:{note:'Rehearsal draft',plan:{id:'demo-plan',at:Date.now()+3600000}}}); return true})",
    )
  if (process.env.EVANI_TEST_REQUESTS === '1')
    await js(
      "window.studio.project().then(p=>{window.studio.liveBannerAiMake(p.id,{request:'Create a rehearsal card'}).then(r=>document.body.dataset.draft=r.ok && r.draft.preview.startsWith('data:image/png;base64,')?'preview':r.error);return true})",
    )
  fs.writeFileSync(path.join(dir, 'layout.json'), JSON.stringify(report))
  if (process.env.EVANI_TEST_REQUESTS === '1') {
    for (let i = 0; i < 750; i++) {
      const draft = await js('document.body.dataset.draft')
      if (draft) {
        fs.writeFileSync(path.join(dir, 'banner-result.txt'), draft)
        break
      }
      await wait(100)
    }
  }
}
