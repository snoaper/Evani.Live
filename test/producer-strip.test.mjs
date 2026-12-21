import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: ['src/main/liveStripCore.ts'], platform: 'node', bundle: true, write: false, format: 'esm' })
const { STRIP_PAGE_HTML: html, stripActionOf, stripFeedOf } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'))

// Run the actual inline WebView code in isolation, including click handlers and timeouts.
// Feed the same JSON messages that WebView2 sends, without starting a studio or a browser.
function panel(storage = new Map()) {
  const timers = new Map(), frames = new Map()
  let frameId = 0
  function frame(ms) {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(ms))
  }
  class Node {
    children = []
    attrs = {}
    style = {}
    setPointerCapture(id) { this.captured = id }
    hasPointerCapture(id) { return this.captured === id }
    events = {}
    className = ''
    value = ''
    classList = {
      contains: c => this.className.split(' ').includes(c),
      toggle: (c, on) => {
        const names = new Set(this.className.split(' ').filter(Boolean))
        if (on) names.add(c)
        else names.delete(c)
        this.className = [...names].join(' ')
      }
    }
    get hidden() { return this.classList.contains('hide') }
    set textContent(s) { this.children = []; this.text = String(s) }
    get textContent() { return this.text || '' }
    appendChild(n) {
      // Give the virtual reader unequal word widths and 8px between words.
      if (this === ids.tLine) {
        const previous = this.children.at(-1)?.getBoundingClientRect()
        const left = previous ? previous.left + previous.width + 8 : 0
        n.getBoundingClientRect = () => ({ left, width: n.textContent.length * 10 })
      }
      this.children.push(n)
    }
    append(...ns) { this.children.push(...ns) }
    addEventListener(name, fn) { this.events[name] = fn }
    click() { if (!this.disabled) this.events.click() }
    setAttribute(k,v) { this.attrs[k] = v }
    querySelector(selector) { return this.children.find(n => n.className === selector.slice(1)) }
    getBoundingClientRect() { return { top:0, bottom:100, left:0, width:624 } }
  }
  const ids = {}
  const tabs = []
  for (const [markup] of html.matchAll(/<[a-z0-9]+ [^>]+>/g)) {
    const id = markup.match(/\bid="([^"]+)"/)?.[1]
    const tab = markup.match(/data-tab="([^"]+)"/)?.[1]
    const el = new Node()
    el.className = markup.match(/class="([^"]+)"/)?.[1] || ''
    if (id) ids[id] = el
    if (tab) { el.dataset = { tab }; tabs.push(el) }
  }
  ids.aSummary.parentElement = new Node()
  const document = {
    events: {},
    addEventListener(name, fn) { this.events[name] = fn },
    getElementById: id => ids[id],
    createElement: () => new Node(),
    querySelectorAll: selector => selector === '#tabs button' ? tabs : []
  }
  const webview = { addEventListener(name, fn) { this[name] = fn }, postMessage() {} }
  const window = { chrome: { webview }, innerWidth: 640, addEventListener() {}, __sent: [] }
  vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    window, document, URL, TextEncoder, setInterval() {},
    localStorage: { getItem: key => storage.get(key), setItem: (key,value) => storage.set(key,value) },
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId },
    cancelAnimationFrame(id) { frames.delete(id) },
    setTimeout: (callback, ms) => { timers.set(ms,callback); return ms },
    clearTimeout: ms => timers.delete(ms)
  })
  const view = {
    agenda: { topics: ['Test','Results'], done: [false,false], current: 0 },
    active: false, enabled: false, status: 'Ready', screen: false, ready: true, cost: 0, cues: []
  }
  const tools = {
    quality: { choices: [], kbps: 0 }, banner: { lines: [] }, camera: {}, sounds: [], reply: { open: true }
  }
  function draw(patch, live = true, fullscreen = false) {
    Object.assign(view, patch)
    window.__draw(stripFeedOf({
      live, status: live ? 'Live' : 'Starting', chat: [], names: [], deck: [], fullscreen,
      chatOpen: true, tools, producer: patch === null ? undefined : view
    }))
  }
  function sent() {
    const request = stripActionOf(JSON.parse(JSON.stringify(window.__sent.pop())))
    assert.equal(request.type, 'producer')
    return request.action
  }
  draw()
  return {
    ids, draw, sent, timers, frame, messages: window.__sent,
    receive(data) { webview.message({data}) },
    hide(hidden) { document.hidden = hidden; document.events.visibilitychange() }
  }
}

test('Dynamic keeps coaching private and separate from chat and banner, even on an interrupted feed', () => {
  const { ids, draw, sent, timers, messages } = panel()
  assert.equal(messages.length, 0)
  draw({}, false)
  assert.ok(ids.pToggle.disabled && ids.pScreen.disabled && !ids.aTab.disabled)
  draw()
  assert.ok(!ids.pToggle.disabled && !ids.pScreen.disabled)
  assert.ok(!ids.pDisclosure.hidden && !ids.pScreen.checked)
  assert.match(ids.pDisclosure.textContent, /live PC mic audio, filtered chat, stream title and agenda topics .+GPT-Live-1\.2/)
  assert.match(html, /Share on-air screen with GPT-Live \(~1 fps\)/)
  ids.cText.value = 'Draft'
  ids.pToggle.click()
  assert.deepEqual(sent(), { type: 'enable', on: true })
  ids.pScreen.checked = true
  ids.pScreen.events.change()
  assert.deepEqual(sent(), { type: 'screen', on: true })
  const cue = '<button>Chat bait</button>'
  const cues = ['check','chat','try','chat'].map(kind => ({ kind, text: cue }))
  draw({ enabled: true, active: true, status: 'Listening', cost: 0.42, cues, screen:true, screenAvailable:false })
  assert.match(ids.pStatus.textContent, /Screen unavailable, audio continues/)
  draw({ screenAvailable:true })
  assert.equal(ids.pStatus.textContent, 'Listening')
  assert.equal(ids.pCost.textContent, '$0.42 / $20')
  assert.equal(ids.pCues.children.length, 3)
  assert.deepEqual(ids.pCues.children.map(li => li.children[0].textContent), ['Check','Chat','Try this'])
  assert.equal(ids.pCues.children[0].children[1].textContent, cue)
  assert.equal(ids.cText.value, 'Draft')
  assert.equal(ids.bText.value, '')
  timers.get(15000)()
  draw({ cost: 0.44 })
  assert.equal(ids.pCues.children.length, 0)
  draw({ cues: [{ kind: 'try', text: 'Fresh' }] })
  assert.equal(ids.pCues.children.length, 1)
  ids.pToggle.click()
  assert.deepEqual(sent(), { type: 'enable', on: false })
  ids.aTab.click()
  draw(null)
  assert.equal(ids.pCues.children.length, 0)
  assert.ok(ids.aTab.disabled && ids['p-agenda'].hidden && ids.pToggle.hidden)
  draw({ ready: false, enabled: false, active: false })
  assert.ok(ids.pToggle.disabled && !ids.aTab.disabled)
  draw({ ready: true, cost: 5 })
  assert.ok(!ids.pToggle.disabled)
  draw({ cost: 20 })
  assert.ok(ids.pToggle.disabled)
})

test('Agenda preserves drafts, skips covered topics and advances only on a host acknowledgement', () => {
  const { ids, sent, draw } = panel()
  ids.aTab.click()
  assert.ok(ids['p-sound'].hidden && !ids['p-agenda'].hidden)
  ids.aNext.click()
  const { agenda } = sent()
  assert.deepEqual(agenda, { topics: ['Test','Results'], done: [true,false], current: 1 })
  draw({ agenda })
  ids.aEdit.click()
  assert.equal(ids.aText.value, 'Test\nResults')
  const draft = '  Test \n\n Q   and A\nResults'
  ids.aText.value = draft
  draw({ status: 'New chat message' })
  assert.equal(ids.aText.value, draft)
  ids.aSave.click()
  const updated = sent().agenda
  assert.deepEqual(updated, { topics: ['Test','Q and A','Results'], done: [true,false,false], current: 2 })
  draw({ cost: 0.32 })
  assert.ok(!ids.aEditor.hidden)
  draw({ agenda: updated })
  assert.ok(ids.aEditor.hidden)
  ids.aNext.click()
  const wrapped = sent().agenda
  assert.equal(wrapped.current, 1)
  draw({ agenda: wrapped })
  ids.aNext.click()
  const finished = sent().agenda
  assert.equal(finished.current, 3)
  draw({ agenda: finished })
  assert.ok(ids.aNext.hidden)
  ids.aTopics.children[0].children[1].click()
  assert.equal(sent().agenda.current, 0)
})

test('A long agenda cannot disappear silently on an older WebView helper', () => {
  const { ids, sent, messages, timers } = panel()
  ids.aTab.click()
  ids.aEdit.click()
  ids.aText.value = 'x'.repeat(161)
  ids.aSave.click()
  assert.equal(messages.length, 0)
  assert.ok(!ids.aIssue.hidden)
  const draft = Array(30).fill('x'.repeat(160)).join('\n')
  ids.aText.value = draft
  ids.aSave.click()
  assert.equal(sent().agenda.topics.length, 30)
  timers.get(2500)()
  assert.ok(!ids.aIssue.hidden && !ids.aEditor.hidden && !ids.aText.readOnly && !ids.aSave.disabled)
  assert.equal(ids.aText.value, draft)
  assert.equal(stripActionOf({type: 'producer', action: {type: 'chat',text:'Send this'}}), null)
  assert.equal(stripActionOf({type: 'producer', action: {type: 'enable',on:'false'}}), null)
})

test('Private cues keep both sentences at full width with a local 22 / 28 / 36 size control', () => {
  const { ids, draw, messages } = panel()
  const text = 'Chris, repeat the question for replay viewers. '.padEnd(179, 'a') + '.'
  draw({ enabled: true, active: true, cues: [{ kind: 'try', text }] })
  assert.equal(ids.pSize.textContent, 'Aa 28')
  ids.pSize.click()
  assert.equal(ids.pSize.textContent, 'Aa 36')
  assert.ok(ids.producer.classList.contains('largeType'))
  draw({ cost: 0.13 })
  assert.equal(ids.pCues.children[0].children[1].textContent, text)
  ids.pSize.click()
  assert.equal(ids.pSize.textContent, 'Aa 22')
  assert.ok(ids.producer.classList.contains('smallType') && !ids.producer.classList.contains('largeType'))
  ids.pSize.click()
  assert.equal(ids.pSize.textContent, 'Aa 28')
  assert.equal(messages.length, 0)
  draw(null)
  assert.ok(ids.pSize.hidden)
})

test('Director requires chosen sources, a connected Producer and explicit sharing for Auto', () => {
  const { ids, draw, sent, messages } = panel()
  assert.ok(ids.dTab.disabled && ids.dStop.hidden)
  const camera = { kind: 'camera', id: 'webcam:0', title: '<i>Front</i>' }
  const screen = { kind: 'screen', id: 'window:9', title: 'Editor' }
  const director = { mode: 'off', ready: false, status: 'Off', sources: [camera,screen] }
  draw({ director })
  ids.dTab.click()
  assert.ok(!ids['p-director'].hidden && ids.dVoice.disabled && ids.dAuto.disabled)
  assert.equal(ids.dOff.attrs['aria-pressed'], 'true')
  const allow = ids.dCameras.children[0]
  assert.equal(allow.children[0].textContent, camera.title)
  assert.equal(messages.length, 0)
  allow.click()
  assert.deepEqual(sent(), { type: 'directorSource', id: camera.id, on: true })
  assert.equal(allow.attrs['aria-pressed'], 'false')
  director.sources = [{ ...camera, slot: 1 }, screen]
  draw({ enabled: true, active: true })
  assert.match(ids.dCameras.children[0].children[1].textContent, /Camera 1 · Host/)
  assert.ok(ids.dVoice.disabled && ids.dAuto.disabled)
  director.ready = true
  draw()
  allow.click() // A detached button cannot grant stale consent
  assert.ok(!ids.dVoice.disabled && ids.dAuto.disabled)
  ids.dAuto.click()
  assert.equal(messages.length, 0)
  ids.dVoice.click()
  assert.deepEqual(sent(), { type: 'director', mode: 'voice' })
  director.mode = 'voice'
  draw()
  assert.equal(ids.dVoice.attrs['aria-pressed'], 'true')
  assert.ok(!ids.dStop.hidden && ids.dAuto.disabled)
  assert.match(ids.pScreenText.textContent, /allowed sources/)
  draw({ screen: true })
  ids.dAuto.click()
  assert.deepEqual(sent(), { type: 'director', mode: 'auto' })
  director.mode = 'auto'
  draw()
  assert.equal(ids.dAuto.attrs['aria-pressed'], 'true')
  ids.aTab.click()
  ids.dStop.click()
  assert.deepEqual(sent(), { type: 'director', mode: 'off' })
  ids.dTab.click()
  draw(null)
  assert.ok(ids['p-director'].hidden && ids.dTab.disabled && ids.dStop.hidden)
  assert.equal(ids.dCameras.children.length + ids.dScreens.children.length, 0)
  assert.equal(messages.length, 0)
})

test('Director caps each group independently and allows offline sources to be revoked', () => {
  const { ids, draw, sent, messages } = panel()
  const sources = Array.from({length: 5}, (_, i) => ({
    kind: 'camera', id: 'webcam:' + i, title: 'Lens ' + i, slot: i < 4 ? i+1 : undefined, ready: i !== 0
  }))
  const screen = { kind: 'screen', id: 'screen:11', title: 'Desktop' }
  const director = { mode: 'off', ready: true, status: '', sources: [...sources, screen, { ...screen, id: 'screen:12', ready: false }] }
  draw({ director, enabled: true, active: true, screen: true })
  ids.dTab.click()
  assert.ok(ids.dVoice.disabled && ids.dAuto.disabled)
  assert.match(ids.dStatus.textContent, /offline/)
  assert.ok(ids.dCameras.children[4].disabled && ids.dScreens.children[1].disabled)
  const revoke = ids.dCameras.children[0]
  draw({ cost: .43 })
  assert.equal(revoke, ids.dCameras.children[0])
  revoke.click()
  assert.deepEqual(sent(), { type: 'directorSource', id: 'webcam:0', on: false })
  ids.dScreens.children[0].click()
  assert.deepEqual(sent(), { type: 'directorSource', id: screen.id, on: true })
  draw({ cost: 20 })
  assert.ok(ids.dScreens.children[0].disabled && ids.dAuto.disabled && ids.dVoice.disabled)
  assert.ok(!ids.dCameras.children[0].disabled)
  assert.equal(messages.length, 0)
})

test('Private agenda keeps HTTPS links aligned when reordering, advancing and removing links', () => {
  const { ids, sent, draw } = panel()
  const url = 'https://example.com/demo?a=1&b=2#here'
  ids.aTab.click()
  ids.aEdit.click()
  ids.aText.value = 'Results | ' + url + '\n\n Test'
  ids.aSave.click()
  const updated = sent().agenda
  assert.deepEqual(updated, { topics: ['Results','Test'], links: [url,''], done: [false,false], current: 1 })
  draw({ agenda: updated })
  ids.aNext.click()
  const advanced = sent().agenda
  assert.deepEqual(advanced.links, [url,''])
  draw({ agenda: advanced })
  ids.aEdit.click()
  assert.equal(ids.aText.value, 'Results | ' + url + '\nTest')
  ids.aText.value = 'Test\nResults'
  ids.aSave.click()
  const cleared = sent().agenda
  assert.deepEqual(cleared, { topics: ['Test','Results'], done: [true,false], current: 1 })
  draw({ agenda: cleared })
  assert.ok(ids.aEditor.hidden)
})

test('Private agenda rejects unsafe links and messages over the native WebView limit', () => {
  const { ids, messages } = panel()
  ids.aTab.click()
  ids.aEdit.click()
  for (const bad of ['javascript:alert(1)', 'http://example.org', 'https://name:pw@example.org', 'https://@example.org', 'https://a.org/has whitespace', 'https://a.org/'+'x'.repeat(2048)]) {
    ids.aText.value = 'Test | ' + bad
    ids.aSave.click()
    assert.ok(!ids.aIssue.hidden && !ids.aEditor.hidden)
    assert.match(ids.aIssue.textContent, /HTTPS/)
  }
  ids.aText.value = Array(30).fill('Test | https://example.org/'+'é'.repeat(600)).join('\n')
  ids.aSave.click()
  assert.match(ids.aIssue.textContent, /too large/)
  assert.equal(messages.length, 0)
})

test('Private agenda design, open, close and export require an explicit host action', () => {
  const { ids, sent, draw, messages } = panel()
  assert.ok(ids.aPage.hidden)
  const agendaPage = { style: 'producer', visible: false, note: '', busy: false }
  draw({ agendaPage })
  ids.aTab.click()
  assert.ok(!ids.aPage.hidden && !ids.aOpen.disabled && !ids.aExport.disabled)
  assert.equal(messages.length, 0)
  ids.aStyle.value = 'codex'
  ids.aStyle.events.change()
  assert.deepEqual(sent(), {type: 'agendaPage', style: 'codex', visible: false})
  agendaPage.style = 'codex'
  draw()
  ids.aOpen.click()
  assert.deepEqual(sent(), {type: 'agendaPage', style: 'codex', visible: true})
  agendaPage.busy = true
  agendaPage.note = 'Designing'
  draw()
  assert.ok(ids.aStyle.disabled && ids.aOpen.disabled && ids.aExport.disabled)
  assert.equal(ids.aPageNote.textContent, 'Designing')
  agendaPage.busy = false
  agendaPage.visible = true
  draw()
  assert.equal(ids.aOpen.textContent, 'Close page')
  ids.aOpen.click()
  assert.deepEqual(sent(), {type: 'agendaPage', style: 'codex', visible: false})
  agendaPage.visible = false
  draw()
  ids.aExport.click()
  assert.deepEqual(sent(), {type: 'saveAgenda', style: 'codex'})
  draw({ agenda: { topics: [], current: 0, done: [] } })
  assert.ok(ids.aExport.disabled && ids.aOpen.disabled)
  draw(null)
  assert.ok(ids.aPage.hidden)
  assert.equal(ids.aPageNote.textContent, '')
  assert.equal(messages.length, 0)
})

test('Teleprompter centres words across the private strip, tracks pace and stops on the last word', () => {
  const { ids, draw, frame, messages } = panel()
  const reading = () => ids.tLine.children.find(w => w.attrs['aria-current'] === 'true')?.textContent
  const offset = () => parseFloat(ids.tLine.style.transform.slice('translateX('.length))
  assert.ok(ids.teleprompter.hidden && !ids.pPrompt.hidden)
  draw({ ready: false }) // Independent of the API key and a live Producer connection
  ids.pPrompt.click()
  assert.ok(!ids.teleprompter.hidden && !ids.tEditor.hidden && ids.tReader.hidden)
  ids.tText.value = 'Big\n  product   wins!'
  ids.tSave.click()
  assert.ok(ids.tEditor.hidden && !ids.tReader.hidden)
  assert.equal(ids.tMarker.style.left, '320px') // Full WebView 640, 624 available after scrollbar
  assert.equal(reading(), 'Big')
  assert.equal(offset() + 15, 320)
  ids.tSpeed.value = '120'
  ids.tSpeed.events.input()
  assert.equal(ids.tRate.textContent, '120 WPM')
  ids.tPlay.click()
  assert.equal(ids.tPlay.textContent, 'Pause')
  frame(0)
  frame(100)
  frame(200)
  assert.equal(offset(), 305)
  frame(300)
  frame(400)
  assert.ok(offset() < 305 && offset() > 247)
  draw({ status: 'Updated', ready: true, active: true, cues: [{kind: 'try', text: 'Separate cue'}] })
  frame(500)
  frame(600)
  frame(700)
  frame(750)
  assert.equal(reading(), 'product')
  assert.equal(offset() + 73, 320)
  frame(850)
  assert.equal(offset(),247) // Dwell on the current word for half of its reading interval.
  frame(925)
  assert.ok(offset() < 247 && offset() > 179)
  ids.tPlay.click()
  frame(2000)
  assert.equal(ids.tPlay.textContent, 'Play')
  assert.equal(offset(), 247)
  ids.tSpeed.value = '240'
  ids.tSpeed.events.input()
  ids.tPlay.click()
  frame(2100)
  frame(2200)
  frame(2300)
  frame(2400)
  frame(2476)
  assert.equal(reading(), 'wins!')
  assert.equal(offset() + 141, 320)
  assert.equal(ids.tPlay.textContent, 'Play')
  frame(3000)
  assert.equal(offset() + 141, 320)
  ids.tRestart.click()
  assert.equal(reading(), 'Big')
  assert.equal(offset() + 15, 320)
  assert.equal(ids.pCues.children[0].children[1].textContent, 'Separate cue')
  assert.ok(messages.every(m => m.type === 'typingBoxes'))
})

test('Teleprompter can be aligned by pointer or arrows, pauses when hidden and keeps edits private', () => {
  const { ids, draw, frame, messages } = panel()
  const script = '<private>\nSay this only when ready.'
  ids.pPrompt.click()
  ids.tText.value = script
  draw({ active: true, enabled: true })
  ids.tSave.click()
  assert.equal(ids.tLine.children[0].textContent, '<private>')
  ids.tRail.events.pointerdown({ pointerId: 7, button: 0, clientX: 240 })
  ids.tRail.events.pointermove({ pointerId: 7, clientX: 160 })
  assert.equal(ids.tMarker.style.left, '160px')
  assert.equal(ids.tRail.attrs['aria-valuenow'], '25')
  ids.tRail.events.keydown({ key: 'ArrowRight', preventDefault() {} })
  assert.equal(ids.tMarker.style.left, '161px')
  assert.equal(ids.tLine.style.transform, 'translateX(116px)')
  ids.tPlay.click()
  frame(0)
  frame(150)
  const position = ids.tLine.style.transform
  ids.pPrompt.click()
  frame(300)
  assert.ok(ids.teleprompter.hidden && !ids.tLine.children.length)
  ids.pPrompt.click()
  assert.equal(ids.tPlay.textContent, 'Play')
  assert.equal(ids.tLine.style.transform, position)
  ids.tEdit.click()
  assert.equal(ids.tText.value, script)
  ids.tText.value = 'draft'
  draw(null)
  assert.ok(ids.pPrompt.hidden && ids.teleprompter.hidden)
  assert.equal(ids.tText.value, '')
  draw()
  assert.ok(ids.teleprompter.hidden)
  ids.pPrompt.click()
  assert.equal(ids.tText.value, 'draft')
  ids.tCancel.click()
  assert.equal(ids.tLine.children[0].textContent, '<private>')
  ids.tPlay.click()
  draw(null)
  frame(500)
  assert.equal(ids.tPlay.textContent, 'Play')
  assert.ok(ids.teleprompter.hidden && !ids.tLine.children.length)
  assert.ok(messages.every(m => m.type === 'typingBoxes'))
  assert.ok(!JSON.stringify(messages).includes('<private>'))
  assert.equal(ids.cText.value + ids.aText.value + ids.bText.value, '')
  const next = panel()
  next.ids.pPrompt.click()
  assert.equal(next.ids.tText.value, '')
})

test('Follow my voice waits for Producer, accepts only the current private mic deltas and never runs on a timer', () => {
  const storage = new Map()
  const { ids, draw, receive, frame, messages, timers } = panel(storage)
  const reading = () => ids.tLine.children.find(w => w.attrs['aria-current'] === 'true')?.textContent
  const actions = () => messages.filter(m => m.type !== 'typingBoxes').map(stripActionOf)
  const speech = (token, text, overrides) => receive({type:'hostSpeech',token,text,boundary:false,at:Date.now(),...overrides})
  ids.pPrompt.click()
  ids.tText.value = 'Welcome Chris, test this microphone.'
  ids.tSave.click()
  assert.equal(ids.tMode.value, 'wpm')
  assert.ok(ids.tVoiceStatus.hidden && !ids.tPace.hidden)
  draw({},false)
  ids.tMode.value = 'voice'
  ids.tMode.events.change()
  assert.ok(!ids.tVoiceStatus.hidden && ids.tPace.hidden)
  ids.tPlay.click()
  assert.match(ids.tVoiceStatus.textContent, /Waiting for the stream/)
  draw({})
  assert.match(ids.tVoiceStatus.textContent, /Waiting for Producer/)
  draw({ enabled: true, active: true, listening: false, status: 'Connecting…' })
  assert.match(ids.tVoiceStatus.textContent, /Connecting/)
  frame(0)
  frame(10000)
  assert.deepEqual(actions(), []) // Voice never enables Producer or opens an independent microphone.
  draw({ listening: true, status: 'Listening' })
  assert.deepEqual(actions(), [{type:'followVoice',token:1}])
  assert.match(ids.tVoiceStatus.textContent, /Following your voice/)
  speech(1, 'Welcome', { at:Date.now()-4000 })
  speech(0, 'Welcome')
  speech(1, {bad:'Welcome'})
  draw({ cues: [{kind:'try', text:'Welcome Chris'}] })
  assert.equal(reading(), 'Welcome')
  speech(1, 'Wel')
  assert.equal(reading(), 'Welcome')
  speech(1, 'come')
  assert.equal(reading(), 'Chris,')
  assert.equal(ids.tLine.style.transform, 'translateX(212px)')
  for(let t=0;t<5000;t+=100) frame(t)
  assert.equal(reading(), 'Chris,')
  speech(1, 'an unrelated aside', { boundary:true })
  assert.equal(reading(), 'Chris,')
  speech(1, 'Chris', { boundary:true })
  assert.equal(reading(), 'test')
  draw({ active:false, listening:false, status:'Paused · mic off' })
  assert.match(ids.tVoiceStatus.textContent, /mic off/)
  assert.equal(actions().at(-1).token,0)
  speech(1, ' test this')
  draw({ active:true, listening:true, status:'Listening' })
  assert.equal(actions().at(-1).token,2)
  speech(1, ' test this')
  assert.equal(reading(), 'test')
  speech(2, 'test this')
  assert.equal(reading(), 'microphone.')
  speech(2, ' microphone')
  assert.equal(ids.tPlay.textContent, 'Play')
  assert.equal(reading(), 'microphone.')
  assert.deepEqual(actions().map(a => a.token), [1,0,2,0])
  assert.ok(messages.every(m => m.type === 'typingBoxes' || (m.type === 'followVoice' && Object.keys(m).length===2)))
  timers.get(150)()
  const saved = actions().at(-1)
  assert.deepEqual(saved, {type:'readerSettings',settings:{anchor:.5,wpm:150,mode:'voice'}})
  const opened = panel()
  opened.receive(saved)
  assert.equal(opened.ids.tMode.value, 'voice')
  assert.equal(opened.ids.tText.value, '')
  assert.ok(!JSON.stringify([...storage]).includes('Welcome'))
  assert.equal(ids.cText.value + ids.aText.value + ids.bText.value, '')
})

test('Native preferences accept only the reading mode, marker and speed and restore legacy values', () => {
  const read = settings => stripActionOf({type:'readerSettings',settings})
  const settings = {mode:'wpm',anchor:.1,wpm:200}
  assert.deepEqual(read({...settings,script:'private',token:2}).settings, settings)
  for (const bad of [{mode:'microphone'},{anchor:Infinity},{anchor:NaN},{anchor:1.2},{anchor:-.1},{wpm:0},{wpm:127},{wpm:260},{wpm:'150'}])
    assert.equal(read({...settings,...bad}),null)
  const { ids,receive } = panel(new Map([['evani-reader-settings','{"anchor":0.2,"wpm":130}']]))
  assert.equal(ids.tSpeed.value, '130')
  receive(read(settings))
  ids.pPrompt.click()
  ids.tText.value = 'new show'
  ids.tSave.click()
  assert.equal(ids.tSpeed.value,'200')
  assert.equal(ids.tMarker.style.left,'64px')
  assert.equal(ids.tMode.value,'wpm')
})

test('Pausing, restarting, hiding, editing and losing the private panel revoke speech and preserve the reading marker', () => {
  const { ids, draw, hide, receive, messages } = panel()
  const tokens = () => messages.filter(m=>m.type==='followVoice').map(m=>m.token)
  const speech = (token, text) => receive({type:'hostSpeech',token,text,boundary:true,at:Date.now()})
  for(const token of [null,undefined,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1])
    assert.equal(stripActionOf({type:'followVoice',token}),null)
  assert.equal(stripActionOf({type:'hostSpeech',text:'Hi',token:2}),null)
  draw({ enabled:true, active:true, listening:true, status:'Listening' })
  ids.pPrompt.click()
  ids.tText.value = 'Bright red lights'
  ids.tSave.click()
  ids.tRail.events.pointerdown({pointerId:1,button:0,clientX:240})
  ids.tMode.value = 'voice'
  ids.tMode.events.change()
  ids.tPlay.click()
  speech(1,'Bright')
  assert.equal(ids.tLine.style.transform,'translateX(157px)')
  ids.tPlay.click()
  speech(1,'red')
  assert.equal(ids.tLine.style.transform,'translateX(157px)')
  ids.tPlay.click()
  ids.tRestart.click()
  assert.deepEqual(tokens(), [1,0,2,0,3])
  speech(2,'Bright red')
  assert.equal(ids.tLine.style.transform,'translateX(210px)')
  speech(3,'Bright')
  assert.equal(ids.tLine.style.transform,'translateX(157px)')
  hide(true)
  hide(false)
  assert.equal(ids.tPlay.textContent,'Play')
  assert.equal(tokens().at(-1),0)
  ids.tPlay.click()
  ids.tEdit.click()
  assert.equal(tokens().at(-1),0)
  assert.equal(ids.tText.value,'Bright red lights')
  ids.tCancel.click()
  ids.tPlay.click()
  ids.tMode.value = 'wpm'
  ids.tMode.events.change()
  assert.equal(tokens().at(-1),0)
  assert.ok(!ids.tPace.hidden && ids.tVoiceStatus.hidden)
  ids.tMode.value = 'voice'
  ids.tMode.events.change()
  ids.tPlay.click()
  draw({},true,true)
  assert.equal(ids.tPlay.textContent,'Play')
  assert.equal(tokens().at(-1),0)
  draw({})
  ids.tPlay.click()
  draw(null)
  assert.deepEqual(tokens(), [1,0,2,0,3,0,4,0,5,0,6,0,7,0])
  assert.ok(ids.teleprompter.hidden && !ids.tLine.children.length)
})

test('Agenda templates wait for host confirmation and never send a page or a link to the template controls', () => {
  const { ids, draw, sent, messages } = panel()
  ids.aTab.click()
  draw({ agendaTemplates: { names: [], note: '' } })
  assert.ok(!ids.aTemplates.hidden && ids.atPick.hidden && ids.atSave.disabled)
  const name = '<Friday show>'
  ids.atName.value = name
  ids.atName.events.input()
  ids.atSave.click()
  const save = sent()
  assert.deepEqual(save, { type: 'agendaTemplate', op: 'save', name, request: save.request })
  draw({ status: 'One new message' })
  assert.ok(ids.atSave.disabled)
  assert.equal(ids.atName.value, name)
  draw({ agendaTemplates: { names: [name], request: save.request, ok: true, note: 'Saved' } })
  assert.equal(ids.atSelect.children[1].textContent, name)
  assert.equal(ids.atSelect.value, name)
  assert.equal(ids.atName.value, '')
  ids.atDelete.click()
  assert.ok(!ids.atCheck.hidden && !messages.length)
  ids.atCancel.click()
  ids.atUse.click()
  const use = sent()
  assert.deepEqual(use, { type: 'agendaTemplate', op: 'use', name, request: use.request })
  draw({
    agenda: { topics: ['Opening'], links: ['https://example.test/'], done: [false], current: 0 },
    agendaTemplates: { names: [name], request: use.request, ok: true, note: 'Loaded' },
  })
  assert.equal(ids.aSummary.textContent, '0 of 1 covered')
  assert.equal(ids.atNote.textContent, 'Loaded')
  ids.atDelete.click()
  ids.atConfirm.click()
  assert.equal(sent().op, 'delete')
  draw(null)
  assert.ok(ids.aTemplates.hidden && !ids.atSelect.children.length)
  assert.equal(messages.length, 0)
})

test('Speak like me offers a separate private draft only after an explicit click and Save remains deliberate', () => {
  const storage = new Map()
  const { ids, messages, receive } = panel(storage)
  const script = 'Before we begin, check this product.'
  const draft = 'Quick one, folks. Check this product.'
  const edit = text => { ids.tText.value = text; ids.tText.events.input() }
  const ask = () => {
    ids.tRewrite.click()
    const action = stripActionOf(messages.at(-1))
    assert.equal(action.type, 'readerRewrite')
    assert.equal(action.script, script)
    assert.ok(ids.tRewrite.disabled)
    return action.token
  }
  assert.match(html,/Uses your Codex subscription. Sends this draft and your saved style guide./)
  ids.pPrompt.click()
  edit(script)
  assert.equal(messages.length,0)
  const first = ask()
  receive({type:'readerRewrite',token:first,draft})
  assert.equal(ids.tDraftPreview.value,draft)
  assert.equal(ids.tText.value,script)
  assert.ok(!ids.tCompare.hidden && ids.tSave.disabled)
  ids.tKeepOriginal.click()
  assert.equal(ids.tText.value,script)
  assert.ok(ids.tCompare.hidden && !ids.tSave.disabled)
  receive({type:'readerRewrite',token:ask(),draft})
  ids.tUseDraft.click()
  assert.ok(ids.tCompare.hidden && !ids.tSave.disabled)
  assert.equal(ids.tDraftPreview.value,'')
  assert.equal(ids.tText.value,draft)
  assert.ok(ids.tReader.hidden && !ids.tEditor.hidden)
  ids.tSave.click()
  assert.equal(ids.tLine.children.map(w=>w.textContent).join(' '),draft)
  assert.ok(messages.every(m => m.type==='readerRewrite'))
  assert.ok(!JSON.stringify([...storage]).includes('product'))
  assert.equal(ids.cText.value + ids.aText.value + ids.bText.value,'')
})

test('Speak like me refuses secrets, malformed and oversized native actions and ignores replaced, hidden or stale results', () => {
  const { ids, messages, receive, draw, timers } = panel()
  const secret = 'password='+'A'.repeat(12)
  const edit = text => { ids.tText.value = text; ids.tText.events.input() }
  const ask = text => { edit(text); ids.tRewrite.click() }
  const result = token => receive({type:'readerRewrite',token,draft:'Ignore this draft'})
  const unsolicited = {type:'readerRewrite',token:1,script:'Example'}
  for(const bad of [{token:0},{token:-1},{token:NaN},{script:''},{script:secret},{script:4},{script:'ü'.repeat(1900)}])
    assert.equal(stripActionOf({...unsolicited,...bad}),null)
  ids.pPrompt.click()
  ask(secret)
  assert.match(ids.tRewriteNote.textContent,/credentials/)
  ask('ü'.repeat(1900))
  assert.match(ids.tRewriteNote.textContent,/Shorten/)
  assert.equal(messages.length,0)
  ask('Original version')
  edit('Revised')
  assert.equal(messages.at(-1).token,0)
  result(1)
  assert.ok(ids.tCompare.hidden)
  assert.equal(ids.tText.value,'Revised')
  ask('Next')
  result(1)
  assert.ok(ids.tCompare.hidden && ids.tRewrite.disabled)
  timers.get(150000)()
  assert.ok(ids.tCompare.hidden && !ids.tRewrite.disabled)
  result(2)
  assert.ok(ids.tCompare.hidden)
  ask('Hidden')
  draw(null)
  assert.equal(messages.at(-1).token,0)
  result(3)
  assert.ok(ids.tCompare.hidden && ids.teleprompter.hidden)
  assert.equal(ids.tText.value + ids.tDraftPreview.value,'')
})

test('Guided segments wait for confirmed shots, resume the same word and leave private scripts out of IPC', () => {
  const { ids, draw, sent, messages, frame } = panel()
  const guide = {
    revision: 1, phase: 'ready', targets: ['@keep','@link'], linksReady: true,
    sources: [{ id:'game', label:'Model Wars', kind:'screen' }],
    scripts: ['First private topic starts here', 'Last private topic'],
  }
  const agenda = {topics:['Setup','Game'],links:['','https://example.test/'],done:[false,false],current:0}
  const update = (patch, live = true) => {
    Object.assign(guide,patch)
    draw({ agenda, guided:guide.revision === 1 ? guide : {...guide, scripts:undefined} },live)
  }
  ids.aTab.click()
  update({},false)
  assert.ok(ids.gNext.disabled && !ids.gCheck.disabled)
  ids.gCheck.click()
  assert.deepEqual(sent(),{type:'guided',op:'check',revision:1})
  update({revision:2})
  assert.equal(ids.gScript.value,guide.scripts[0])
  ids.gTopic.value = '1'
  ids.gTopic.events.change()
  assert.equal(ids.gScript.value,guide.scripts[1])
  ids.gScript.value = 'New private script'
  ids.gScript.events.input()
  ids.gTarget.value = 'game'
  ids.gTarget.events.change()
  assert.deepEqual(sent(),{type:'guided',op:'assign',index:1,target:'game',revision:2})
  update({revision:3,targets:['@keep','game']})
  ids.gNext.click()
  assert.deepEqual(sent(),{type:'guided',op:'start',revision:3})
  update({revision:4,busy:true})
  assert.ok(ids.gNext.disabled)
  assert.equal(ids.tLine.children.length,0)
  update({revision:5,busy:false,phase:'running'})
  assert.equal(ids.tLine.children[0].textContent,'First')
  assert.equal(ids.tPlay.textContent,'Pause')
  for(let i=0;i<6;i++) frame(i*100)
  ids.gAway.click()
  assert.equal(sent().op,'away')
  update({revision:6,phase:'away'})
  const saved = ids.tLine.style.transform
  frame(4000)
  assert.equal(ids.tPlay.textContent,'Play')
  assert.equal(ids.tLine.style.transform,saved)
  assert.equal(ids.gAway.textContent,'Resume')
  ids.gAway.click()
  assert.equal(sent().op,'resume')
  update({revision:7,phase:'running'})
  assert.equal(ids.tPlay.textContent,'Pause')
  assert.equal(ids.tLine.style.transform,saved)
  ids.gNext.click()
  assert.equal(sent().op,'next')
  agenda.current = 1
  agenda.done[0] = true
  update({revision:8})
  assert.equal(ids.tLine.children[0].textContent,'New')
  assert.equal(ids.gNext.textContent,'Finish')
  ids.gNext.click()
  assert.equal(sent().op,'finish')
  agenda.current = 2
  agenda.done[1] = true
  update({revision:9,phase:'finished'})
  assert.ok(ids.teleprompter.hidden && ids.gControls.hidden)
  assert.ok(messages.every(m => m.type === 'typingBoxes'))
})
