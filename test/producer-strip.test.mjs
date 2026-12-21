import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: ['src/main/liveStripCore.ts'], platform: 'node', bundle: true, write: false, format: 'esm' })
const { STRIP_PAGE_HTML: html, stripActionOf, stripFeedOf } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'))

// Run the actual inline WebView code in isolation, including click handlers and timeouts.
// Feed the same JSON messages that WebView2 sends, without starting a studio or a browser.
function panel() {
  const timers = new Map()
  class Node {
    children = []
    attrs = {}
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
    appendChild(n) { this.children.push(n) }
    append(...ns) { this.children.push(...ns) }
    addEventListener(name, fn) { this.events[name] = fn }
    click() { if (!this.disabled) this.events.click() }
    setAttribute(k,v) { this.attrs[k] = v }
    querySelector(selector) { return this.children.find(n => n.className === selector.slice(1)) }
    getBoundingClientRect() { return { top:0, bottom:100 } }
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
    addEventListener() {},
    getElementById: id => ids[id],
    createElement: () => new Node(),
    querySelectorAll: selector => selector === '#tabs button' ? tabs : []
  }
  const window = { addEventListener() {}, __sent: [] }
  vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    window, document, requestAnimationFrame() {}, setInterval() {},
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
  function draw(patch, live = true) {
    Object.assign(view, patch)
    window.__draw(stripFeedOf({
      live, status: live ? 'Live' : 'Starting', chat: [], names: [], deck: [], fullscreen: false,
      chatOpen: true, tools, producer: patch === null ? undefined : view
    }))
  }
  function sent() {
    const request = stripActionOf(JSON.parse(JSON.stringify(window.__sent.pop())))
    assert.equal(request.type, 'producer')
    return request.action
  }
  draw()
  return { ids, draw, sent, timers, messages: window.__sent }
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
