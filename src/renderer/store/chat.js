/**
 * Chat sessions for the open PDF (Vuex module, namespaced as "chat").
 *
 * Two kinds of target:
 *  - a PDF: sessions are persisted to "<name>.pdfchat" next to the PDF through
 *    the chat:load / chat:save IPC handlers;
 *  - a standalone chat: one session in "<name>.chat" in the chats folder
 *    (chatfile:save), with no document text in the prompt. Replies stream from the main process
 * (llm:chat-start) and arrive through the plugin created by createChatPlugin.
 */
import { v4 as uuidv4 } from 'uuid'
import { buildRequestMessages, countImages, estimateTokens, formatDocument, messageText, sessionTitleFrom } from '../utils/chatPrompt'
import { MAX_IMAGES_PER_MESSAGE, sanitizeAttachments } from '../utils/chatImages'
import { extractDocumentPages } from '../utils/documentText'
import { renderPageImage as defaultRenderPageImage, selectVisionPages } from '../utils/pageImages'
import { LLM_PROVIDERS, extractUsageCost, resolveVisionSupport, sumSessionCost } from '../../common/llm'
import { chatBaseName } from '../../common/chatFiles'
import { buildGenerateMessages, extractQmd, formatTranscript, parseCommand } from '../../common/docGen'
import { activePath, ancestorsOf, normalizeTree, pointersToShow, siblingsOf, subtreeIds } from '../utils/chatTree'

// 1.1.0: messages form a tree (parentId / activeChildId / rootActiveId)
export const PDFCHAT_VERSION = '1.1.0'

const clone = (value) => JSON.parse(JSON.stringify(value))
const now = () => new Date().toISOString()

function findSession(state, id) {
  return state.sessions.find(s => s.id === id) || null
}

function setActiveChild(session, parentId, childId) {
  if (parentId == null) {
    session.rootActiveId = childId
  } else {
    const parent = session.messages.find(m => m.id === parentId)
    if (parent) parent.activeChildId = childId
  }
}

/**
 * Provider, model and thinking effort a session talks to: its own choice,
 * else the default from Settings (isDefault tells the UI which one applies).
 * effort null = the model's own default.
 */
export function modelForSession(session, llm) {
  if (session?.provider && session?.model) {
    return { providerId: session.provider, model: session.model, effort: session.effort || null, isDefault: false }
  }
  return {
    providerId: llm.provider,
    model: llm.models?.[llm.provider] || '',
    effort: llm.efforts?.[llm.provider] || null,
    isDefault: true
  }
}

function findMessage(state, sessionId, messageId) {
  return findSession(state, sessionId)?.messages.find(m => m.id === messageId) || null
}

// Basic shape check for loaded .pdfchat data; drops anything malformed
export function sanitizeSessions(data) {
  if (!data || !Array.isArray(data.sessions)) return []
  return data.sessions
    .filter(s => s && typeof s.id === 'string' && Array.isArray(s.messages))
    .map(s => ({
      id: s.id,
      title: typeof s.title === 'string' ? s.title : 'Chat',
      created: s.created || now(),
      modified: s.modified || s.created || now(),
      // null: follow the "Send page images" setting; true/false: per-session override
      visionEnabled: typeof s.visionEnabled === 'boolean' ? s.visionEnabled : null,
      // null: follow the web tools default for this kind of chat
      webEnabled: typeof s.webEnabled === 'boolean' ? s.webEnabled : null,
      // Model chosen for this session; null follows the default from Settings
      provider: typeof s.provider === 'string' && LLM_PROVIDERS[s.provider] ? s.provider : null,
      model: typeof s.model === 'string' && s.model ? s.model : null,
      // Thinking effort for that model; null = the model's default
      effort: typeof s.effort === 'string' && s.effort ? s.effort : null,
      // /generate history shown in the conversation, and what the document
      // covered last time (standalone chats)
      docEvents: Array.isArray(s.docEvents)
        ? s.docEvents.filter(e => e && typeof e.id === 'string')
          .map(e => ({ ...e, status: e.status === 'running' ? 'error' : e.status, ...(e.status === 'running' ? { error: 'Interrupted' } : {}) }))
        : [],
      document: s.document && typeof s.document === 'object' ? s.document : null,
      // Flat lists from 1.0.0 files become a single chain
      ...normalizeTree(
        s.messages
          .filter(m => m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map(m => ({
            ...m,
            contexts: Array.isArray(m.contexts) ? m.contexts : [],
            // Images pasted into the message
            ...(m.attachments ? { attachments: sanitizeAttachments(m.attachments) } : {}),
            pending: false
          })),
        s.rootActiveId
      )
    }))
}

export function createChatModule({ ipcRenderer, renderPageImage = defaultRenderPageImage }) {
  return {
    namespaced: true,

    state: () => ({
      sessions: [],
      activeSessionId: null,
      // { kind: 'pdf' | 'standalone', path } of what the sessions belong to
      target: null,
      // { requestId, sessionId, messageId } while a reply is streaming
      streaming: null,
      // { requestId, sessionId, eventId } while /generate is writing the document
      generating: null,
      // Document viewer next to a standalone chat; nonce changes on every /open
      viewer: { open: false, run: false, nonce: 0 },
      // Bumped whenever the document file was rewritten
      docVersion: 0,
      // Phase 4: selection waiting to be attached / contexts for the next message
      pendingContext: null,
      attachedContexts: [],
      // Images pasted into the message box, sent with the next message
      attachedImages: [],
      // The chat of the PDF is in its own window (ChatPopout.vue)
      popout: false,
      fullscreen: false,
      // e.g. "Reading document…" while building a request
      status: '',
      // Problems not tied to a message (no model configured, save failed, ...)
      notice: '',
      lastRequest: null // { estimatedTokens, truncated, includedPages, totalPages }
    }),

    getters: {
      activeSession: (state) => findSession(state, state.activeSessionId),
      // Visible conversation of the active session (one branch of its tree)
      activeMessages: (state, getters) => activePath(getters.activeSession),
      // true / false / null (unknown) for the selected model
      // Provider + model for the active session: its own choice, else the
      // default from Settings. isDefault tells the UI which one applies.
      sessionModel: (state, getters, rootState) => modelForSession(getters.activeSession, rootState.settings.llm),
      // Model entry (from the loaded model list) for the active session, if known
      sessionModelInfo: (state, getters, rootState) => {
        const { providerId, model } = getters.sessionModel
        return (rootState.llmModels[providerId] || []).find(m => m.id === model) || null
      },
      modelVision: (state, getters, rootState) => {
        const { model } = getters.sessionModel
        if (!model) return null
        return resolveVisionSupport(getters.sessionModelInfo, rootState.settings.llm.visionOverrides, model)
      },
      // Whether the next message in the active session will include page images
      imagesEnabled: (state, getters, rootState) => {
        if (getters.modelVision === false || state.target?.kind === 'standalone') return false
        const override = getters.activeSession?.visionEnabled
        return typeof override === 'boolean' ? override : Boolean(rootState.settings.chat.visionEnabled)
      },
      isStandalone: (state) => state.target?.kind === 'standalone',
      // "untitled3" for a standalone chat
      chatName: (state) => (state.target?.kind === 'standalone' ? chatBaseName(state.target.path) : ''),
      // Whether the next reply may use web search / fetch
      webEnabled: (state, getters, rootState) => {
        if (getters.sessionModelInfo?.tools === false) return false
        const override = getters.activeSession?.webEnabled
        if (typeof override === 'boolean') return override
        const tools = rootState.settings.tools || {}
        return Boolean(state.target?.kind === 'standalone' ? tools.webStandalone : tools.webPdf)
      },
      sortedSessions: (state) => [...state.sessions].sort((a, b) => b.modified.localeCompare(a.modified)),
      // Total API-reported USD cost for the active session, or null when unavailable
      sessionCost: (state, getters) => sumSessionCost(getters.activeSession),
      // Cost of the most recent assistant reply on the active branch (for tooltips)
      lastReplyCost: (state, getters) => {
        const list = getters.activeMessages
        for (let i = list.length - 1; i >= 0; i--) {
          const m = list[i]
          if (m.role !== 'assistant') continue
          const cost = typeof m.cost === 'number' && Number.isFinite(m.cost) && m.cost >= 0
            ? m.cost
            : extractUsageCost(m.usage)
          if (cost !== null) return cost
        }
        return null
      },
      isStreaming: (state) => Boolean(state.streaming),
      isGenerating: (state) => Boolean(state.generating),
      // True while anything is talking to the model
      isBusy: (state) => Boolean(state.streaming || state.generating)
    },

    mutations: {
      RESET(state) {
        state.sessions = []
        state.activeSessionId = null
        state.target = null
        state.streaming = null
        state.generating = null
        state.viewer = { open: false, run: false, nonce: 0 }
        state.pendingContext = null
        state.attachedContexts = []
        state.attachedImages = []
        state.popout = false
        state.status = ''
        state.notice = ''
        state.lastRequest = null
      },
      SET_SESSIONS(state, { target, sessions }) {
        state.target = target
        state.sessions = sessions
        state.activeSessionId = [...sessions].sort((a, b) => b.modified.localeCompare(a.modified))[0]?.id || null
      },
      ADD_SESSION(state, session) {
        state.sessions.push(session)
        state.activeSessionId = session.id
      },
      SET_ACTIVE(state, id) {
        state.activeSessionId = id
      },
      SET_SESSION_MODEL(state, { id, providerId, model, effort = null }) {
        const session = findSession(state, id)
        if (!session) return
        session.provider = providerId || null
        session.model = providerId && model ? model : null
        session.effort = session.model && effort ? effort : null
      },
      SET_SESSION_WEB(state, { id, value }) {
        const session = findSession(state, id)
        if (session) session.webEnabled = value
      },
      // Tool activity of a streaming reply: add or update a step by id
      UPSERT_STEP(state, { sessionId, messageId, step }) {
        const message = findMessage(state, sessionId, messageId)
        if (!message) return
        const steps = message.steps || (message.steps = [])
        const existing = steps.find(s => s.id === step.id)
        if (existing) Object.assign(existing, step)
        else steps.push({ ...step })
      },
      // Text streamed before tool calls was only a preamble: drop it
      RESET_MESSAGE_CONTENT(state, { sessionId, messageId }) {
        const message = findMessage(state, sessionId, messageId)
        if (message) message.content = ''
      },
      ADD_MESSAGE_NOTICE(state, { sessionId, messageId, notice }) {
        const message = findMessage(state, sessionId, messageId)
        if (message && !(message.notices || []).includes(notice)) message.notices = [...(message.notices || []), notice]
      },
      SET_SESSION_VISION(state, { id, value }) {
        const session = findSession(state, id)
        if (session) session.visionEnabled = value
      },
      RENAME_SESSION(state, { id, title }) {
        const session = findSession(state, id)
        if (session) {
          session.title = title
          session.modified = now()
        }
      },
      REMOVE_SESSION(state, id) {
        state.sessions = state.sessions.filter(s => s.id !== id)
        if (state.activeSessionId === id) {
          state.activeSessionId = [...state.sessions].sort((a, b) => b.modified.localeCompare(a.modified))[0]?.id || null
        }
      },
      // Adds a message under message.parentId and shows it (branch pointer)
      ADD_MESSAGE(state, { sessionId, message }) {
        const session = findSession(state, sessionId)
        if (!session) return
        session.messages.push(message)
        setActiveChild(session, message.parentId ?? null, message.id)
        session.modified = now()
      },
      SET_ACTIVE_CHILD(state, { sessionId, parentId, childId }) {
        const session = findSession(state, sessionId)
        if (session) setActiveChild(session, parentId, childId)
      },
      APPEND_TO_MESSAGE(state, { sessionId, messageId, content, reasoning }) {
        const message = findMessage(state, sessionId, messageId)
        if (!message) return
        if (content) message.content += content
        if (reasoning) message.reasoning = (message.reasoning || '') + reasoning
      },
      UPDATE_MESSAGE(state, { sessionId, messageId, patch }) {
        const message = findMessage(state, sessionId, messageId)
        if (message) Object.assign(message, patch)
      },
      REMOVE_MESSAGES(state, { sessionId, ids }) {
        const session = findSession(state, sessionId)
        if (!session) return
        const remove = new Set(ids)
        session.messages = session.messages.filter(m => !remove.has(m.id))
        // Clear pointers to removed messages (activePath then picks a sibling)
        if (remove.has(session.rootActiveId)) session.rootActiveId = null
        for (const m of session.messages) if (remove.has(m.activeChildId)) m.activeChildId = null
        session.modified = now()
      },
      ADD_DOC_EVENT(state, { sessionId, event }) {
        const session = findSession(state, sessionId)
        if (!session) return
        session.docEvents = [...(session.docEvents || []), event]
      },
      UPDATE_DOC_EVENT(state, { sessionId, eventId, patch }) {
        const event = findSession(state, sessionId)?.docEvents?.find(e => e.id === eventId)
        if (event) Object.assign(event, patch)
      },
      SET_SESSION_DOCUMENT(state, { sessionId, document }) {
        const session = findSession(state, sessionId)
        if (session) {
          session.document = document
          session.modified = now()
        }
      },
      SET_GENERATING(state, generating) {
        state.generating = generating
      },
      BUMP_DOC_VERSION(state) {
        state.docVersion++
      },
      SET_VIEWER(state, { open, run = false }) {
        state.viewer = { open, run, nonce: state.viewer.nonce + 1 }
      },
      SET_STREAMING(state, streaming) {
        state.streaming = streaming
      },
      SET_FULLSCREEN(state, value) {
        state.fullscreen = value
      },
      SET_PENDING_CONTEXT(state, context) {
        state.pendingContext = context
      },
      ATTACH_CONTEXT(state, context) {
        const duplicate = state.attachedContexts.some(c =>
          c.kind === context.kind && c.pageId === context.pageId &&
          (context.kind === 'note'
            ? c.noteId === context.noteId
            : c.text === context.text && (c.messageId ?? null) === (context.messageId ?? null)))
        if (!duplicate) state.attachedContexts.push(context)
      },
      REMOVE_ATTACHED(state, id) {
        state.attachedContexts = state.attachedContexts.filter(c => c.id !== id)
      },
      SET_POPOUT(state, value) {
        state.popout = Boolean(value)
      },
      ATTACH_IMAGE(state, image) {
        state.attachedImages.push(image)
      },
      REMOVE_ATTACHED_IMAGE(state, id) {
        state.attachedImages = state.attachedImages.filter(image => image.id !== id)
      },
      CLEAR_ATTACHED_IMAGES(state) {
        state.attachedImages = []
      },
      CLEAR_ATTACHED(state) {
        state.attachedContexts = []
      },
      SET_STATUS(state, status) {
        state.status = status
      },
      SET_NOTICE(state, notice) {
        state.notice = notice
      },
      SET_LAST_REQUEST(state, info) {
        state.lastRequest = info
      }
    },

    actions: {
      async loadForPdf({ commit, state, dispatch }, pdfPath) {
        if (state.streaming || state.generating) await dispatch('stop')
        commit('RESET')
        if (!pdfPath || !ipcRenderer) return
        const target = { kind: 'pdf', path: pdfPath }
        const result = await ipcRenderer.invoke('chat:load', { pdfPath })
        if (!result?.success) {
          commit('SET_NOTICE', `Could not read the chat file: ${result?.error || 'unknown error'}`)
          commit('SET_SESSIONS', { target, sessions: [] })
          return
        }
        commit('SET_SESSIONS', { target, sessions: sanitizeSessions(result.data) })
      },

      // A standalone chat: exactly one session, stored in its own .chat file.
      // data is the parsed file, or null for a new (not yet saved) chat.
      async loadStandalone({ commit, state, dispatch }, { chatPath, data }) {
        if (state.streaming || state.generating) await dispatch('stop')
        commit('RESET')
        const sessions = sanitizeSessions(data).slice(0, 1)
        commit('SET_SESSIONS', { target: { kind: 'standalone', path: chatPath }, sessions })
        if (sessions.length === 0) await dispatch('newSession')
      },

      // Serializable file contents for the current target
      snapshot({ state }) {
        const standalone = state.target?.kind === 'standalone'
        const sessions = clone(state.sessions.filter(s => standalone || s.messages.length > 0))
        for (const session of sessions) {
          for (const message of session.messages) delete message.pending
        }
        return standalone
          ? { version: PDFCHAT_VERSION, kind: 'standalone', chatPath: state.target.path, sessions }
          : { version: PDFCHAT_VERSION, pdfPath: state.target?.path, sessions }
      },

      async persist({ state, commit, dispatch }) {
        if (!state.target || !ipcRenderer) return
        const data = await dispatch('snapshot')
        let result
        if (state.target.kind === 'standalone') {
          // Nothing is written for a chat that has not started yet
          if (!data.sessions.some(s => s.messages.length > 0)) return
          result = await ipcRenderer.invoke('chatfile:save', { chatPath: state.target.path, data })
        } else {
          result = await ipcRenderer.invoke('chat:save', { pdfPath: state.target.path, data })
        }
        if (!result?.success) commit('SET_NOTICE', `Could not save the chat: ${result?.error || 'unknown error'}`)
      },

      // Save As for a standalone chat: the main process copies it (and its
      // document) and then opens the copy
      async saveAs({ state, dispatch }) {
        if (state.target?.kind !== 'standalone' || !ipcRenderer) return null
        if (state.streaming || state.generating) await dispatch('stop')
        const data = await dispatch('snapshot')
        return ipcRenderer.invoke('chatfile:save-as', { chatPath: state.target.path, data })
      },

      newSession({ commit, getters, state }) {
        // Reuse an untouched session instead of piling up empty ones
        if (getters.activeSession && getters.activeSession.messages.length === 0) return getters.activeSession.id
        // A standalone chat has a single session
        if (state.target?.kind === 'standalone' && getters.activeSession) return getters.activeSession.id
        const session = {
          id: uuidv4(),
          title: state.target?.kind === 'standalone' ? chatBaseName(state.target.path) : 'New chat',
          created: now(),
          modified: now(),
          visionEnabled: null,
          webEnabled: null,
          provider: null,
          model: null,
          docEvents: [],
          document: null,
          rootActiveId: null,
          messages: []
        }
        commit('ADD_SESSION', session)
        return session.id
      },

      selectSession({ commit }, id) {
        commit('SET_ACTIVE', id)
      },

      renameSession({ commit, dispatch }, { id, title }) {
        const clean = String(title || '').trim()
        if (!clean) return
        commit('RENAME_SESSION', { id, title: clean })
        return dispatch('persist')
      },

      async deleteSession({ commit, dispatch, state }, id) {
        if (state.streaming?.sessionId === id) await dispatch('stop')
        commit('REMOVE_SESSION', id)
        return dispatch('persist')
      },

      // A pasted image for the next message (see utils/chatImages.js)
      attachImage({ commit, state, getters }, image) {
        if (getters.modelVision === false) {
          commit('SET_NOTICE', `${getters.sessionModel.model} can't read images. Choose a model that can (marked "vision" in the model picker) to paste images.`)
          return false
        }
        if (state.attachedImages.length >= MAX_IMAGES_PER_MESSAGE) {
          commit('SET_NOTICE', `Up to ${MAX_IMAGES_PER_MESSAGE} images per message.`)
          return false
        }
        commit('SET_NOTICE', '')
        commit('ATTACH_IMAGE', image)
        return true
      },

      // Move the chat into its own window (true) or back into the main one
      setPopout({ commit, dispatch }, value) {
        if (value) dispatch('setFullscreen', false)
        commit('SET_POPOUT', value)
      },

      // The model may have changed since the images were pasted
      canSendImages({ commit, state, getters }) {
        if (!state.attachedImages.length || getters.modelVision !== false) return true
        commit('SET_NOTICE', `${getters.sessionModel.model} can't read images. Remove them or choose a model that can.`)
        return false
      },

      removeAttachedImage({ commit }, id) {
        commit('REMOVE_ATTACHED_IMAGE', id)
      },

      async sendMessage({ commit, dispatch, state, getters }, { text }) {
        const input = String(text || '').trim()
        const images = state.attachedImages
        if (state.streaming || state.generating || (!input && state.attachedContexts.length === 0 && images.length === 0)) return false

        if (!getters.sessionModel.model) {
          commit('SET_NOTICE', 'Choose a provider and model in Settings → AI Chat first.')
          return false
        }
        if (!await dispatch('canSendImages')) return false
        commit('SET_NOTICE', '')

        const sessionId = getters.activeSession ? getters.activeSession.id : await dispatch('newSession')
        const session = getters.activeSession
        if (session.messages.length === 0 && !getters.isStandalone) {
          commit('RENAME_SESSION', { id: sessionId, title: sessionTitleFrom(input || (images.length ? 'Image' : 'Selected context')) })
        }

        // Continue the visible branch
        const path = activePath(getters.activeSession)
        const userMessage = {
          id: uuidv4(),
          role: 'user',
          parentId: path.length ? path[path.length - 1].id : null,
          activeChildId: null,
          content: input,
          contexts: clone(state.attachedContexts),
          ...(images.length ? { attachments: clone(images) } : {}),
          created: now()
        }
        commit('ADD_MESSAGE', { sessionId, message: userMessage })
        commit('CLEAR_ATTACHED')
        commit('CLEAR_ATTACHED_IMAGES')
        commit('SET_PENDING_CONTEXT', null)
        return dispatch('generateReply', { sessionId, userMessageId: userMessage.id })
      },

      // Request an assistant reply to the given user message (also used by retry)
      async generateReply({ commit, dispatch, state, getters, rootState, rootGetters }, { sessionId, userMessageId }) {
        const session = findSession(state, sessionId)
        const userMessage = session?.messages.find(m => m.id === userMessageId)
        if (!userMessage) return false
        // Only this branch's turns are sent, never other branches
        const history = ancestorsOf(session, userMessageId)

        const llm = rootState.settings.llm
        const webTools = getters.webEnabled
        // Tool guidance goes after the (cache-friendly) system prompt
        const withTools = (template) => (webTools && llm.toolsInstruction
          ? `${template}\n\n${llm.toolsInstruction}`
          : template)
        // The session's own model when chosen, else the Settings default
        const { providerId, model, effort } = modelForSession(session, llm)

        const assistantMessage = {
          id: uuidv4(),
          role: 'assistant',
          parentId: userMessage.id,
          activeChildId: null,
          content: '',
          reasoning: '',
          model,
          // Thinking effort the reply was requested with (shown as model:effort)
          effort,
          created: now(),
          pending: true
        }
        commit('ADD_MESSAGE', { sessionId, message: assistantMessage })
        const fail = (code, message) => {
          commit('UPDATE_MESSAGE', { sessionId, messageId: assistantMessage.id, patch: { pending: false, error: { code, message } } })
          commit('SET_STREAMING', null)
          commit('SET_STATUS', '')
          return dispatch('persist').then(() => false)
        }

        const requestId = uuidv4()
        commit('SET_STREAMING', { requestId, sessionId, messageId: assistantMessage.id })

        let messages
        if (state.target?.kind === 'standalone') {
          messages = buildRequestMessages({
            systemTemplate: withTools(llm.standaloneSystemTemplate),
            userTemplate: llm.userTemplate,
            title: chatBaseName(state.target.path),
            documentText: '',
            history,
            userMessage: { input: userMessage.content, contexts: userMessage.contexts, attachments: userMessage.attachments },
            includeAttachments: getters.modelVision !== false
          })
          commit('SET_LAST_REQUEST', {
            estimatedTokens: messages.reduce((sum, m) => sum + estimateTokens(messageText(m)), 0),
            images: countImages(messages),
            truncated: false,
            includedPages: [],
            totalPages: 0
          })
        } else try {
          commit('SET_STATUS', 'Reading document…')
          const pages = await extractDocumentPages(rootGetters.visiblePages, rootGetters.getPageSource)
          // Pages to keep when the document is too long: attached context and
          // the page being read
          const currentIndex = rootGetters.visiblePages.indexOf(rootState.viewPage ?? rootState.currentPage)
          const focusPages = [
            ...userMessage.contexts.map(c => c.page).filter(Boolean),
            ...(currentIndex >= 0 ? [currentIndex + 1] : [])
          ]
          const doc = formatDocument(pages, { budgetTokens: llm.contextBudgetTokens, focusPages })

          // Page images for vision models (never stored; the message records
          // which pages were sent)
          const images = []
          if (getters.imagesEnabled) {
            commit('SET_STATUS', 'Rendering page images…')
            const pageIds = selectVisionPages({
              mode: rootState.settings.chat.visionPages,
              contexts: userMessage.contexts,
              visiblePages: rootGetters.visiblePages,
              viewPage: rootState.viewPage ?? rootState.currentPage,
              max: rootState.settings.chat.maxVisionPages
            })
            for (const pageId of pageIds) {
              const source = rootGetters.getPageSource(pageId)
              if (!source?.document) continue
              images.push({
                pageId,
                page: rootGetters.visiblePages.indexOf(pageId) + 1,
                dataUrl: await renderPageImage(source.document, source.actualPage)
              })
            }
          }
          commit('UPDATE_MESSAGE', {
            sessionId,
            messageId: userMessage.id,
            patch: { images: images.map(({ page, pageId }) => ({ page, pageId })) }
          })

          messages = buildRequestMessages({
            systemTemplate: withTools(llm.systemTemplate),
            userTemplate: llm.userTemplate,
            title: String(rootState.pdfPath || 'document').split(/[\\/]/).pop(),
            documentText: doc.text,
            history,
            userMessage: { input: userMessage.content, contexts: userMessage.contexts, attachments: userMessage.attachments },
            images,
            includeAttachments: getters.modelVision !== false
          })
          commit('SET_LAST_REQUEST', {
            // Text only; image token cost depends on the provider
            estimatedTokens: messages.reduce((sum, m) => sum + estimateTokens(messageText(m)), 0),
            images: countImages(messages),
            truncated: doc.truncated,
            includedPages: doc.includedPages,
            totalPages: doc.totalPages
          })
        } catch (err) {
          return fail('prompt', `Could not prepare the request: ${err.message}`)
        }

        // The user may have pressed Stop while the document was being read
        if (state.streaming?.requestId !== requestId) return false
        commit('SET_STATUS', '')

        if (!ipcRenderer) return fail('config', 'Chat is only available in the desktop app')
        const started = await ipcRenderer.invoke('llm:chat-start', {
          requestId,
          providerId,
          baseUrl: llm.baseUrls?.[providerId],
          model,
          reasoningEffort: effort,
          messages,
          temperature: llm.temperature,
          webTools,
          // Stable per conversation: providers such as OpenCode Go route and
          // cache prompts by it
          sessionId
        })
        if (!started?.started) return fail('start', started?.error || 'Could not start the request')
        return true
      },

      // Called by the IPC plugin when a stream finishes or fails
      async finishStream({ commit, state, dispatch, rootState }, { requestId, result, error }) {
        const streaming = state.streaming
        if (!streaming || streaming.requestId !== requestId) return
        const patch = { pending: false }
        if (result) {
          if (result.model) patch.model = result.model
          if (result.usage) patch.usage = result.usage
          if (result.finishReason) patch.finishReason = result.finishReason
          const session = findSession(state, streaming.sessionId)
          const existing = findMessage(state, streaming.sessionId, streaming.messageId)
          const { providerId, model: configuredModel } = modelForSession(session, rootState.settings.llm)
          const modelId = result.model || existing?.model || configuredModel
          const pricing = (rootState.llmModels?.[providerId] || []).find(m => m.id === modelId)?.pricing || null
          const cost = extractUsageCost(result.usage, { topLevelCost: result.cost, pricing })
          if (cost !== null) patch.cost = cost
        }
        if (error) patch.error = { code: error.code, message: error.message }
        commit('UPDATE_MESSAGE', { sessionId: streaming.sessionId, messageId: streaming.messageId, patch })
        commit('SET_STREAMING', null)
        commit('SET_STATUS', '')
        await dispatch('persist')
      },

      async stop({ state, dispatch }) {
        if (state.generating) {
          const { requestId } = state.generating
          if (ipcRenderer) await ipcRenderer.invoke('llm:chat-abort', { requestId })
          await dispatch('finishGenerate', { requestId, error: { code: 'aborted', message: 'Stopped' } })
        }
        const streaming = state.streaming
        if (!streaming) return
        if (ipcRenderer) await ipcRenderer.invoke('llm:chat-abort', { requestId: streaming.requestId })
        // Covers a stop while still reading the document (no stream yet); a
        // live stream's own error event is then ignored as stale
        await dispatch('finishStream', {
          requestId: streaming.requestId,
          error: { code: 'aborted', message: 'Stopped' }
        })
      },

      // Choose the model for the active session (null/empty = Settings default).
      // Remembered with the session until changed.
      async setSessionModel({ commit, getters, dispatch }, { providerId = null, model = null, effort = null } = {}) {
        let session = getters.activeSession
        if (!session) {
          await dispatch('newSession')
          session = getters.activeSession
        }
        commit('SET_SESSION_MODEL', { id: session.id, providerId, model, effort })
        if (session.messages.length) return dispatch('persist')
      },

      // Change the thinking effort of the active session's model (null = the
      // model's default). On the Settings default model this makes the model
      // the session's own choice, so Settings stay as they are.
      setSessionEffort({ getters, dispatch }, effort = null) {
        const { providerId, model } = getters.sessionModel
        if (!model) return
        return dispatch('setSessionModel', { providerId, model, effort })
      },

      // Fetch (and cache in the root store) the model list of a provider
      async loadModels({ commit, rootState }, providerId) {
        if (!ipcRenderer) return { success: false, error: 'Not running in the desktop app' }
        const provider = LLM_PROVIDERS[providerId]
        const baseUrl = rootState.settings.llm.baseUrls?.[providerId] ?? provider?.baseUrl
        const result = await ipcRenderer.invoke('llm:list-models', { providerId, baseUrl })
        if (result?.success) commit('SET_LLM_MODELS', { providerId, models: result.models }, { root: true })
        return result
      },

      // Turn web tools on/off for the active session
      setSessionWeb({ commit, getters, dispatch }, value) {
        const session = getters.activeSession
        if (!session) return
        commit('SET_SESSION_WEB', { id: session.id, value })
        if (session.messages.length) return dispatch('persist')
      },

      // Turn page images on/off for the active session
      setSessionVision({ commit, getters, dispatch }, value) {
        const session = getters.activeSession
        if (!session) return
        commit('SET_SESSION_VISION', { id: session.id, value })
        if (session.messages.length) return dispatch('persist')
      },

      // Edit a user message and regenerate: the edited text becomes a new
      // sibling of the original (a new branch, even when unchanged) with a
      // fresh reply. The original branch is kept and can be switched back to.
      async editAndRegenerate({ commit, dispatch, state, getters }, { messageId, text, contexts, attachments }) {
        const session = getters.activeSession
        if (!session || state.streaming) return false
        const original = session.messages.find(m => m.id === messageId)
        if (!original || original.role !== 'user') return false
        const input = String(text || '').trim()
        const keptContexts = clone(contexts ?? original.contexts ?? [])
        const keptImages = clone(attachments ?? original.attachments ?? [])
        if (!input && keptContexts.length === 0 && keptImages.length === 0) return false
        if (!getters.sessionModel.model) {
          commit('SET_NOTICE', 'Choose a provider and model in Settings → AI Chat first.')
          return false
        }
        commit('SET_NOTICE', '')

        const edited = {
          id: uuidv4(),
          role: 'user',
          parentId: original.parentId ?? null,
          activeChildId: null,
          content: input,
          contexts: keptContexts,
          ...(keptImages.length ? { attachments: keptImages } : {}),
          created: now()
        }
        commit('ADD_MESSAGE', { sessionId: session.id, message: edited })
        return dispatch('generateReply', { sessionId: session.id, userMessageId: edited.id })
      },

      // Show the branch containing a message (keeps where the user last was below it)
      switchBranch({ commit, dispatch, state, getters }, messageId) {
        const session = getters.activeSession
        if (!session || state.streaming) return false
        const updates = pointersToShow(session, messageId)
        if (updates.length === 0) return false
        for (const { parentId, childId } of updates) {
          commit('SET_ACTIVE_CHILD', { sessionId: session.id, parentId, childId })
        }
        dispatch('persist')
        return true
      },

      // Step to the previous (-1) or next (+1) alternative at a fork
      switchSibling({ dispatch, getters }, { messageId, offset }) {
        const session = getters.activeSession
        const message = session?.messages.find(m => m.id === messageId)
        const siblings = siblingsOf(session, message)
        const index = siblings.findIndex(m => m.id === messageId)
        const target = siblings[index + offset]
        return target ? dispatch('switchBranch', target.id) : false
      },

      // Delete one alternative at a fork (with everything below it). Only
      // allowed when another alternative remains, so the conversation itself
      // is never removed this way.
      deleteBranch({ commit, dispatch, state, getters }, messageId) {
        const session = getters.activeSession
        if (!session || state.streaming) return false
        const message = session.messages.find(m => m.id === messageId)
        const siblings = siblingsOf(session, message)
        if (!message || siblings.length < 2) return false
        const index = siblings.findIndex(m => m.id === messageId)
        const neighbour = siblings[index - 1] || siblings[index + 1]
        const wasShown = activePath(session).some(m => m.id === messageId)
        commit('REMOVE_MESSAGES', { sessionId: session.id, ids: [...subtreeIds(session, messageId)] })
        if (wasShown) {
          commit('SET_ACTIVE_CHILD', { sessionId: session.id, parentId: message.parentId ?? null, childId: neighbour.id })
        }
        dispatch('persist')
        return true
      },

      // Retry the last reply of the visible branch in place (no new branch).
      // Used for failed or stopped replies; Regenerate creates a branch instead.
      retry({ commit, dispatch, state, getters }, { withoutImages = false } = {}) {
        const session = getters.activeSession
        if (!session || state.streaming) return false
        if (withoutImages) commit('SET_SESSION_VISION', { id: session.id, value: false })
        const path = activePath(session)
        const last = path[path.length - 1]
        const previous = path[path.length - 2]
        if (last?.role !== 'assistant' || previous?.role !== 'user') return false
        commit('REMOVE_MESSAGES', { sessionId: session.id, ids: [last.id] })
        return dispatch('generateReply', { sessionId: session.id, userMessageId: previous.id })
      },

      // Run a slash command typed in the composer. Returns true when the text
      // was a command (handled here, never sent to the model).
      async runCommand({ commit, dispatch, getters }, text) {
        const command = parseCommand(text)
        if (!command) return false
        if (!getters.isStandalone) {
          commit('SET_NOTICE', `/${command.name} is available in standalone chats (File → New Chat).`)
          return true
        }
        commit('SET_NOTICE', '')
        if (command.name === 'generate') await dispatch('generateDocument', { steer: command.steer })
        else if (command.name === 'open') commit('SET_VIEWER', { open: true, run: command.run })
        else if (command.name === 'close') commit('SET_VIEWER', { open: false })
        return true
      },

      // /generate: write "<chat>.qmd" from the visible conversation (and the
      // current document, if any). This is the only code path that changes
      // the document.
      async generateDocument({ commit, dispatch, state, getters, rootState }, { steer = '' } = {}) {
        const session = getters.activeSession
        if (!getters.isStandalone || !session || state.streaming || state.generating) return false
        const { providerId, model, effort } = getters.sessionModel
        if (!model) {
          commit('SET_NOTICE', 'Choose a provider and model in Settings → AI Chat first.')
          return false
        }
        const path = activePath(session)
        if (!path.some(m => m.role === 'assistant' && m.content)) {
          commit('SET_NOTICE', 'Chat first: /generate turns the conversation into a document.')
          return false
        }
        if (!ipcRenderer) return false

        const event = {
          id: uuidv4(),
          kind: 'generate',
          steer: String(steer || '').trim(),
          afterMessageId: path[path.length - 1].id,
          status: 'running',
          chars: 0,
          model,
          created: now()
        }
        commit('ADD_DOC_EVENT', { sessionId: session.id, event })
        const fail = (message) => {
          commit('UPDATE_DOC_EVENT', { sessionId: session.id, eventId: event.id, patch: { status: 'error', error: message } })
          commit('SET_GENERATING', null)
          return dispatch('persist').then(() => false)
        }

        const current = await ipcRenderer.invoke('doc:read', { chatPath: state.target.path })
        if (!current?.success) return fail(`Could not read the document: ${current?.error || 'unknown error'}`)
        const coveredMessageId = current.exists ? session.document?.coveredMessageId || null : null
        const llm = rootState.settings.llm
        const messages = buildGenerateMessages({
          template: llm.generateTemplate,
          title: getters.chatName,
          transcript: formatTranscript(path, { coveredMessageId }),
          currentDocument: current.exists ? current.content : '',
          steer: event.steer
        })

        const requestId = uuidv4()
        commit('SET_GENERATING', { requestId, sessionId: session.id, eventId: event.id, afterMessageId: event.afterMessageId })
        const started = await ipcRenderer.invoke('llm:chat-start', {
          requestId,
          providerId,
          baseUrl: llm.baseUrls?.[providerId],
          model,
          reasoningEffort: effort,
          messages,
          temperature: llm.temperature,
          webTools: false,
          sessionId: session.id
        })
        if (!started?.started) return fail(started?.error || 'Could not start the request')
        return true
      },

      // Called by the IPC plugin when the document request finishes or fails
      async finishGenerate({ commit, dispatch, state, getters, rootState }, { requestId, result, error }) {
        const generating = state.generating
        if (!generating || generating.requestId !== requestId) return
        const { sessionId, eventId, afterMessageId } = generating
        const patch = (p) => commit('UPDATE_DOC_EVENT', { sessionId, eventId, patch: p })
        if (result) {
          const session = findSession(state, sessionId)
          const { providerId, model: configuredModel } = modelForSession(session, rootState.settings.llm)
          const modelId = result.model || configuredModel
          const pricing = (rootState.llmModels?.[providerId] || []).find(m => m.id === modelId)?.pricing || null
          const cost = extractUsageCost(result.usage, { topLevelCost: result.cost, pricing })
          const usagePatch = {}
          if (result.usage) usagePatch.usage = result.usage
          if (cost !== null) usagePatch.cost = cost
          if (Object.keys(usagePatch).length) patch(usagePatch)
        }
        let failure = error ? error.message : null
        if (!failure && result?.finishReason === 'length') {
          failure = 'The document was cut off by the model\'s output limit, so it was not saved. Try a model with a longer output or ask for a shorter document.'
        }
        if (!failure) {
          let content
          try {
            content = extractQmd(result?.content, getters.chatName || 'Notes')
          } catch (err) {
            failure = err.message
          }
          if (!failure) {
            const written = await ipcRenderer.invoke('doc:write', { chatPath: state.target.path, content })
            if (written?.success) {
              patch({ status: 'done', chars: content.length, docName: written.docPath.split(/[\\/]/).pop() })
              commit('SET_SESSION_DOCUMENT', { sessionId, document: { coveredMessageId: afterMessageId, generated: now() } })
              commit('BUMP_DOC_VERSION')
            } else {
              failure = `Could not save the document: ${written?.error || 'unknown error'}`
            }
          }
        }
        if (failure) patch(error?.code === 'aborted' ? { status: 'cancelled' } : { status: 'error', error: failure })
        commit('SET_GENERATING', null)
        await dispatch('persist')
      },

      setFullscreen({ commit }, value) {
        commit('SET_FULLSCREEN', Boolean(value))
      },

      setPendingContext({ commit, state }, context) {
        if (!context) {
          commit('SET_PENDING_CONTEXT', null)
          return
        }
        // Keep the same id when updating the pending chip for the same note so
        // Vue updates it in place instead of re-mounting & re-animating it.
        const existing = state.pendingContext
        const id = existing && context.kind === 'note' && existing.kind === 'note' && existing.noteId === context.noteId
          ? existing.id
          : uuidv4()
        commit('SET_PENDING_CONTEXT', { id, ...context })
      },

      attachPendingContext({ commit, state }) {
        if (!state.pendingContext) return
        commit('ATTACH_CONTEXT', state.pendingContext)
        commit('SET_PENDING_CONTEXT', null)
      },

      removeAttachedContext({ commit }, id) {
        commit('REMOVE_ATTACHED', id)
      }
    }
  }
}

/**
 * Vuex plugin wiring the main-process stream events into the chat module and
 * (re)loading sessions whenever a PDF is opened. Text deltas are batched so
 * the message re-renders at most every ~30 ms.
 */
export function createChatPlugin({ ipcRenderer, flushDelayMs = 30 }) {
  return (store) => {
    // A standalone chat clears the PDF; it loads its own sessions
    store.watch(
      (state) => state.pdfDocument,
      (document) => { if (document) store.dispatch('chat/loadForPdf', store.state.pdfPath) }
    )

    if (!ipcRenderer?.on) return

    let buffer = { requestId: null, content: '', reasoning: '' }
    let timer = null

    const flush = () => {
      clearTimeout(timer)
      timer = null
      const streaming = store.state.chat.streaming
      if (streaming && buffer.requestId === streaming.requestId && (buffer.content || buffer.reasoning)) {
        store.commit('chat/APPEND_TO_MESSAGE', {
          sessionId: streaming.sessionId,
          messageId: streaming.messageId,
          content: buffer.content,
          reasoning: buffer.reasoning
        })
      }
      buffer = { requestId: null, content: '', reasoning: '' }
    }

    ipcRenderer.on('llm:chat-delta', (event, { requestId, content, reasoning }) => {
      const generating = store.state.chat.generating
      if (generating && requestId === generating.requestId) {
        const docEvent = store.getters['chat/activeSession']?.docEvents?.find(e => e.id === generating.eventId)
        if (content) {
          store.commit('chat/UPDATE_DOC_EVENT', {
            sessionId: generating.sessionId,
            eventId: generating.eventId,
            patch: { chars: (docEvent?.chars || 0) + content.length }
          })
        }
        return
      }
      // Late events from a stopped/replaced request
      if (requestId !== store.state.chat.streaming?.requestId) return
      if (buffer.requestId && buffer.requestId !== requestId) flush()
      buffer.requestId = requestId
      buffer.content += content || ''
      buffer.reasoning += reasoning || ''
      if (!timer) timer = setTimeout(flush, flushDelayMs)
    })

    // Tool steps, preamble resets and notices from the agent loop
    ipcRenderer.on('llm:chat-activity', (event, { requestId, type, step, message }) => {
      const streaming = store.state.chat.streaming
      if (!streaming || requestId !== streaming.requestId) return
      flush()
      const target = { sessionId: streaming.sessionId, messageId: streaming.messageId }
      if (type === 'step') store.commit('chat/UPSERT_STEP', { ...target, step })
      else if (type === 'reset') store.commit('chat/RESET_MESSAGE_CONTENT', target)
      else if (type === 'notice') store.commit('chat/ADD_MESSAGE_NOTICE', { ...target, notice: message })
    })

    ipcRenderer.on('llm:chat-done', (event, { requestId, ...result }) => {
      if (requestId === store.state.chat.generating?.requestId) {
        store.dispatch('chat/finishGenerate', { requestId, result })
        return
      }
      flush()
      store.dispatch('chat/finishStream', { requestId, result })
    })

    ipcRenderer.on('llm:chat-error', (event, { requestId, code, message }) => {
      if (requestId === store.state.chat.generating?.requestId) {
        store.dispatch('chat/finishGenerate', { requestId, error: { code, message } })
        return
      }
      flush()
      store.dispatch('chat/finishStream', { requestId, error: { code, message } })
    })
  }
}
