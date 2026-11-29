/**
 * Preload script for the app window. The renderer runs with context
 * isolation and without Node, so this is its only way to reach the main
 * process: a small API on window.pdfAnnotator that src/renderer/platform
 * wraps. Only the channels listed in src/common/ipcChannels.js get through.
 *
 * It runs sandboxed, so it may only require 'electron' (webpack bundles the
 * channel lists in).
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron')
const { INVOKE_CHANNELS, SEND_CHANNELS, EVENT_CHANNELS } = require('../common/ipcChannels')

function check(list, channel) {
  if (!list.includes(channel)) throw new Error(`IPC channel "${channel}" is not allowed`)
}

contextBridge.exposeInMainWorld('pdfAnnotator', {
  os: process.platform,

  // Like ipcRenderer.invoke, a refused channel is a rejected promise
  invoke(channel, ...args) {
    try {
      check(INVOKE_CHANNELS, channel)
    } catch (err) {
      return Promise.reject(err)
    }
    return ipcRenderer.invoke(channel, ...args)
  },

  send(channel, ...args) {
    check(SEND_CHANNELS, channel)
    ipcRenderer.send(channel, ...args)
  },

  // listener gets the payload only (not the Electron event, which would
  // expose event.sender); returns an unsubscribe function
  on(channel, listener) {
    check(EVENT_CHANNELS, channel)
    const wrapped = (event, ...args) => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },

  // Electron 29+; older versions expose File.path in the page instead
  getPathForFile(file) {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : ''
    } catch (e) {
      return ''
    }
  }
})
