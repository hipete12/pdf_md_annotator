/**
 * Platform adapter for Electron (see ./index.js for the interface).
 * This is the only renderer module that may touch Electron or Node APIs.
 */
export function createElectronPlatform() {
  let electron = null
  try {
    electron = require('electron')
  } catch (e) {
    return null
  }
  // Outside Electron, require('electron') resolves to the path of the binary
  if (!electron || !electron.ipcRenderer) return null

  const { ipcRenderer, clipboard } = electron

  return {
    os: process.platform,
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    send: (channel, ...args) => ipcRenderer.send(channel, ...args),
    on(channel, listener) {
      const wrapped = (event, ...args) => listener(...args)
      ipcRenderer.on(channel, wrapped)
      return () => ipcRenderer.removeListener(channel, wrapped)
    },
    writeClipboardText: (text) => clipboard.writeText(String(text)),
    getPathForFile: (file) => (file && file.path) || ''
  }
}
