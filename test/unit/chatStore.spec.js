/**
 * Unit tests for the chat store module and its IPC plugin
 */
import { createAppStore } from '../../src/renderer/store'
import { sanitizeSessions } from '../../src/renderer/store/chat'

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

// Fake ipcRenderer: scripted invoke handlers + ability to emit main->renderer events
function createFakeIpc(handlers = {}) {
  const listeners = {}
  const calls = []
  return {
    calls,
    handlers,
    invoke: async (channel, payload) => {
      calls.push({ channel, payload })
      const handler = handlers[channel]
      return handler ? handler(payload) : { success: true }
    },
    on: (channel, fn) => { (listeners[channel] = listeners[channel] || []).push(fn) },
    removeListener: () => {},
    emit: (channel, payload) => (listeners[channel] || []).forEach(fn => fn({}, payload)),
    lastCall: (channel) => [...calls].reverse().find(c => c.channel === channel)
  }
}

const fakePdf = (texts) => ({
  numPages: texts.length,
  getPage: async (n) => ({ getTextContent: async () => ({ items: [{ str: texts[n - 1], hasEOL: false }] }) })
})

async function setup({ savedChat = null, texts = ['Page one text', 'Page two text'] } = {}) {
  const ipc = createFakeIpc({
    'chat:load': () => ({ success: true, data: savedChat }),
    'llm:chat-start': () => ({ started: true })
  })
  const store = createAppStore({ ipcRenderer: ipc })
  store.commit('HYDRATE_SETTINGS', {
    llm: { provider: 'custom', baseUrls: { custom: 'http://fake/v1' }, models: { custom: 'test-model' } }
  })
  store.commit('SET_PDF_DOCUMENT', { document: fakePdf(texts), path: '/docs/paper.pdf' })
  await tick() // plugin watcher -> chat/loadForPdf
  await tick()
  return { store, ipc }
}

const chat = (store) => store.state.chat

describe('Chat store', () => {
  it('loads sessions for the opened PDF and selects the most recent', async () => {
    const { store, ipc } = await setup({
      savedChat: {
        version: '1.0.0',
        sessions: [
          { id: 's1', title: 'Old', created: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z', messages: [] },
          { id: 's2', title: 'New', created: '2026-02-01T00:00:00Z', modified: '2026-02-01T00:00:00Z', messages: [{ role: 'user', content: 'hi' }] }
        ]
      }
    })
    expect(ipc.lastCall('chat:load').payload).to.deep.equal({ pdfPath: '/docs/paper.pdf' })
    expect(chat(store).sessions).to.have.length(2)
    expect(chat(store).activeSessionId).to.equal('s2')
    expect(store.getters['chat/sortedSessions'].map(s => s.id)).to.deep.equal(['s2', 's1'])
  })

  it('converts 1.0.0 (flat) chat files into a branch chain', async () => {
    const { store } = await setup({
      savedChat: {
        version: '1.0.0',
        sessions: [{ id: 's1', title: 'Old', created: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z',
          messages: [{ id: 'q', role: 'user', content: 'q' }, { id: 'a', role: 'assistant', content: 'a' }] }]
      }
    })
    expect(store.getters['chat/activeMessages'].map(m => m.id)).to.deep.equal(['q', 'a'])
    expect(chat(store).sessions[0].messages[1].parentId).to.equal('q')
  })

  it('sanitizes malformed chat files', () => {
    expect(sanitizeSessions(null)).to.deep.equal([])
    const sessions = sanitizeSessions({ sessions: [{ id: 'a', messages: [{ id: 's', role: 'system', content: 'x' }, { id: 'u', role: 'user', content: 'ok' }, { role: 'user', content: 'no id' }, null] }, { nope: 1 }] })
    expect(sessions).to.have.length(1)
    expect(sessions[0].messages.map(m => m.content)).to.deep.equal(['ok'])
    expect(sessions[0].messages[0].contexts).to.deep.equal([])
  })

  it('streams a reply, batches deltas and persists the session', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'What is page two about?' })

    const start = ipc.lastCall('llm:chat-start').payload
    expect(start).to.include({ providerId: 'custom', baseUrl: 'http://fake/v1', model: 'test-model', temperature: 0.3 })
    // the chat session id is sent so providers can route/cache per conversation
    expect(start.sessionId).to.equal(store.state.chat.activeSessionId)
    expect(start.messages[0].role).to.equal('system')
    expect(start.messages[0].content).to.include('[Page 1]\nPage one text\n\n[Page 2]\nPage two text')
    expect(start.messages[0].content).to.include('"paper.pdf"')
    expect(start.messages[1]).to.deep.equal({ role: 'user', content: 'What is page two about?' })

    const session = store.getters['chat/activeSession']
    expect(session.title).to.equal('What is page two about?')
    expect(session.messages.map(m => m.role)).to.deep.equal(['user', 'assistant'])
    expect(store.getters['chat/isStreaming']).to.equal(true)

    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: 'It is ' })
    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: 'about ' })
    ipc.emit('llm:chat-delta', { requestId: 'other-request', content: 'IGNORED ' })
    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: 'text.' })
    expect(session.messages[1].content).to.equal('') // batched, not yet flushed
    await tick(50)
    expect(session.messages[1].content).to.equal('It is about text.')

    ipc.emit('llm:chat-done', { requestId: start.requestId, model: 'test-model-v2', finishReason: 'stop' })
    await tick()
    expect(store.getters['chat/isStreaming']).to.equal(false)
    expect(session.messages[1]).to.include({ pending: false, model: 'test-model-v2', finishReason: 'stop' })

    const saved = ipc.lastCall('chat:save').payload
    expect(saved.pdfPath).to.equal('/docs/paper.pdf')
    expect(saved.data.version).to.equal('1.1.0')
    expect(saved.data.sessions[0].messages[1].parentId).to.equal(saved.data.sessions[0].messages[0].id)
    expect(saved.data.sessions[0].messages[1].content).to.equal('It is about text.')
    expect(saved.data.sessions[0].messages[1]).to.not.have.property('pending')
  })

  it('includes earlier turns and their contexts in follow-up requests', async () => {
    const { store, ipc } = await setup()
    store.dispatch('chat/setPendingContext', { kind: 'text', page: 2, pageId: 2, text: 'Page two text' })
    store.dispatch('chat/attachPendingContext')
    expect(chat(store).attachedContexts).to.have.length(1)
    await store.dispatch('chat/sendMessage', { text: 'Explain this' })
    expect(chat(store).attachedContexts).to.have.length(0) // chips last for one message
    const first = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-done', { requestId: first.requestId })
    await tick()
    // done without content -> treated as empty reply; add content to make the exchange complete
    store.getters['chat/activeSession'].messages[1].content = 'An explanation.'

    await store.dispatch('chat/sendMessage', { text: 'Shorter please' })
    const second = ipc.lastCall('llm:chat-start').payload
    expect(second.messages.map(m => m.role)).to.deep.equal(['system', 'user', 'assistant', 'user'])
    expect(second.messages[1].content).to.equal('<selected_context>\n[p. 2, PDF excerpt]\nPage two text\n</selected_context>\nExplain this')
    expect(second.messages[2].content).to.equal('An explanation.')
    expect(second.messages[3].content).to.equal('Shorter please')
  })

  it('records errors on the assistant message and supports retry', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'Hello' })
    const first = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-error', { requestId: first.requestId, code: 'auth', message: 'bad key' })
    await tick()
    const session = store.getters['chat/activeSession']
    expect(session.messages[1].error).to.deep.equal({ code: 'auth', message: 'bad key' })
    expect(store.getters['chat/isStreaming']).to.equal(false)

    await store.dispatch('chat/retry')
    const second = ipc.lastCall('llm:chat-start').payload
    expect(second.requestId).to.not.equal(first.requestId)
    expect(session.messages).to.have.length(2) // failed reply replaced, user message kept
    expect(session.messages[1].error).to.equal(undefined)
    expect(second.messages[1].content).to.equal('Hello')
  })

  it('stop aborts the request and ignores the late error event', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'Long answer please' })
    const start = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: 'Partial' })
    await tick(50)
    await store.dispatch('chat/stop')
    expect(ipc.lastCall('llm:chat-abort').payload).to.deep.equal({ requestId: start.requestId })
    const reply = store.getters['chat/activeSession'].messages[1]
    expect(reply.error.code).to.equal('aborted')
    expect(reply.content).to.equal('Partial')
    ipc.emit('llm:chat-error', { requestId: start.requestId, code: 'aborted', message: 'Request cancelled' })
    await tick()
    expect(reply.error.message).to.equal('Stopped')
  })

  it('asks for a model before sending', async () => {
    const { store, ipc } = await setup()
    store.commit('SET_SETTING', { path: 'llm.models', value: { custom: '' } })
    const sent = await store.dispatch('chat/sendMessage', { text: 'hi' })
    expect(sent).to.equal(false)
    expect(chat(store).notice).to.include('Settings')
    expect(ipc.lastCall('llm:chat-start')).to.equal(undefined)
  })

  it('reuses an empty session, renames and deletes sessions', async () => {
    const { store, ipc } = await setup()
    const a = await store.dispatch('chat/newSession')
    const b = await store.dispatch('chat/newSession')
    expect(a).to.equal(b)
    expect(chat(store).sessions).to.have.length(1)

    await store.dispatch('chat/sendMessage', { text: 'first' })
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()
    const c = await store.dispatch('chat/newSession')
    expect(c).to.not.equal(a)
    expect(chat(store).activeSessionId).to.equal(c)

    await store.dispatch('chat/renameSession', { id: a, title: '  Renamed  ' })
    expect(chat(store).sessions.find(s => s.id === a).title).to.equal('Renamed')

    await store.dispatch('chat/deleteSession', a)
    expect(chat(store).sessions.map(s => s.id)).to.deep.equal([c])
    // empty sessions are not written to disk
    expect(ipc.lastCall('chat:save').payload.data.sessions).to.deep.equal([])
  })

  it('switching PDFs resets the chat state', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'hi' })
    store.commit('SET_PDF_DOCUMENT', { document: fakePdf(['other']), path: '/docs/other.pdf' })
    await tick()
    await tick()
    expect(ipc.lastCall('llm:chat-abort')).to.not.equal(undefined)
    expect(chat(store).target).to.deep.equal({ kind: 'pdf', path: '/docs/other.pdf' })
    expect(chat(store).sessions).to.deep.equal([])
  })

  it('app-level settings do not mark the document dirty', async () => {
    const { store } = await setup()
    store.commit('SET_SETTING', { path: 'chat.panelVisible', value: true })
    expect(store.state.isDirty).to.equal(false)
    store.commit('SET_SETTING', { path: 'markdown.fontSize', value: 20 })
    expect(store.state.isDirty).to.equal(true)
  })

  it('keeps the page being read when the document is over budget', async () => {
    const texts = Array.from({ length: 6 }, (_, i) => `Page ${i + 1} `.repeat(200))
    const { store, ipc } = await setup({ texts })
    store.commit('SET_SETTING', { path: 'llm.contextBudgetTokens', value: 1000 })
    store.commit('SET_VIEW_PAGE', 5) // scrolled to page 5; currentPage is still 1
    await store.dispatch('chat/sendMessage', { text: 'What is here?' })
    const system = ipc.lastCall('llm:chat-start').payload.messages[0].content
    expect(system).to.include('[Page 5]')
    expect(system).to.not.include('[Page 1]')
    expect(chat(store).lastRequest.truncated).to.equal(true)
    expect(chat(store).lastRequest.includedPages).to.include(5)
  })
})

describe('Branches', () => {
  // Two finished turns on the visible branch
  async function twoTurns() {
    const env = await setup()
    const { store, ipc } = env
    for (const [q, a] of [['first question', 'first answer'], ['second question', 'second answer']]) {
      await store.dispatch('chat/sendMessage', { text: q })
      const { requestId } = ipc.lastCall('llm:chat-start').payload
      ipc.emit('llm:chat-delta', { requestId, content: a })
      await tick(50)
      ipc.emit('llm:chat-done', { requestId })
      await tick()
    }
    return env
  }
  const visible = (store) => store.getters['chat/activeMessages'].map(m => m.content)

  it('editing an earlier message creates a branch and sends only that branch', async () => {
    const { store, ipc } = await twoTurns()
    const [first] = store.getters['chat/activeMessages']
    await store.dispatch('chat/editAndRegenerate', { messageId: first.id, text: 'first question, rephrased' })

    expect(visible(store)).to.deep.equal(['first question, rephrased', ''])
    const request = ipc.lastCall('llm:chat-start').payload.messages
    expect(request.map(m => m.role)).to.deep.equal(['system', 'user'])
    expect(request[1].content).to.equal('first question, rephrased')

    const session = store.getters['chat/activeSession']
    expect(session.messages).to.have.length(6) // nothing was deleted
    const edited = store.getters['chat/activeMessages'][0]
    expect(edited.parentId).to.equal(null)
    expect(session.messages.filter(m => m.parentId === null).map(m => m.content)).to.deep.equal(['first question', 'first question, rephrased'])
  })

  it('an unchanged regenerate still branches at the user message, keeping contexts', async () => {
    const { store, ipc } = await twoTurns()
    const second = store.getters['chat/activeMessages'][2]
    second.contexts.push({ kind: 'text', page: 1, pageId: 1, text: 'ctx' })
    await store.dispatch('chat/editAndRegenerate', { messageId: second.id, text: second.content })
    const path = store.getters['chat/activeMessages']
    expect(path[2].id).to.not.equal(second.id)
    expect(path[2].contexts).to.deep.equal([{ kind: 'text', page: 1, pageId: 1, text: 'ctx' }])
    // history: the first exchange, then the regenerated turn with its context
    const request = ipc.lastCall('llm:chat-start').payload.messages
    expect(request.slice(1, 3)).to.deep.equal([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' }
    ])
    expect(request[3].content).to.equal('<selected_context>\n[p. 1, PDF excerpt]\nctx\n</selected_context>\nsecond question')
  })

  it('switches between branches and remembers the position inside each', async () => {
    const { store, ipc } = await twoTurns()
    const first = store.getters['chat/activeMessages'][0]
    await store.dispatch('chat/editAndRegenerate', { messageId: first.id, text: 'alt' })
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()
    const alt = store.getters['chat/activeMessages'][0]

    await store.dispatch('chat/switchSibling', { messageId: alt.id, offset: -1 })
    expect(visible(store)).to.deep.equal(['first question', 'first answer', 'second question', 'second answer'])
    await store.dispatch('chat/switchSibling', { messageId: first.id, offset: +1 })
    expect(visible(store)[0]).to.equal('alt')
    expect(await store.dispatch('chat/switchSibling', { messageId: alt.id, offset: +1 })).to.equal(false)

    // switching is saved
    const saved = ipc.lastCall('chat:save').payload.data.sessions[0]
    expect(saved.rootActiveId).to.equal(alt.id)
  })

  it('blocks branch changes while streaming', async () => {
    const { store } = await twoTurns()
    const first = store.getters['chat/activeMessages'][0]
    await store.dispatch('chat/sendMessage', { text: 'third' })
    expect(store.getters['chat/isStreaming']).to.equal(true)
    expect(await store.dispatch('chat/editAndRegenerate', { messageId: first.id, text: 'x' })).to.equal(false)
    expect(await store.dispatch('chat/switchBranch', first.id)).to.equal(false)
    expect(await store.dispatch('chat/deleteBranch', first.id)).to.equal(false)
  })

  it('deletes a branch with its subtree and shows a neighbour', async () => {
    const { store, ipc } = await twoTurns()
    const first = store.getters['chat/activeMessages'][0]
    expect(await store.dispatch('chat/deleteBranch', first.id)).to.equal(false) // only alternative

    await store.dispatch('chat/editAndRegenerate', { messageId: first.id, text: 'alt' })
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()
    const alt = store.getters['chat/activeMessages'][0]
    await store.dispatch('chat/switchBranch', first.id)

    // deleting the shown branch moves to the remaining one
    expect(await store.dispatch('chat/deleteBranch', first.id)).to.equal(true)
    expect(visible(store)[0]).to.equal('alt')
    const session = store.getters['chat/activeSession']
    expect(session.messages.map(m => m.content)).to.deep.equal(['alt', ''])
    expect(ipc.lastCall('chat:save').payload.data.sessions[0].messages).to.have.length(2)
    expect(alt.id).to.equal(session.rootActiveId)
  })

  it('error retry stays in place without creating a branch', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'q' })
    ipc.emit('llm:chat-error', { requestId: ipc.lastCall('llm:chat-start').payload.requestId, code: 'http', message: 'boom' })
    await tick()
    await store.dispatch('chat/retry')
    const session = store.getters['chat/activeSession']
    expect(session.messages).to.have.length(2)
    expect(session.messages.filter(m => m.parentId === null)).to.have.length(1)
  })
})

describe('Per-session model', () => {
  it('uses the Settings default until the session picks its own model', async () => {
    const { store, ipc } = await setup()
    expect(store.getters['chat/sessionModel']).to.deep.equal({ providerId: 'custom', model: 'test-model', effort: null, isDefault: true })

    await store.dispatch('chat/setSessionModel', { providerId: 'opencodego', model: 'kimi-k3' })
    expect(store.getters['chat/sessionModel']).to.deep.equal({ providerId: 'opencodego', model: 'kimi-k3', effort: null, isDefault: false })

    await store.dispatch('chat/sendMessage', { text: 'hi' })
    const start = ipc.lastCall('llm:chat-start').payload
    expect(start).to.include({ providerId: 'opencodego', model: 'kimi-k3' })
    expect(start.baseUrl).to.equal('https://opencode.ai/inference/go/openai/v1')
    expect(store.getters['chat/activeSession'].messages[1].model).to.equal('kimi-k3')
  })

  it('is remembered with the session and survives a reload and Settings changes', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/setSessionModel', { providerId: 'openai', model: 'gpt-4o' })
    await store.dispatch('chat/sendMessage', { text: 'first' })
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()

    const saved = ipc.lastCall('chat:save').payload.data
    expect(saved.sessions[0]).to.include({ provider: 'openai', model: 'gpt-4o' })

    // a second session follows the default
    await store.dispatch('chat/newSession')
    expect(store.getters['chat/sessionModel'].model).to.equal('test-model')

    // changing the default does not affect the first session
    store.commit('SET_SETTING', { path: 'llm.models', value: { custom: 'other-default' } })
    await store.dispatch('chat/selectSession', saved.sessions[0].id)
    expect(store.getters['chat/sessionModel']).to.include({ providerId: 'openai', model: 'gpt-4o' })

    // reopening the PDF restores it from the .pdfchat file
    ipc.handlers['chat:load'] = () => ({ success: true, data: saved })
    store.commit('SET_PDF_DOCUMENT', { document: fakePdf(['x']), path: '/docs/paper.pdf' })
    await tick(); await tick()
    expect(store.getters['chat/sessionModel']).to.include({ providerId: 'openai', model: 'gpt-4o', isDefault: false })
  })

  it('can go back to the default and ignores unknown providers in files', async () => {
    const { store } = await setup()
    await store.dispatch('chat/setSessionModel', { providerId: 'openai', model: 'gpt-4o' })
    await store.dispatch('chat/setSessionModel', { providerId: null, model: null })
    expect(store.getters['chat/sessionModel'].isDefault).to.equal(true)
    const [session] = sanitizeSessions({ sessions: [{ id: 'a', provider: 'nope', model: 'm', messages: [] }] })
    expect(session.provider).to.equal(null)
  })

  it('loads and caches model lists per provider; vision follows the session model', async () => {
    const { store, ipc } = await setup()
    ipc.handlers['llm:list-models'] = ({ providerId }) => ({
      success: true,
      models: providerId === 'openai' ? [{ id: 'gpt-4o', vision: true }] : []
    })
    const result = await store.dispatch('chat/loadModels', 'openai')
    expect(result.success).to.equal(true)
    expect(ipc.lastCall('llm:list-models').payload).to.deep.equal({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    expect(store.state.llmModels.openai).to.have.length(1)

    expect(store.getters['chat/modelVision']).to.equal(null) // test-model: unknown
    await store.dispatch('chat/setSessionModel', { providerId: 'openai', model: 'gpt-4o' })
    expect(store.getters['chat/modelVision']).to.equal(true)
  })
})

describe('Thinking effort', () => {
  it('sends the session effort and shows it on the reply', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/setSessionModel', { providerId: 'opencodego', model: 'glm-5.3', effort: 'max' })
    expect(store.getters['chat/sessionModel']).to.include({ model: 'glm-5.3', effort: 'max', isDefault: false })

    await store.dispatch('chat/sendMessage', { text: 'hi' })
    const start = ipc.lastCall('llm:chat-start').payload
    expect(start).to.include({ providerId: 'opencodego', model: 'glm-5.3', reasoningEffort: 'max' })
    expect(store.getters['chat/activeSession'].messages[1]).to.include({ model: 'glm-5.3', effort: 'max' })
  })

  it('uses the Settings effort for the default model and sends none when unset', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'no effort' })
    expect(ipc.lastCall('llm:chat-start').payload.reasoningEffort).to.equal(null)
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()

    store.commit('SET_SETTING', { path: 'llm.efforts', value: { custom: 'high' } })
    expect(store.getters['chat/sessionModel']).to.include({ model: 'test-model', effort: 'high', isDefault: true })
    await store.dispatch('chat/sendMessage', { text: 'with effort' })
    expect(ipc.lastCall('llm:chat-start').payload.reasoningEffort).to.equal('high')
  })

  it('changing the effort on the default model makes it the session\'s own choice', async () => {
    const { store } = await setup()
    store.commit('SET_SETTING', { path: 'llm.efforts', value: { custom: 'high' } })
    await store.dispatch('chat/setSessionEffort', 'low')
    expect(store.getters['chat/sessionModel']).to.deep.equal({ providerId: 'custom', model: 'test-model', effort: 'low', isDefault: false })
    // Settings keep their own effort
    expect(store.state.settings.llm.efforts.custom).to.equal('high')
  })

  it('is saved with the session and dropped when the session goes back to the default', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/setSessionModel', { providerId: 'openrouter', model: 'a/b', effort: 'xhigh' })
    await store.dispatch('chat/sendMessage', { text: 'first' })
    ipc.emit('llm:chat-done', { requestId: ipc.lastCall('llm:chat-start').payload.requestId })
    await tick()
    expect(ipc.lastCall('chat:save').payload.data.sessions[0]).to.include({ model: 'a/b', effort: 'xhigh' })

    await store.dispatch('chat/setSessionModel', { providerId: null, model: null, effort: 'xhigh' })
    expect(store.getters['chat/activeSession'].effort).to.equal(null)

    const [loaded] = sanitizeSessions({ sessions: [{ id: 'a', provider: 'openai', model: 'gpt-5.4', effort: 'high', messages: [] }] })
    expect(loaded.effort).to.equal('high')
    const [old] = sanitizeSessions({ sessions: [{ id: 'b', provider: 'openai', model: 'gpt-4o', messages: [] }] })
    expect(old.effort).to.equal(null)
  })
})

describe('Context chips', () => {
  it('attaches pending contexts once, ignoring duplicates', async () => {
    const { store } = await setup()
    const attach = (ctx) => { store.dispatch('chat/setPendingContext', ctx); store.dispatch('chat/attachPendingContext') }
    attach({ kind: 'text', page: 1, pageId: 1, text: 'same' })
    attach({ kind: 'text', page: 1, pageId: 1, text: 'same' })
    attach({ kind: 'text', page: 2, pageId: 2, text: 'same' })
    attach({ kind: 'note', page: 1, pageId: 1, noteId: 'n1', text: 'v1' })
    attach({ kind: 'note', page: 1, pageId: 1, noteId: 'n1', text: 'v2' })
    attach({ kind: 'reply', messageId: 'm1', turn: 1, text: 'quoted' })
    attach({ kind: 'reply', messageId: 'm1', turn: 1, text: 'quoted' })
    attach({ kind: 'reply', messageId: 'm2', turn: 2, text: 'quoted' })
    expect(chat(store).attachedContexts.map(c => `${c.kind}:${c.pageId ?? c.messageId}:${c.text}`)).to.deep.equal([
      'text:1:same', 'text:2:same', 'note:1:v1', 'reply:m1:quoted', 'reply:m2:quoted'
    ])
    expect(chat(store).pendingContext).to.equal(null)
    store.dispatch('chat/removeAttachedContext', chat(store).attachedContexts[0].id)
    expect(chat(store).attachedContexts).to.have.length(4)
  })

  it('sends contexts without any typed text', async () => {
    const { store, ipc } = await setup()
    store.dispatch('chat/setPendingContext', { kind: 'text', page: 1, pageId: 1, text: 'Page one text' })
    store.dispatch('chat/attachPendingContext')
    expect(await store.dispatch('chat/sendMessage', { text: '' })).to.equal(true)
    const last = ipc.lastCall('llm:chat-start').payload.messages.at(-1).content
    expect(last).to.equal('<selected_context>\n[p. 1, PDF excerpt]\nPage one text\n</selected_context>')
    expect(store.getters['chat/activeSession'].title).to.equal('Selected context')
  })

  it('keeps the same pending chip id when updating text for the same note', async () => {
    const { store } = await setup()
    store.dispatch('chat/setPendingContext', { kind: 'note', noteId: 'n1', page: 1, pageId: 1, text: 'hello' })
    const firstId = chat(store).pendingContext.id
    store.dispatch('chat/setPendingContext', { kind: 'note', noteId: 'n1', page: 1, pageId: 1, text: 'hello world' })
    expect(chat(store).pendingContext.id).to.equal(firstId)
    expect(chat(store).pendingContext.text).to.equal('hello world')

    // A different note gets a fresh id
    store.dispatch('chat/setPendingContext', { kind: 'note', noteId: 'n2', page: 1, pageId: 1, text: 'other' })
    expect(chat(store).pendingContext.id).to.not.equal(firstId)
  })
})

describe('Page navigation state', () => {
  it('scroll requests always change (nonce) and reset with a new document', () => {
    const store = createAppStore({ ipcRenderer: createFakeIpc() })
    store.commit('REQUEST_PAGE_SCROLL', 3)
    store.commit('REQUEST_PAGE_SCROLL', 3)
    expect(store.state.scrollRequest).to.deep.equal({ pageId: 3, nonce: 2 })
    store.commit('SET_VIEW_PAGE', 4)
    store.commit('SET_PDF_DOCUMENT', { document: fakePdf(['a']), path: '/x.pdf' })
    expect(store.state.viewPage).to.equal(null)
    expect(store.state.scrollRequest).to.equal(null)
  })
})

describe('Standalone chats', () => {
  async function setupStandalone({ data = null } = {}) {
    const ipc = createFakeIpc({ 'llm:chat-start': () => ({ started: true }) })
    const store = createAppStore({ ipcRenderer: ipc })
    store.commit('HYDRATE_SETTINGS', {
      llm: { provider: 'custom', baseUrls: { custom: 'http://fake/v1' }, models: { custom: 'test-model' } }
    })
    await store.dispatch('openStandaloneChat', { chatPath: '/chats/untitled2.chat', data })
    await tick()
    return { store, ipc }
  }

  it('opens a new chat with one session named after the file and writes nothing yet', async () => {
    const { store, ipc } = await setupStandalone()
    expect(store.state.mode).to.equal('chat')
    expect(store.getters['chat/isStandalone']).to.equal(true)
    expect(store.getters['chat/chatName']).to.equal('untitled2')
    expect(chat(store).sessions).to.have.length(1)
    await store.dispatch('chat/persist')
    expect(ipc.lastCall('chatfile:save')).to.equal(undefined)
    // Still a single session
    await store.dispatch('chat/newSession')
    expect(chat(store).sessions).to.have.length(1)
  })

  it('sends without document text, keeps the file name and saves to the .chat file', async () => {
    const { store, ipc } = await setupStandalone()
    await store.dispatch('chat/sendMessage', { text: 'Explain entropy' })
    const start = ipc.lastCall('llm:chat-start').payload
    expect(start.messages[0].content).to.contain('patient tutor')
    expect(start.messages[0].content).to.not.contain('<document>')
    expect(start.messages[1]).to.deep.equal({ role: 'user', content: 'Explain entropy' })

    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: 'Entropy is…' })
    ipc.emit('llm:chat-done', { requestId: start.requestId })
    await tick(50)
    const saved = ipc.lastCall('chatfile:save').payload
    expect(saved.chatPath).to.equal('/chats/untitled2.chat')
    expect(saved.data.kind).to.equal('standalone')
    expect(saved.data.sessions[0].title).to.equal('untitled2')
    expect(saved.data.sessions[0].messages.map(m => m.content)).to.deep.equal(['Explain entropy', 'Entropy is…'])
  })

  it('reopens a saved chat and leaves the PDF state empty', async () => {
    const data = {
      version: '1.1.0',
      kind: 'standalone',
      sessions: [{ id: 's9', title: 'notes', created: '2026-01-01T00:00:00Z', messages: [{ id: 'm1', role: 'user', content: 'hi', parentId: null }] }]
    }
    const { store } = await setupStandalone({ data })
    expect(chat(store).activeSessionId).to.equal('s9')
    expect(store.getters['chat/activeMessages'].map(m => m.content)).to.deep.equal(['hi'])
    expect(store.state.pdfDocument).to.equal(null)
  })

  it('opening a PDF afterwards switches back to PDF mode and its sessions', async () => {
    const { store, ipc } = await setupStandalone()
    ipc.handlers['chat:load'] = () => ({ success: true, data: null })
    store.commit('SET_PDF_DOCUMENT', { document: fakePdf(['a']), path: '/docs/a.pdf' })
    await tick()
    await tick()
    expect(store.state.mode).to.equal('pdf')
    expect(chat(store).target).to.deep.equal({ kind: 'pdf', path: '/docs/a.pdf' })
  })

  it('Save As sends the current chat to the main process', async () => {
    const { store, ipc } = await setupStandalone()
    ipc.handlers['chatfile:save-as'] = () => ({ success: true, chatPath: '/chats/physics.chat' })
    const result = await store.dispatch('chat/saveAs')
    expect(result.chatPath).to.equal('/chats/physics.chat')
    expect(ipc.lastCall('chatfile:save-as').payload.chatPath).to.equal('/chats/untitled2.chat')
  })

  it('closing goes back to the welcome screen', async () => {
    const { store } = await setupStandalone()
    await store.dispatch('closeWorkspace')
    expect(store.state.mode).to.equal(null)
    expect(chat(store).target).to.equal(null)
  })
})

describe('Web tools in the chat store', () => {
  it('defaults by chat kind, can be toggled per session and is sent with the request', async () => {
    const { store, ipc } = await setup()
    expect(store.getters['chat/webEnabled']).to.equal(false) // PDF chats: off by default
    await store.dispatch('chat/newSession')
    await store.dispatch('chat/setSessionWeb', true)
    expect(store.getters['chat/webEnabled']).to.equal(true)
    await store.dispatch('chat/sendMessage', { text: 'Latest results?' })
    const start = ipc.lastCall('llm:chat-start').payload
    expect(start.webTools).to.equal(true)
    expect(start.messages[0].content).to.contain('web_search')

    await store.dispatch('openStandaloneChat', { chatPath: '/chats/untitled1.chat', data: null })
    expect(store.getters['chat/webEnabled']).to.equal(true) // standalone: on by default
    store.commit('SET_SETTING', { path: 'tools.webStandalone', value: false })
    expect(store.getters['chat/webEnabled']).to.equal(false)
  })

  it('is off for models known not to support tools', async () => {
    const { store } = await setup()
    await store.dispatch('chat/setSessionWeb', true)
    store.commit('SET_LLM_MODELS', { providerId: 'custom', models: [{ id: 'test-model', tools: false }] })
    expect(store.getters['chat/webEnabled']).to.equal(false)
  })

  it('records tool steps, drops preamble text and keeps notices', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'Find it' })
    const { requestId } = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId, content: 'Let me search. ' })
    ipc.emit('llm:chat-activity', { requestId, type: 'reset' })
    ipc.emit('llm:chat-activity', { requestId, type: 'step', step: { id: 'c1', type: 'search', query: 'q', status: 'running' } })
    ipc.emit('llm:chat-activity', { requestId, type: 'step', step: { id: 'c1', type: 'search', query: 'q', status: 'done', results: [{ title: 'T', url: 'https://t' }] } })
    ipc.emit('llm:chat-activity', { requestId: 'stale', type: 'notice', message: 'ignored' })
    ipc.emit('llm:chat-activity', { requestId, type: 'notice', message: 'Web search is off: add a Tavily API key' })
    ipc.emit('llm:chat-delta', { requestId, content: 'Answer.' })
    ipc.emit('llm:chat-done', { requestId })
    await tick(50)
    const reply = store.getters['chat/activeMessages'][1]
    expect(reply.content).to.equal('Answer.')
    expect(reply.steps).to.deep.equal([{ id: 'c1', type: 'search', query: 'q', status: 'done', results: [{ title: 'T', url: 'https://t' }] }])
    expect(reply.notices).to.deep.equal(['Web search is off: add a Tavily API key'])
    const saved = ipc.lastCall('chat:save').payload.data.sessions[0].messages[1]
    expect(saved.steps).to.have.length(1)
  })
})

describe('/generate', () => {
  async function chatWithReply({ docExists = false } = {}) {
    const files = { doc: docExists ? '---\ntitle: Old\n---\nold body\n' : null }
    const ipc = createFakeIpc({
      'llm:chat-start': () => ({ started: true }),
      'doc:read': () => ({ success: true, exists: files.doc !== null, content: files.doc || '' }),
      'doc:write': ({ content }) => { files.doc = content; return { success: true, docPath: '/chats/untitled1.qmd' } }
    })
    const store = createAppStore({ ipcRenderer: ipc })
    store.commit('HYDRATE_SETTINGS', {
      llm: { provider: 'custom', baseUrls: { custom: 'http://fake/v1' }, models: { custom: 'test-model' } }
    })
    await store.dispatch('openStandaloneChat', { chatPath: '/chats/untitled1.chat', data: null })
    await store.dispatch('chat/sendMessage', { text: 'What is entropy?' })
    const first = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId: first.requestId, content: 'Disorder.' })
    ipc.emit('llm:chat-done', { requestId: first.requestId })
    await tick(50)
    return { store, ipc, files }
  }

  it('writes the document from the conversation without sending a chat message', async () => {
    const { store, ipc, files } = await chatWithReply()
    expect(await store.dispatch('chat/runCommand', '/generate focus on examples')).to.equal(true)
    const start = ipc.lastCall('llm:chat-start').payload
    expect(start.webTools).to.equal(false)
    expect(start.messages[1].content).to.contain('User:\nWhat is entropy?\n\nAssistant:\nDisorder.')
    expect(start.messages[1].content).to.contain('<steer>\nfocus on examples\n</steer>')
    expect(store.getters['chat/isGenerating']).to.equal(true)
    expect(await store.dispatch('chat/sendMessage', { text: 'blocked while generating' })).to.equal(false)

    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: '```qmd\n---\ntitle: Entropy\n---\n' })
    ipc.emit('llm:chat-delta', { requestId: start.requestId, content: '# Entropy\n```' })
    ipc.emit('llm:chat-done', { requestId: start.requestId, content: '```qmd\n---\ntitle: Entropy\n---\n# Entropy\n```', finishReason: 'stop' })
    await tick(20)

    expect(files.doc).to.equal('---\ntitle: Entropy\n---\n# Entropy\n')
    const session = store.getters['chat/activeSession']
    expect(store.getters['chat/activeMessages']).to.have.length(2) // no message added
    expect(session.docEvents).to.have.length(1)
    expect(session.docEvents[0]).to.include({ status: 'done', steer: 'focus on examples', docName: 'untitled1.qmd' })
    expect(session.document.coveredMessageId).to.equal(store.getters['chat/activeMessages'][1].id)
    expect(store.state.chat.docVersion).to.equal(1)
    const saved = ipc.lastCall('chatfile:save').payload.data.sessions[0]
    expect(saved.docEvents[0].status).to.equal('done')
  })

  it('updates an existing document and marks the new part of the conversation', async () => {
    const { store, ipc } = await chatWithReply({ docExists: true })
    store.commit('chat/SET_SESSION_DOCUMENT', {
      sessionId: store.getters['chat/activeSession'].id,
      document: { coveredMessageId: store.getters['chat/activeMessages'][0].id }
    })
    await store.dispatch('chat/runCommand', '/generate')
    const content = ipc.lastCall('llm:chat-start').payload.messages[1].content
    expect(content).to.contain('<current_document>\n---\ntitle: Old\n---\nold body\n</current_document>')
    expect(content).to.contain('What is entropy?\n\n--- Everything below is new since the document was last generated ---\n\nAssistant:\nDisorder.')
  })

  it('does not save a truncated document', async () => {
    const { store, ipc, files } = await chatWithReply()
    await store.dispatch('chat/runCommand', '/generate')
    const { requestId } = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-done', { requestId, content: '---\ntitle: A\n---\n# Half', finishReason: 'length' })
    await tick(20)
    expect(files.doc).to.equal(null)
    const event = store.getters['chat/activeSession'].docEvents[0]
    expect(event.status).to.equal('error')
    expect(event.error).to.contain('cut off')
  })

  it('needs a conversation first, and is limited to standalone chats', async () => {
    const ipc = createFakeIpc({ 'llm:chat-start': () => ({ started: true }) })
    const store = createAppStore({ ipcRenderer: ipc })
    store.commit('HYDRATE_SETTINGS', { llm: { provider: 'custom', models: { custom: 'm' } } })
    await store.dispatch('openStandaloneChat', { chatPath: '/chats/untitled1.chat', data: null })
    await store.dispatch('chat/runCommand', '/generate')
    expect(store.state.chat.notice).to.contain('Chat first')
    expect(ipc.lastCall('llm:chat-start')).to.equal(undefined)

    const pdf = await setup()
    expect(await pdf.store.dispatch('chat/runCommand', '/generate')).to.equal(true)
    expect(pdf.store.state.chat.notice).to.contain('standalone chats')
    expect(await pdf.store.dispatch('chat/runCommand', 'just text')).to.equal(false)
  })

  it('/open and /close drive the viewer', async () => {
    const { store } = await chatWithReply()
    await store.dispatch('chat/runCommand', '/open run')
    expect(store.state.chat.viewer).to.include({ open: true, run: true })
    await store.dispatch('chat/runCommand', '/close')
    expect(store.state.chat.viewer.open).to.equal(false)
  })

  it('stop cancels the generation', async () => {
    const { store, ipc } = await chatWithReply()
    await store.dispatch('chat/runCommand', '/generate')
    await store.dispatch('chat/stop')
    expect(ipc.lastCall('llm:chat-abort')).to.not.equal(undefined)
    expect(store.getters['chat/activeSession'].docEvents[0].status).to.equal('cancelled')
    expect(store.getters['chat/isGenerating']).to.equal(false)
  })
})

describe('Leaving a PDF for a chat', () => {
  it('writes pending note edits to the auto-save file first', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('createAnnotation', { pageIndex: 1, x: 10, y: 10 })
    expect(store.state.isDirty).to.equal(true)
    await store.dispatch('openStandaloneChat', { chatPath: '/chats/untitled1.chat', data: null })
    const saved = ipc.lastCall('save-pdfmark')
    expect(saved.payload.pdfPath).to.equal('/docs/paper.pdf')
    expect(Object.values(saved.payload.data.annotations).flat()).to.have.length(1)
    expect(ipc.lastCall('commit-pdfmark')).to.equal(undefined)
  })
})

describe('Session cost tracking', () => {
  it('stays null when API returns no cost or pricing info', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'Hello' })
    const { requestId } = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId, content: 'Hi' })
    ipc.emit('llm:chat-done', { requestId, model: 'test-model', usage: { prompt_tokens: 50, completion_tokens: 20 } })
    await tick(50)
    expect(store.getters['chat/sessionCost']).to.equal(null)
    expect(store.getters['chat/lastReplyCost']).to.equal(null)
  })

  it('accumulates API-reported cost across turns and persists it', async () => {
    const { store, ipc } = await setup()
    await store.dispatch('chat/sendMessage', { text: 'First' })
    let req = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId: req.requestId, content: 'One' })
    ipc.emit('llm:chat-done', { requestId: req.requestId, usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0015 } })
    await tick(50)
    expect(store.getters['chat/sessionCost']).to.be.closeTo(0.0015, 1e-12)
    expect(store.getters['chat/lastReplyCost']).to.be.closeTo(0.0015, 1e-12)

    await store.dispatch('chat/sendMessage', { text: 'Second' })
    req = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId: req.requestId, content: 'Two' })
    ipc.emit('llm:chat-done', { requestId: req.requestId, usage: { prompt_tokens: 200, completion_tokens: 40, cost: 0.0025 } })
    await tick(50)
    expect(store.getters['chat/sessionCost']).to.be.closeTo(0.004, 1e-12)
    expect(store.getters['chat/lastReplyCost']).to.be.closeTo(0.0025, 1e-12)
  })

  it('computes cost from API-returned model pricing when usage has tokens only', async () => {
    const { store, ipc } = await setup()
    store.commit('SET_LLM_MODELS', {
      providerId: 'custom',
      models: [{ id: 'test-model', name: 'Test', pricing: { prompt: 0.000001, completion: 0.000002 } }]
    })
    await store.dispatch('chat/sendMessage', { text: 'Priced' })
    const { requestId } = ipc.lastCall('llm:chat-start').payload
    ipc.emit('llm:chat-delta', { requestId, content: 'Reply' })
    ipc.emit('llm:chat-done', { requestId, usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    await tick(50)
    expect(store.getters['chat/sessionCost']).to.be.closeTo(0.002, 1e-12)
  })
})
