/**
 * Every IPC channel the renderer may use. The preload script
 * (src/main/preload.js) refuses anything else, so a script running in the
 * page can only reach these. Adding a channel means adding it here, and
 * test/unit/ipcChannels.spec.js checks this list against main.js.
 */

/** Renderer -> main requests (ipcRenderer.invoke / ipcMain.handle) */
export const INVOKE_CHANNELS = Object.freeze([
  'get-settings',
  'set-settings',
  'save-pdfmark',
  'commit-pdfmark',
  'save-pdf-as',
  'open-file-dialog',
  'read-pdf-file',
  'show-pdf-concat-dialog',
  'copy-pdf-file',
  'open-pdf-at-path',
  'chat:load',
  'chat:save',
  'llm:key-status',
  'llm:set-key',
  'llm:list-models',
  'llm:chat-start',
  'llm:chat-abort',
  'chatfile:new',
  'chatfile:save',
  'chatfile:save-as',
  'doc:read',
  'doc:write',
  'quarto:status',
  'quarto:pick-path',
  'quarto:clear-path',
  'doc:render',
  'doc:render-cancel',
  'open-path',
  'get-recent-files',
  'get-chats-folder',
  'window:reset-title',
  'window:get-state',
  'menu:get',
  'clipboard:write-text'
])

/** Renderer -> main messages without a reply (ipcRenderer.send / ipcMain.on) */
export const SEND_CHANNELS = Object.freeze([
  'window:minimize',
  'window:toggle-maximize',
  'window:close',
  'window:focus',
  'chat-popout:minimize',
  'chat-popout:toggle-maximize',
  'chat-popout:drag-start',
  'chat-popout:drag-move',
  'chat-popout:drag-end',
  'chat-popout:focus',
  'menu:click',
  'theme:changed'
])

/** Main -> renderer events (webContents.send / ipcRenderer.on) */
export const EVENT_CHANNELS = Object.freeze([
  'open-pdf',
  'open-chat',
  'open-settings',
  'save-file',
  'save-file-as',
  'find',
  'find-next',
  'find-previous',
  'highlight-selection',
  'toggle-sidebar',
  'toggle-chat',
  'chat-attach-selection',
  'zoom-in',
  'zoom-out',
  'zoom-reset',
  'window:title',
  'window:state',
  'menu:changed',
  'chat-popout:bounds',
  'llm:chat-delta',
  'llm:chat-activity',
  'llm:chat-done',
  'llm:chat-error'
])
