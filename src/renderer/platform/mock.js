/**
 * In-memory platform (see ./index.js for the interface) for unit tests and
 * for running the renderer without a desktop shell.
 *
 *   const platform = createMockPlatform({ 'chat:load': () => ({ success: true, data: null }) })
 *   createAppStore({ platform })
 *   platform.emit('llm:chat-delta', { requestId, content })   // main -> renderer event
 *   platform.lastCall('llm:chat-start').payload
 *
 * invoke() answers with handlers[channel](payload), or { success: true } when
 * there is no handler.
 */
export function createMockPlatform(handlers = {}, { os = 'linux' } = {}) {
  const listeners = {}
  const calls = []
  const sent = []
  const clipboard = []

  return {
    os,
    handlers,
    calls,
    sent,
    clipboard,
    invoke: async (channel, payload, ...rest) => {
      calls.push({ channel, payload, rest })
      const handler = handlers[channel]
      return handler ? handler(payload, ...rest) : { success: true }
    },
    send: (channel, payload) => {
      sent.push({ channel, payload })
    },
    on(channel, listener) {
      if (!listeners[channel]) listeners[channel] = []
      listeners[channel].push(listener)
      return () => {
        listeners[channel] = listeners[channel].filter(fn => fn !== listener)
      }
    },
    writeClipboardText: (text) => {
      clipboard.push(String(text))
    },
    getPathForFile: (file) => (file && file.path) || '',

    // Test helpers
    emit: (channel, ...args) => (listeners[channel] || []).slice().forEach(fn => fn(...args)),
    listenerCount: (channel) => (listeners[channel] || []).length,
    lastCall: (channel) => [...calls].reverse().find(c => c.channel === channel)
  }
}
