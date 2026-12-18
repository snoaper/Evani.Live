// A document keeps its identity while Codex moves it between panels. A
// duplicate tab may inherit sessionStorage, so never persist the window ID.
const windowId = crypto.randomUUID()
export const studioHeaders = { 'X-Evani-Studio': '1', 'X-Evani-Window': windowId }

export function senderName() {
  const ua = navigator.userAgent
  if (/Codex|ChatGPT/i.test(ua)) return 'Codex'
  return /Safari\//.test(ua) && !/Chrom(e|ium)\//.test(ua) ? 'Safari' : 'Browser'
}
