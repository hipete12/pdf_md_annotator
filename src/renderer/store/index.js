import { createStore } from 'vuex'
import { markRaw } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import {
  createDefaultSettings,
  isSafePropertyKey,
  mergeSettings,
  normalizeAutoSaveDelay,
  pickSettings,
  sanitizeDocumentSettings
} from '../../common/constants'
import {
  DEFAULT_STANDALONE_SYSTEM_TEMPLATE, DEFAULT_SYSTEM_TEMPLATE, PREVIOUS_STANDALONE_SYSTEM_TEMPLATES, PREVIOUS_SYSTEM_TEMPLATES
} from '../../common/llm'
import { createChatModule, createChatPlugin } from './chat'
import { createSearchModule } from './search'
import { normalizeColor, planHighlight, sanitizeHighlights } from '../utils/highlights'
import defaultPlatform from '../platform'


// Plain deep copy for annotation snapshots kept in the undo/redo history
const clone = (value) => JSON.parse(JSON.stringify(value))

/**
 * Build the JSON-serializable .pdfmark contents for the current state
 * (a plain copy avoids "An object could not be cloned" errors over IPC).
 * Records the creation time on the first save of a new .pdfmark.
 */
function snapshotPdfmark(state, commit) {
  const now = new Date().toISOString()
  if (!state.pdfmarkCreated) commit('SET_PDFMARK_CREATED', now)

  return clone({
    version: state.pdfmarkVersion,
    pdfPath: state.pdfPath,
    created: state.pdfmarkCreated,
    modified: now,
    annotations: state.annotations,
    highlights: state.highlights,
    pageOrder: state.pageOrder,
    deletedPages: state.deletedPages,
    concatenatedPdfs: state.concatenatedPdfs,
    settings: {
      markdown: state.settings.markdown,
      latex: state.settings.latex
    }
  })
}

/**
 * Destroy the loaded PDF.js documents to free worker/memory resources.
 * destroy() can throw if a document was already destroyed or is mid-load.
 */
function releasePdfDocuments(state) {
  const docs = [state.pdfDocument, ...Object.values(state.additionalPdfs || {})]
  for (const doc of docs) {
    if (doc && typeof doc.destroy === 'function') {
      try {
        doc.destroy()
      } catch (e) {
        // Best-effort cleanup
      }
    }
  }
}

/**
 * Create a new store instance. Tests pass a mock platform (see
 * platform/mock.js); the app uses the default store exported below.
 */
export function createAppStore({ platform = defaultPlatform, renderPageImage, autoSaveDelayMs } = {}) {
  // Inactivity auto-save timer (per store instance)
  let autoSaveTimer = null
  const clearAutoSaveTimer = () => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
  }

  return createStore({
    modules: {
      chat: createChatModule({ platform, ...(renderPageImage ? { renderPageImage } : {}) }),
      search: createSearchModule()
    },
    
    plugins: [createChatPlugin({ platform })],
    
    state: () => ({
      // What the window shows: null (welcome screen), 'pdf' or 'chat'
      // (a standalone chat, see chatPath)
      mode: null,
      chatPath: null,
    
      // PDF state
      pdfPath: null,
      pdfDocument: null,
      pageCount: 0,
      currentPage: 1,
      // Page under the middle of the viewer, updated while scrolling
      // (currentPage is only changed by explicit navigation)
      viewPage: null,
      // { pageId, nonce }: ask the viewer to scroll to a page
      scrollRequest: null,
      scale: 1.0,
      pageOrder: [], // Array of page indices for reordering
      deletedPages: [], // Track deleted pages
    
      // Sidebar state
      sidebarVisible: true,
      sidebarWidth: 200,
      selectedPages: [], // Multi-select support
    
      // Annotations
      annotations: {}, // { pageIndex: [annotation, ...] }
      highlights: {}, // { pageIndex: [highlight, ...] } (see utils/highlights.js)
      selectedAnnotation: null,
    
      // Settings
      settings: createDefaultSettings(),
    
      // Chat models fetched per provider: { [providerId]: [model, ...] }
      // (see normalizeModelList in common/llm.js). Not persisted.
      llmModels: {},
    
      // UI state
      settingsModalOpen: false,
      isDirty: false, // Track unsaved changes
    
      // Undo/Redo history
      undoStack: [],
      redoStack: [],
      maxUndoSteps: 50,
    
      // Concatenated PDFs tracking
      // Each entry: { pdfPath: string, pageStart: number, pageCount: number, position: string }
      concatenatedPdfs: [],
    
      // Additional loaded PDF documents (for concatenated PDFs)
      // Keyed by pdfPath, values are PDF.js document objects
      additionalPdfs: {},
    
      // .pdfmark file version for extensibility
      pdfmarkVersion: '1.0.0',
    
      // When the .pdfmark for the current PDF was first created (ISO string),
      // null until it is loaded or first saved
      pdfmarkCreated: null
    }),

    getters: {
      currentPageAnnotations: (state) => {
        return state.annotations[state.currentPage] || []
      },
    
      visiblePages: (state) => {
        return state.pageOrder.filter(idx => !state.deletedPages.includes(idx))
      },
    
      hasUnsavedChanges: (state) => state.isDirty,
    
      annotationById: (state) => (id) => {
        for (const pageAnnotations of Object.values(state.annotations)) {
          const found = pageAnnotations.find(a => a.id === id)
          if (found) return found
        }
        return null
      },
    
      latexMacros: (state) => state.settings.latex.macros,
    
      // Map a virtual page number to its source PDF and actual page within that PDF
      // Returns { document, actualPage } where document is the PDF.js document
      getPageSource: (state) => (virtualPage) => {
        // If no concatenated PDFs, all pages are from main document
        if (!state.concatenatedPdfs || state.concatenatedPdfs.length === 0) {
          return { 
            document: state.pdfDocument, 
            actualPage: virtualPage, 
            pdfPath: state.pdfPath 
          }
        }
      
        // Check concatenated PDFs first
        for (const concat of state.concatenatedPdfs) {
          const pageEnd = concat.pageStart + concat.pageCount - 1
          if (virtualPage >= concat.pageStart && virtualPage <= pageEnd) {
            const actualPage = virtualPage - concat.pageStart + 1
            const document = state.additionalPdfs[concat.pdfPath]
            return { document, actualPage, pdfPath: concat.pdfPath }
          }
        }
      
        // Otherwise it's from the main PDF
        // Need to account for shifted page numbers if PDFs were added to beginning
        let mainPageOffset = 0
        for (const concat of state.concatenatedPdfs) {
          if (concat.position === 'beginning') {
            mainPageOffset += concat.pageCount
          }
        }
      
        // The actual page in main PDF
        const actualPage = virtualPage - mainPageOffset
        return { 
          document: state.pdfDocument, 
          actualPage, 
          pdfPath: state.pdfPath 
        }
      }
    },

    mutations: {
      SET_PDF_DOCUMENT(state, { document, path }) {
        clearAutoSaveTimer()
        releasePdfDocuments(state)
        state.mode = 'pdf'
        state.chatPath = null
        // Use markRaw to prevent Vue's Proxy from wrapping the PDF document
        // PDF.js uses private class fields (#) which don't work through Proxy
        state.pdfDocument = markRaw(document)
        state.pdfPath = path
        state.pageCount = document.numPages
        state.pageOrder = Array.from({ length: document.numPages }, (_, i) => i + 1)
        state.deletedPages = []
        state.annotations = {}
        state.highlights = {}
        state.concatenatedPdfs = []
        state.additionalPdfs = {}
        state.currentPage = 1
        state.viewPage = null
        state.scrollRequest = null
        state.pdfmarkCreated = null
        state.isDirty = false
      },
    
      // Leave the PDF (if any) and show a standalone chat, or the welcome
      // screen when chatPath is null
      SHOW_STANDALONE(state, chatPath) {
        clearAutoSaveTimer()
        releasePdfDocuments(state)
        state.mode = chatPath ? 'chat' : null
        state.chatPath = chatPath
        state.pdfDocument = null
        state.pdfPath = null
        state.pageCount = 0
        state.pageOrder = []
        state.deletedPages = []
        state.annotations = {}
        state.highlights = {}
        state.concatenatedPdfs = []
        state.additionalPdfs = {}
        state.selectedAnnotation = null
        state.selectedPages = []
        state.currentPage = 1
        state.viewPage = null
        state.scrollRequest = null
        state.pdfmarkCreated = null
        state.undoStack = []
        state.redoStack = []
        state.isDirty = false
      },
    
      SET_CURRENT_PAGE(state, page) {
        state.currentPage = page
      },
    
      SET_VIEW_PAGE(state, pageId) {
        state.viewPage = pageId
      },
    
      REQUEST_PAGE_SCROLL(state, pageId) {
        state.scrollRequest = { pageId, nonce: (state.scrollRequest?.nonce || 0) + 1 }
      },
    
      SET_SCALE(state, scale) {
        state.scale = Math.max(0.25, Math.min(4, scale))
      },
    
      SET_SIDEBAR_VISIBLE(state, visible) {
        state.sidebarVisible = visible
      },
    
      SET_SIDEBAR_WIDTH(state, width) {
        state.sidebarWidth = width
      },
    
      SET_SELECTED_PAGES(state, pages) {
        state.selectedPages = pages
      },
    
      REORDER_PAGES(state, { fromIndex, toIndex }) {
        const [removed] = state.pageOrder.splice(fromIndex, 1)
        state.pageOrder.splice(toIndex, 0, removed)
        state.isDirty = true
      },
    
      DELETE_PAGES(state, pageIndices) {
        pageIndices.forEach(idx => {
          if (!state.deletedPages.includes(idx)) {
            state.deletedPages.push(idx)
          }
        })
        state.selectedPages = []
        state.isDirty = true
      },
    
      RESTORE_PAGE(state, pageIndex) {
        state.deletedPages = state.deletedPages.filter(idx => idx !== pageIndex)
        state.isDirty = true
      },
    
      ADD_ANNOTATION(state, { pageIndex, annotation }) {
        if (!state.annotations[pageIndex]) {
          state.annotations[pageIndex] = []
        }
        state.annotations[pageIndex].push({
          id: uuidv4(),
          type: 'markdown',
          x: annotation.x,
          y: annotation.y,
          width: state.settings.annotationBox.defaultWidth,
          height: state.settings.annotationBox.defaultHeight,
          content: '',
          style: { ...state.settings.markdown },
          isCollapsed: false,
          collapsedTitle: '',
          created: new Date().toISOString(),
          modified: new Date().toISOString(),
          ...annotation
        })
        state.isDirty = true
      },
    
      UPDATE_ANNOTATION(state, { id, updates }) {
        for (const pageAnnotations of Object.values(state.annotations)) {
          const annotation = pageAnnotations.find(a => a.id === id)
          if (annotation) {
            Object.assign(annotation, updates, { modified: new Date().toISOString() })
            state.isDirty = true
            break
          }
        }
      },
    
      DELETE_ANNOTATION(state, id) {
        for (const [pageIndex, pageAnnotations] of Object.entries(state.annotations)) {
          const index = pageAnnotations.findIndex(a => a.id === id)
          if (index !== -1) {
            pageAnnotations.splice(index, 1)
            state.isDirty = true
            break
          }
        }
      },
    
      SET_SELECTED_ANNOTATION(state, id) {
        state.selectedAnnotation = id
      },
    
      TOGGLE_ANNOTATION_COLLAPSED(state, id) {
        for (const pageAnnotations of Object.values(state.annotations)) {
          const annotation = pageAnnotations.find(a => a.id === id)
          if (annotation) {
            annotation.isCollapsed = !annotation.isCollapsed
            state.isDirty = true
            break
          }
        }
      },
    
      SET_ANNOTATION_COLLAPSED_TITLE(state, { id, title }) {
        for (const pageAnnotations of Object.values(state.annotations)) {
          const annotation = pageAnnotations.find(a => a.id === id)
          if (annotation) {
            annotation.collapsedTitle = title
            annotation.isCollapsed = true
            state.isDirty = true
            break
          }
        }
      },
    
      LOAD_ANNOTATIONS(state, data) {
        if (data) {
          state.annotations = data.annotations || {}
          state.highlights = sanitizeHighlights(data.highlights)
          state.pageOrder = data.pageOrder || state.pageOrder
          state.deletedPages = data.deletedPages || []
          state.pdfmarkVersion = data.version || '1.0.0'
          state.pdfmarkCreated = data.created || null
          state.concatenatedPdfs = data.concatenatedPdfs || []
        
          // Merge only per-document settings (markdown, latex) from .pdfmark;
          // app-level settings (llm, quarto, chat, ...) are never loaded from
          // untrusted document files.
          if (data.settings) {
            const safeDocSettings = sanitizeDocumentSettings(data.settings)
            const merged = { ...state.settings }
            for (const [section, values] of Object.entries(safeDocSettings)) {
              merged[section] = { ...state.settings[section], ...values }
            }
            state.settings = merged
          }
        }
        state.isDirty = false
      },
    
      // Set an additional PDF document (for loading saved concatenated PDFs)
      SET_ADDITIONAL_PDF(state, { pdfPath, document }) {
        if (!state.additionalPdfs) {
          state.additionalPdfs = {}
        }
        state.additionalPdfs[pdfPath] = markRaw(document)
      },
    
      // Add concatenated PDF info and update pages
      ADD_CONCATENATED_PDF(state, { position, pdfPath, pageCount, document }) {
        const currentPageCount = state.pageOrder.length
      
        // Create entry for saving (without document reference)
        const entry = { 
          pdfPath, 
          pageCount,
          position,
          pageStart: position === 'beginning' ? 1 : currentPageCount + 1
        }
      
        if (position === 'beginning') {
          // Shift existing page numbers in pageOrder
          const shiftedPageOrder = state.pageOrder.map(p => p + pageCount)
          const newPages = Array.from({ length: pageCount }, (_, i) => i + 1)
          state.pageOrder = [...newPages, ...shiftedPageOrder]
        
          // Shift annotations page keys
          const shiftedAnnotations = {}
          for (const [pageKey, annotations] of Object.entries(state.annotations)) {
            shiftedAnnotations[parseInt(pageKey) + pageCount] = annotations
          }
          state.annotations = shiftedAnnotations
          const shiftedHighlights = {}
          for (const [pageKey, highlights] of Object.entries(state.highlights)) {
            shiftedHighlights[parseInt(pageKey) + pageCount] = highlights
          }
          state.highlights = shiftedHighlights
        
          // Shift deleted pages
          state.deletedPages = state.deletedPages.map(p => p + pageCount)
        
          // Shift existing concatenatedPdfs page starts
          state.concatenatedPdfs.forEach(pdf => {
            pdf.pageStart += pageCount
          })
          state.concatenatedPdfs.unshift(entry)
        } else {
          // Add to end
          const newPages = Array.from({ length: pageCount }, (_, i) => currentPageCount + i + 1)
          state.pageOrder = [...state.pageOrder, ...newPages]
          state.concatenatedPdfs.push(entry)
        }
      
        // Store the document reference (using markRaw to avoid Vue proxy issues)
        if (!state.additionalPdfs) {
          state.additionalPdfs = {}
        }
        state.additionalPdfs[pdfPath] = markRaw(document)
      
        state.pageCount = state.pageOrder.length
        state.isDirty = true
      },
    
      // Apply settings loaded from disk on top of the defaults. Not a user
      // edit, so it must not mark the document as having unsaved changes.
      HYDRATE_SETTINGS(state, settings) {
        state.settings = mergeSettings(createDefaultSettings(), pickSettings(settings))
        // An unmodified old default prompt follows the new default
        if (PREVIOUS_SYSTEM_TEMPLATES.includes(state.settings.llm.systemTemplate)) {
          state.settings.llm.systemTemplate = DEFAULT_SYSTEM_TEMPLATE
        }
        if (PREVIOUS_STANDALONE_SYSTEM_TEMPLATES.includes(state.settings.llm.standaloneSystemTemplate)) {
          state.settings.llm.standaloneSystemTemplate = DEFAULT_STANDALONE_SYSTEM_TEMPLATE
        }
      },
    
      SET_SETTINGS(state, settings) {
        state.settings = { ...state.settings, ...settings }
        state.isDirty = true
      },
    
      SET_SETTING(state, { path, value }) {
        const keys = String(path || '').split('.')
        if (!keys.length || keys.some(k => !isSafePropertyKey(k))) return
        let obj = state.settings
        for (let i = 0; i < keys.length - 1; i++) {
          if (!obj || typeof obj[keys[i]] !== 'object' || obj[keys[i]] === null) return
          obj = obj[keys[i]]
        }
        obj[keys[keys.length - 1]] = value
        // Only these settings are saved into the .pdfmark; app-level settings
        // (theme, chat panel, LLM provider, ...) don't make the document dirty
        if (keys[0] === 'markdown' || keys[0] === 'latex') state.isDirty = true
      },
    
      SET_LLM_MODELS(state, { providerId, models }) {
        state.llmModels = { ...state.llmModels, [providerId]: models }
      },
    
      SET_SETTINGS_MODAL(state, open) {
        state.settingsModalOpen = open
      },
    
      SET_PDFMARK_CREATED(state, created) {
        state.pdfmarkCreated = created
      },
    
      MARK_CLEAN(state) {
        state.isDirty = false
      },
    
      // Re-insert an annotation (undo of delete / redo of create)
      INSERT_ANNOTATION(state, { pageIndex, annotation }) {
        if (!state.annotations[pageIndex]) {
          state.annotations[pageIndex] = []
        }
        state.annotations[pageIndex].push(clone(annotation))
        state.isDirty = true
      },
    
      // Text highlights: add [{ pageId, highlight }] / remove by id
      INSERT_HIGHLIGHTS(state, items) {
        for (const { pageId, highlight } of items) {
          if (!state.highlights[pageId]) state.highlights[pageId] = []
          state.highlights[pageId].push(clone(highlight))
        }
        if (items.length) state.isDirty = true
      },

      REMOVE_HIGHLIGHTS(state, ids) {
        const remove = new Set(ids)
        if (!remove.size) return
        for (const [pageId, list] of Object.entries(state.highlights)) {
          const kept = list.filter(h => !remove.has(h.id))
          if (kept.length === list.length) continue
          if (kept.length) state.highlights[pageId] = kept
          else delete state.highlights[pageId]
        }
        state.isDirty = true
      },

      // Undo/Redo mutations
      // Record a new user action; this invalidates anything that could be redone
      PUSH_UNDO(state, action) {
        state.undoStack.push(action)
        if (state.undoStack.length > state.maxUndoSteps) {
          state.undoStack.shift()
        }
        state.redoStack = []
      },
    
      // Move an action back onto the undo stack during redo (keeps redoStack)
      RESTORE_UNDO(state, action) {
        state.undoStack.push(action)
        if (state.undoStack.length > state.maxUndoSteps) {
          state.undoStack.shift()
        }
      },
    
      // Vuex commits cannot return values: read the top entry first, then pop
      POP_UNDO(state) {
        state.undoStack.pop()
      },
    
      PUSH_REDO(state, action) {
        state.redoStack.push(action)
      },
    
      POP_REDO(state) {
        state.redoStack.pop()
      },
    
      CLEAR_HISTORY(state) {
        state.undoStack = []
        state.redoStack = []
      }
    },

    actions: {
      async loadSettings({ commit }) {
        if (!platform) return
        try {
          const settings = await platform.invoke('get-settings')
          commit('HYDRATE_SETTINGS', settings)
        } catch (err) {
          console.error('Failed to load settings:', err)
        }
      },
    
      async saveSettings({ state }) {
        if (!platform) return
        try {
          // state.settings is a reactive Proxy, which IPC cannot clone
          await platform.invoke('set-settings', clone(state.settings))
        } catch (err) {
          console.error('Failed to save settings:', err)
        }
      },
    
      autoSave({ state, dispatch }) {
        clearAutoSaveTimer()
        if (!state.settings.autoSave?.enabled) return
        if (!state.pdfPath || !state.isDirty) return
        const delayMs = typeof autoSaveDelayMs === 'number'
          ? autoSaveDelayMs
          : normalizeAutoSaveDelay(state.settings.autoSave.delaySeconds) * 1000
        autoSaveTimer = setTimeout(async () => {
          autoSaveTimer = null
          if (state.settings.autoSave?.enabled && state.pdfPath && state.isDirty) {
            await dispatch('savePdfmark', { commit: true })
          }
        }, delayMs)
        if (autoSaveTimer && typeof autoSaveTimer.unref === 'function') autoSaveTimer.unref()
      },

      cancelAutoSave() {
        clearAutoSaveTimer()
      },
    
      async savePdfmark({ state, commit }, { commit: commitFile = true } = {}) {
        if (!state.pdfPath || !platform) return
        if (commitFile) clearAutoSaveTimer()
      
        const data = snapshotPdfmark(state, commit)
      
        try {
          await platform.invoke('save-pdfmark', {
            pdfPath: state.pdfPath,
            data
          })
        
          if (commitFile) {
            await platform.invoke('commit-pdfmark', {
              pdfPath: state.pdfPath
            })
            commit('MARK_CLEAN')
          }
        } catch (err) {
          console.error('Failed to save .pdfmark:', err)
        }
      },
    
      // Save As: the main process asks for a new .pdf path, copies the PDF
      // there, writes the matching .pdfmark and reopens the app on the copy.
      // Resolves to the IPC result ({ success, cancelled, pdfPath, error }).
      async savePdfmarkAs({ state, commit }) {
        if (!state.pdfPath || !platform) return null
      
        const data = snapshotPdfmark(state, commit)
      
        try {
          const result = await platform.invoke('save-pdf-as', {
            sourcePdfPath: state.pdfPath,
            data
          })
          if (result && result.success) {
            clearAutoSaveTimer()
            commit('MARK_CLEAN')
          }
          return result
        } catch (err) {
          console.error('Failed to save as:', err)
          return { success: false, error: err.message }
        }
      },
    
      // Open a standalone chat (from the main process 'open-chat' event)
      async openStandaloneChat({ commit, dispatch, state }, { chatPath, data }) {
        // Write pending note edits (auto-save file) before leaving the PDF
        if (state.pdfPath && state.isDirty) await dispatch('savePdfmark', { commit: false })
        commit('SHOW_STANDALONE', chatPath)
        await dispatch('chat/loadStandalone', { chatPath, data })
      },
    
      // Back to the welcome screen
      async closeWorkspace({ commit, dispatch, state }) {
        if (state.chat.streaming || state.chat.generating) await dispatch('chat/stop')
        if (state.pdfPath && state.isDirty) await dispatch('savePdfmark', { commit: false })
        commit('SHOW_STANDALONE', null)
        commit('chat/RESET')
        if (platform) await platform.invoke('window:reset-title')
      },
    
      loadPdfmark({ commit }, data) {
        commit('LOAD_ANNOTATIONS', data)
        commit('CLEAR_HISTORY')
      },
    
      createAnnotation({ commit, dispatch, state }, { pageIndex, x, y }) {
        commit('ADD_ANNOTATION', {
          pageIndex,
          annotation: { x, y }
        })
      
        // Find the newly created annotation (last one on the page)
        const pageAnnotations = state.annotations[pageIndex] || []
        const newAnnotation = pageAnnotations[pageAnnotations.length - 1]
        if (newAnnotation) {
          commit('PUSH_UNDO', {
            type: 'CREATE_ANNOTATION',
            pageIndex,
            annotation: clone(newAnnotation)
          })
        }
        dispatch('autoSave')
      },
    
      updateAnnotation({ commit, dispatch, getters }, { id, updates, skipUndo = false }) {
        // Save previous state for undo (unless skipping)
        if (!skipUndo) {
          const annotation = getters.annotationById(id)
          if (annotation) {
            commit('PUSH_UNDO', {
              type: 'UPDATE_ANNOTATION',
              id,
              previousState: clone(annotation),
              newState: clone({ ...annotation, ...updates })
            })
          }
        }
      
        commit('UPDATE_ANNOTATION', { id, updates })
        dispatch('autoSave')
      },
    
      deleteAnnotation({ commit, dispatch, getters, state }, id) {
        // Save for undo
        const annotation = getters.annotationById(id)
        let pageIndex = null
      
        // Find which page this annotation is on
        for (const [page, annotations] of Object.entries(state.annotations)) {
          if (annotations.find(a => a.id === id)) {
            pageIndex = parseInt(page)
            break
          }
        }
      
        if (annotation && pageIndex !== null) {
          commit('PUSH_UNDO', {
            type: 'DELETE_ANNOTATION',
            pageIndex,
            annotation: clone(annotation)
          })
        }
      
        commit('DELETE_ANNOTATION', id)
        dispatch('autoSave')
      },
    
      // Replace highlights in one undoable step: removed / added are
      // [{ pageId, highlight }] (adding, removing and recoloring are all this)
      replaceHighlights({ commit, dispatch }, { removed = [], added = [] }) {
        if (!removed.length && !added.length) return
        commit('REMOVE_HIGHLIGHTS', removed.map(item => item.highlight.id))
        commit('INSERT_HIGHLIGHTS', added)
        commit('PUSH_UNDO', { type: 'REPLACE_HIGHLIGHTS', removed: clone(removed), added: clone(added) })
        dispatch('autoSave')
      },

      // Highlight selected text: targets = [{ pageId, rects, text }] (page units)
      highlightTargets({ state, dispatch }, { targets, color }) {
        const value = normalizeColor(color || state.settings.ui.highlightColor)
        const { removed, added } = planHighlight(state.highlights, targets)
        const created = new Date().toISOString()
        return dispatch('replaceHighlights', {
          removed,
          added: added.map(({ pageId, rects, text }) => ({
            pageId,
            highlight: { id: uuidv4(), color: value, rects, text, created }
          }))
        })
      },

      removeHighlights({ state, dispatch }, ids) {
        const wanted = new Set(ids)
        const removed = []
        for (const [pageId, list] of Object.entries(state.highlights)) {
          for (const highlight of list) {
            if (wanted.has(highlight.id)) removed.push({ pageId: Number(pageId), highlight })
          }
        }
        return dispatch('replaceHighlights', { removed })
      },

      recolorHighlights({ state, dispatch }, { ids, color }) {
        const value = normalizeColor(color)
        const wanted = new Set(ids)
        const removed = []
        for (const [pageId, list] of Object.entries(state.highlights)) {
          for (const highlight of list) {
            if (wanted.has(highlight.id) && highlight.color !== value) removed.push({ pageId: Number(pageId), highlight })
          }
        }
        return dispatch('replaceHighlights', {
          removed,
          added: removed.map(({ pageId, highlight }) => ({ pageId, highlight: { ...highlight, color: value } }))
        })
      },

      // Remember the colour picked for new highlights
      setHighlightColor({ commit, dispatch, state }, color) {
        const value = normalizeColor(color)
        if (state.settings.ui.highlightColor === value) return
        commit('SET_SETTING', { path: 'ui.highlightColor', value })
        dispatch('saveSettings')
      },

      // Undo action
      undo({ commit, dispatch, state }) {
        if (state.undoStack.length === 0) return
      
        const action = state.undoStack[state.undoStack.length - 1]
        commit('POP_UNDO')
        commit('PUSH_REDO', action)
      
        switch (action.type) {
          case 'CREATE_ANNOTATION':
            // Undo create = delete the annotation
            commit('DELETE_ANNOTATION', action.annotation.id)
            break
          
          case 'UPDATE_ANNOTATION':
            // Undo update = restore previous state
            commit('UPDATE_ANNOTATION', {
              id: action.id,
              updates: clone(action.previousState)
            })
            break
          
          case 'DELETE_ANNOTATION':
            // Undo delete = recreate the annotation
            commit('INSERT_ANNOTATION', {
              pageIndex: action.pageIndex,
              annotation: action.annotation
            })
            break

          case 'REPLACE_HIGHLIGHTS':
            commit('REMOVE_HIGHLIGHTS', action.added.map(item => item.highlight.id))
            commit('INSERT_HIGHLIGHTS', action.removed)
            break
        }
      
        dispatch('autoSave')
      },
    
      // Redo action
      redo({ commit, dispatch, state }) {
        if (state.redoStack.length === 0) return
      
        const action = state.redoStack[state.redoStack.length - 1]
        commit('POP_REDO')
        commit('RESTORE_UNDO', action)
      
        switch (action.type) {
          case 'CREATE_ANNOTATION':
            // Redo create = recreate the annotation
            commit('INSERT_ANNOTATION', {
              pageIndex: action.pageIndex,
              annotation: action.annotation
            })
            break
          
          case 'UPDATE_ANNOTATION':
            // Redo update = apply new state
            commit('UPDATE_ANNOTATION', {
              id: action.id,
              updates: clone(action.newState)
            })
            break
          
          case 'DELETE_ANNOTATION':
            // Redo delete = delete again
            commit('DELETE_ANNOTATION', action.annotation.id)
            break

          case 'REPLACE_HIGHLIGHTS':
            commit('REMOVE_HIGHLIGHTS', action.removed.map(item => item.highlight.id))
            commit('INSERT_HIGHLIGHTS', action.added)
            break
        }
      
        dispatch('autoSave')
      },
    
      selectAnnotation({ commit, state }, id) {
        // If selecting a different annotation, collapse the previously selected one if it has a title
        if (state.selectedAnnotation && state.selectedAnnotation !== id) {
          const prevAnnotation = this.getters.annotationById(state.selectedAnnotation)
          if (prevAnnotation && prevAnnotation.collapsedTitle) {
            commit('UPDATE_ANNOTATION', {
              id: state.selectedAnnotation,
              updates: { isCollapsed: true }
            })
          }
        }
      
        // Expand the newly selected annotation
        if (id) {
          commit('UPDATE_ANNOTATION', {
            id,
            updates: { isCollapsed: false }
          })
        }
      
        commit('SET_SELECTED_ANNOTATION', id)
      },
    
      hideAnnotation({ commit, dispatch }, { id, title }) {
        commit('SET_ANNOTATION_COLLAPSED_TITLE', { id, title })
        // Deselect so the annotation immediately renders in its smaller
        // collapsed form instead of remaining expanded while selected.
        commit('SET_SELECTED_ANNOTATION', null)
        dispatch('autoSave')
      },
    
      unhideAnnotation({ commit, dispatch }, id) {
        commit('UPDATE_ANNOTATION', {
          id,
          updates: { isCollapsed: false, collapsedTitle: '' }
        })
        dispatch('autoSave')
      },
    
      reorderPages({ commit, dispatch }, payload) {
        commit('REORDER_PAGES', payload)
        dispatch('autoSave')
      },
    
      deletePages({ commit, dispatch }, pageIndices) {
        commit('DELETE_PAGES', pageIndices)
        dispatch('autoSave')
      }
    }
  })
}

export default createAppStore()
