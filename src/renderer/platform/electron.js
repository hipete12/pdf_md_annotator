/**
 * Platform adapter for Electron (see ./index.js for the interface). It wraps
 * the API the preload script (src/main/preload.js) exposes on
 * window.pdfAnnotator; the renderer itself has no Node or Electron access.
 */
export function createElectronPlatform() {
  const bridge = typeof window !== 'undefined' ? window.pdfAnnotator : null
  if (!bridge) return null

  return {
    os: bridge.os,
    invoke: (channel, ...args) => bridge.invoke(channel, ...args),
    send: (channel, ...args) => bridge.send(channel, ...args),
    on: (channel, listener) => bridge.on(channel, listener),
    writeClipboardText: (text) => bridge.invoke('clipboard:write-text', String(text)),
    // webUtils.getPathForFile (Electron 29+), else Electron's File.path
    getPathForFile: (file) => (file && (bridge.getPathForFile(file) || file.path)) || ''
  }
}
