// This hidden window receives one dedicated channel and has no access to the studio API.
const { ipcRenderer } = require('electron')
ipcRenderer.once('evani:camera-port', (event) => {
  window.postMessage('evani:camera-port', '*', event.ports)
})
