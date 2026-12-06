<template>
  <div class="app-shell">
    <!-- Windows/Linux: our own title bar and menu, in the app theme -->
    <TitleBar v-if="customTitleBar" />

    <!-- Linux AppImage fallback notice when user namespaces are restricted -->
    <div
      v-if="sandboxDisabled && !sandboxBannerDismissed"
      class="sandbox-warning-banner"
      role="alert"
    >
      <span>Chromium sandbox is disabled (unprivileged user namespaces are restricted on this system). Be cautious opening untrusted PDFs.</span>
      <button
        class="sandbox-warning-dismiss"
        title="Dismiss"
        aria-label="Dismiss sandbox warning"
        @click="sandboxBannerDismissed = true"
      >
        ×
      </button>
    </div>

    <div 
      class="app-container" 
      @dragover.prevent
      @drop="handleDrop"
    >
      <!-- Sidebar -->
      <Sidebar 
        v-if="pdfDocument"
        :collapsed="!sidebarVisible"
        @toggle="toggleSidebar"
      />
    
      <!-- Sidebar toggle button when collapsed -->
      <button 
        v-if="pdfDocument && !sidebarVisible"
        class="sidebar-expand-btn"
        @click="toggleSidebar"
        title="Show sidebar"
      >
        ▶
      </button>
    
      <!-- Standalone chat: the chat fills the window -->
      <div
        v-if="mode === 'chat'"
        class="chat-workspace"
      >
        <ChatPanel
          :key="chatPath"
          standalone
          @close="closeWorkspace"
          @open-settings="openSettings"
          @new-chat="newChat"
          @save-as="saveChatAs"
        />
        <DocumentViewer
          v-if="viewerOpen"
          :key="`doc-${chatPath}`"
          @open-settings="openSettings"
        />
      </div>

      <!-- Main content -->
      <div
        v-else
        class="main-content"
      >
        <!-- Toolbar -->
        <Toolbar 
          v-if="pdfDocument"
          :chat-open="chatVisible"
          @zoom-in="zoomIn"
          @zoom-out="zoomOut"
          @zoom-reset="zoomReset"
          @open-settings="openSettings"
          @toggle-chat="toggleChat"
        />
      
        <!-- PDF Viewer -->
        <PdfViewer 
          v-if="pdfDocument"
          ref="pdfViewer"
        />
      
        <!-- Welcome screen when no PDF is loaded -->
        <WelcomeScreen 
          v-else
          @open-file="openFile"
          @new-chat="newChat"
          @open-recent="openRecent"
        />

        <!-- Find in the PDF (Ctrl+F) -->
        <PdfSearchBar v-if="pdfDocument && searchOpen" />
      </div>
    
      <!-- Chat (right side, resizable; can go full screen) -->
      <ChatPanel
        v-if="pdfDocument && chatVisible && !chatPopout"
        @close="toggleChat"
        @open-settings="openSettings"
      />
      <!-- ...or popped out into its own window -->
      <ChatPopout
        v-if="pdfDocument && chatVisible && chatPopout"
        :title="popoutTitle"
        @dock="dockChat"
        @window="onPopoutWindow"
        @open-settings="openSettings"
      />
    
      <!-- Settings Modal -->
      <SettingsModal 
        v-if="settingsModalOpen"
        @close="closeSettings"
      />
    </div>
  </div>
</template>

<script>
import { computed, nextTick, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue'
import { useStore } from 'vuex'
import * as pdfjsLib from 'pdfjs-dist'
import Sidebar from './components/Sidebar.vue'
import Toolbar from './components/Toolbar.vue'
import PdfViewer from './components/PdfViewer.vue'
import WelcomeScreen from './components/WelcomeScreen.vue'
import SettingsModal from './components/SettingsModal.vue'
import ChatPanel from './components/chat/ChatPanel.vue'
import DocumentViewer from './components/DocumentViewer.vue'
import TitleBar from './components/TitleBar.vue'
import PdfSearchBar from './components/PdfSearchBar.vue'
import ChatPopout from './components/chat/ChatPopout.vue'
import { usesCustomTitleBar } from '../common/menuModel'

import platform from './platform'
import { basename, dirname, join } from './utils/paths'

if (!platform) console.warn('Running outside the desktop app')

// Configure PDF.js worker path
if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs'
}

// Configure PDF.js to handle rendering errors gracefully
const pdfOptions = {
  verbosity: 0, // Reduce console warnings
  standardFontDataUrl: null,
  enableXfa: false,
  isEvalSupported: false,
  disableAutoFetch: false,
  disableStream: false,
  disableFontFace: false
}

export default {
  name: 'App',
  
  components: {
    Sidebar,
    Toolbar,
    PdfViewer,
    WelcomeScreen,
    SettingsModal,
    ChatPanel,
    DocumentViewer,
    TitleBar,
    PdfSearchBar,
    ChatPopout
  },
  
  setup() {
    const store = useStore()
    const pdfViewer = ref(null)
    const sandboxDisabled = ref(false)
    const sandboxBannerDismissed = ref(false)
    
    // Track the in-flight PDF loading task so it can be cancelled if the user
    // opens another PDF before the current one finishes loading.
    let currentLoadingTask = null

    // PDF-only select-all mode used to keep copied text free of annotations.
    let pdfSelectAllActive = false
    let pdfSelectAllText = ''
    
    // Computed properties
    const pdfDocument = computed(() => store.state.pdfDocument)
    const mode = computed(() => store.state.mode)
    const chatPath = computed(() => store.state.chatPath)
    const viewerOpen = computed(() => mode.value === 'chat' && store.state.chat.viewer.open)
    const sidebarVisible = computed(() => store.state.sidebarVisible)
    const settingsModalOpen = computed(() => store.state.settingsModalOpen)
    const settings = computed(() => store.state.settings)
    const chatVisible = computed(() => Boolean(store.state.settings.chat?.panelVisible))
    const customTitleBar = Boolean(platform) && usesCustomTitleBar(platform.os)
    const searchOpen = computed(() => store.state.search.open)
    const chatPopout = computed(() => store.state.chat.popout)
    const popoutTitle = computed(() => `Chat - ${String(store.state.pdfPath || '').split(/[\\/]/).pop()}`)

    // Theme classes go on <html> so everything inherits them, including the
    // body background, native form controls and scrollbars (color-scheme)
    const isDark = computed(() => settings.value?.ui?.theme === 'dark')
    watchEffect(() => {
      const root = document.documentElement
      root.classList.toggle('theme-dark', isDark.value)
      root.classList.toggle('invert-pdf', isDark.value && Boolean(settings.value?.ui?.invertPdf))
      root.classList.toggle('custom-titlebar', customTitleBar)
    })
    // A new document closes Find; reordered, deleted or added pages search again
    watch(pdfDocument, (doc) => {
      store.dispatch('search/close')
      // Leaving the PDF closes the chat's own window (another PDF keeps it)
      if (!doc) store.dispatch('chat/setPopout', false)
    })
    watch(() => store.getters.visiblePages, () => {
      if (searchOpen.value) store.dispatch('search/run')
    })

    // Re-arm or cancel the inactivity auto-save timer when dirty state or
    // auto-save settings change, and reset it on user activity while dirty.
    watch(
      () => [store.state.isDirty, settings.value?.autoSave?.enabled, settings.value?.autoSave?.delaySeconds],
      ([dirty, enabled]) => {
        if (dirty && enabled) store.dispatch('autoSave')
        else store.dispatch('cancelAutoSave')
      }
    )

    const onUserActivity = () => {
      if (store.state.isDirty && settings.value?.autoSave?.enabled) {
        store.dispatch('autoSave')
      }
    }

    // Native UI drawn by Electron (and the window background) follows suit
    watch(isDark, (dark) => {
      platform?.send('theme:changed', dark ? 'dark' : 'light')
    }, { immediate: true })
    
    // Methods
    const toggleSidebar = () => {
      store.commit('SET_SIDEBAR_VISIBLE', !sidebarVisible.value)
    }
    
    const toggleChat = () => {
      const visible = !chatVisible.value
      store.commit('SET_SETTING', { path: 'chat.panelVisible', value: visible })
      if (!visible) {
        store.dispatch('chat/setFullscreen', false)
        store.dispatch('chat/setPopout', false)
      }
      store.dispatch('saveSettings')
    }

    // The popped-out chat window: back into the main window, and the app's
    // shortcuts (zoom, save, find...) work there too
    const dockChat = () => store.dispatch('chat/setPopout', false)
    let popoutWindow = null
    const onPopoutWindow = (win) => {
      popoutWindow?.removeEventListener('keydown', handleGlobalKeydown)
      popoutWindow = win
      win?.addEventListener('keydown', handleGlobalKeydown)
    }
    const handlePopoutBounds = (bounds) => {
      if (!bounds) return
      store.commit('SET_SETTING', { path: 'chat.popoutBounds', value: bounds })
      store.dispatch('saveSettings')
    }
    
    const zoomIn = () => {
      store.commit('SET_SCALE', store.state.scale + 0.25)
    }
    
    const zoomOut = () => {
      store.commit('SET_SCALE', store.state.scale - 0.25)
    }
    
    const zoomReset = () => {
      store.commit('SET_SCALE', 1.0)
    }

    // Zoom keys (Ctrl +/-/0) and the View menu zoom the chat while it has
    // focus (e.g. while typing a message) and the PDF otherwise. A standalone
    // chat has no PDF, so there they always zoom the chat. The toolbar
    // buttons always zoom the PDF.
    const zoomTargetsChat = (el) => mode.value === 'chat' || Boolean(el?.closest?.('.chat-panel'))

    const zoomShortcut = (action, el = document.activeElement) => {
      if (zoomTargetsChat(el)) {
        window.dispatchEvent(new CustomEvent('chat:zoom', { detail: action }))
        return
      }
      if (action === 'in') zoomIn()
      else if (action === 'out') zoomOut()
      else zoomReset()
    }

    // Find in the PDF (Ctrl+F, Edit > Find): opens the search bar, starting
    // from the PDF text selected on the page, if any
    const canSearch = () => mode.value === 'pdf' && Boolean(pdfDocument.value) && !settingsModalOpen.value

    const selectedPdfText = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
      const anchor = selection.anchorNode?.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode?.parentElement
      if (!anchor?.closest('.textLayer')) return ''
      const text = selection.toString().replace(/\s+/g, ' ').trim()
      return text.length <= 200 ? text : ''
    }

    const openSearch = () => {
      if (!canSearch()) return
      const query = selectedPdfText()
      store.dispatch('search/open', query ? { query } : {})
    }

    // F3 / Shift+F3 (Edit > Find Next / Previous): open the bar first if needed
    const findStep = (direction) => {
      if (!canSearch()) return
      if (!searchOpen.value) openSearch()
      else store.dispatch('search/step', direction)
    }
    
    const openSettings = () => {
      store.commit('SET_SETTINGS_MODAL', true)
    }
    
    const closeSettings = () => {
      store.commit('SET_SETTINGS_MODAL', false)
    }
    
    const openFile = async () => {
      if (!platform) return
      await platform.invoke('open-file-dialog')
    }
    
    // Standalone chats: the main process picks the file and sends 'open-chat'
    const newChat = async () => {
      if (platform) await platform.invoke('chatfile:new')
    }
    const openRecent = async (filePath) => {
      if (platform) await platform.invoke('open-path', filePath)
    }
    const saveChatAs = () => store.dispatch('chat/saveAs')
    const closeWorkspace = () => store.dispatch('closeWorkspace')
    const handleOpenChat = (payload) => {
      store.dispatch('openStandaloneChat', payload)
    }
    
    const loadPdf = async (filePath, annotations) => {
      if (!platform) return
      let loadingTask = null
      try {
        // If a previous load is still in flight, cancel/destroy it before starting a new one
        if (currentLoadingTask) {
          try {
            currentLoadingTask.destroy()
          } catch (e) {
            // Best-effort cleanup; ignore errors from already-settled tasks
          }
          currentLoadingTask = null
        }
        
        console.log('Loading PDF:', filePath)
        const buffer = await platform.invoke('read-pdf-file', filePath)
        if (!buffer) {
          console.error('Failed to read PDF file')
          return
        }
        
        console.log('Buffer received, length:', buffer.length || buffer.byteLength)
        
        // Convert Buffer to Uint8Array for PDF.js
        const uint8Array = new Uint8Array(buffer)
        console.log('Uint8Array created, length:', uint8Array.length)
        
        // Load PDF with error handling options
        loadingTask = pdfjsLib.getDocument({
          data: uint8Array,
          verbosity: 0, // Suppress non-critical warnings
          standardFontDataUrl: null,
          stopAtErrors: false, // Continue even if some pages have errors
          isEvalSupported: false,
          useSystemFonts: true,
          disableFontFace: false,
          fontExtraProperties: false,
          pdfBug: false,
          maxImageSize: -1, // Allow large images
          cMapUrl: null,
          cMapPacked: false
        })
        currentLoadingTask = loadingTask
        
        const pdf = await loadingTask.promise
        if (currentLoadingTask === loadingTask) currentLoadingTask = null
        console.log('PDF loaded, pages:', pdf.numPages)
        
        store.commit('SET_PDF_DOCUMENT', { document: pdf, path: filePath })
        
        if (annotations) {
          store.dispatch('loadPdfmark', annotations)
          
          // Load concatenated PDFs if any
          if (annotations.concatenatedPdfs && annotations.concatenatedPdfs.length > 0) {
            await loadConcatenatedPdfs(annotations.concatenatedPdfs)
          }
        }
      } catch (err) {
        if (currentLoadingTask === loadingTask) currentLoadingTask = null
        console.error('Failed to load PDF:', err)
      }
    }
    
    // Load additional concatenated PDFs from saved .pdfmark data
    const loadConcatenatedPdfs = async (concatenatedPdfs) => {
      if (!platform) return
      const mainDir = dirname(store.state.pdfPath || '')

      for (const concat of concatenatedPdfs) {
        try {
          if (!concat?.pdfPath || dirname(concat.pdfPath) !== mainDir) {
            console.warn('Skipping concatenated PDF outside document folder:', concat?.pdfPath)
            continue
          }
          console.log('Loading concatenated PDF:', concat.pdfPath)
          const buffer = await platform.invoke('read-pdf-file', concat.pdfPath)
          if (!buffer) {
            console.warn('Could not load concatenated PDF:', concat.pdfPath)
            continue
          }
          
          const uint8Array = new Uint8Array(buffer)
          const loadingTask = pdfjsLib.getDocument({
            data: uint8Array,
            verbosity: 0,
            stopAtErrors: false,
            isEvalSupported: false,
            useSystemFonts: true
          })
          const pdf = await loadingTask.promise
          
          // Store the document reference without modifying page order (it's already correct from saved data)
          store.commit('SET_ADDITIONAL_PDF', { pdfPath: concat.pdfPath, document: pdf })
        } catch (err) {
          console.error('Failed to load concatenated PDF:', concat.pdfPath, err)
        }
      }
    }
    
    // IPC event handlers
    const handleOpenPdf = ({ filePath, annotations }) => {
      loadPdf(filePath, annotations)
    }
    
    const handleSaveFile = () => {
      if (mode.value === 'chat') store.dispatch('chat/persist')
      else store.dispatch('savePdfmark', { commit: true })
    }
    
    const handleSaveFileAs = () => {
      if (mode.value === 'chat') store.dispatch('chat/saveAs')
      else store.dispatch('savePdfmarkAs')
    }
    
    const handleToggleSidebar = () => {
      toggleSidebar()
    }
    
    const handleHighlightSelection = () => {
      if (canSearch()) window.dispatchEvent(new Event('pdf:toggle-highlight'))
    }
    const handleFind = () => openSearch()
    const handleFindNext = () => findStep(1)
    const handleFindPrevious = () => findStep(-1)
    const handleZoomIn = () => zoomShortcut('in')
    const handleZoomOut = () => zoomShortcut('out')
    const handleZoomReset = () => zoomShortcut('reset')
    const handleOpenSettings = () => openSettings()
    const handleToggleChat = () => {
      if (pdfDocument.value) toggleChat()
    }
    // Ctrl+L: attach the current selection (PDF text, reply or selected note)
    // to the next chat message, opening the chat first if needed
    const handleAttachSelection = async () => {
      if (mode.value === 'chat') {
        window.dispatchEvent(new Event('chat:attach-selection'))
        return
      }
      if (!pdfDocument.value) return
      if (!chatVisible.value) {
        toggleChat()
        await nextTick()
      }
      window.dispatchEvent(new Event('chat:attach-selection'))
    }
    
    // Lifecycle
    let unsubscribers = []
    onMounted(() => {
      // Load settings
      store.dispatch('loadSettings')
      
      // Main-process events (only in the desktop app)
      if (platform) {
        platform.invoke('window:get-state')
          .then(state => { if (state?.sandboxDisabled) sandboxDisabled.value = true })
          .catch(() => {})
        unsubscribers = [
          ['open-pdf', handleOpenPdf],
          ['open-chat', handleOpenChat],
          ['save-file', handleSaveFile],
          ['save-file-as', handleSaveFileAs],
          ['toggle-sidebar', handleToggleSidebar],
          ['chat-popout:bounds', handlePopoutBounds],
          ['highlight-selection', handleHighlightSelection],
          ['find', handleFind],
          ['find-next', handleFindNext],
          ['find-previous', handleFindPrevious],
          ['zoom-in', handleZoomIn],
          ['zoom-out', handleZoomOut],
          ['zoom-reset', handleZoomReset],
          ['open-settings', handleOpenSettings],
          ['toggle-chat', handleToggleChat],
          ['chat-attach-selection', handleAttachSelection]
        ].map(([channel, handler]) => platform.on(channel, handler))
      }
      
      // Global keyboard shortcuts
      window.addEventListener('keydown', handleGlobalKeydown)

      // Clean PDF-only copy handling for Ctrl+A selections
      document.addEventListener('copy', handlePdfSelectAllCopy)
      document.addEventListener('mousedown', clearPdfSelectAllMode, true)
      document.addEventListener('selectionchange', handlePdfSelectionChange)
      // Reset the auto-save inactivity timer on user interaction
      window.addEventListener('keydown', onUserActivity, true)
      window.addEventListener('mousedown', onUserActivity, true)
    })
    
    onUnmounted(() => {
      unsubscribers.forEach(unsubscribe => unsubscribe())
      unsubscribers = []
      
      window.removeEventListener('keydown', handleGlobalKeydown)
      window.removeEventListener('keydown', onUserActivity, true)
      window.removeEventListener('mousedown', onUserActivity, true)
      document.removeEventListener('copy', handlePdfSelectAllCopy)
      document.removeEventListener('mousedown', clearPdfSelectAllMode, true)
      document.removeEventListener('selectionchange', handlePdfSelectionChange)
    })
    
    const getElementTarget = (target) => {
      if (!target) return null
      if (target.nodeType === Node.ELEMENT_NODE) return target
      return target.parentElement || null
    }

    const isTextEntryTarget = (target) => {
      const element = getElementTarget(target)
      if (!element || typeof element.closest !== 'function') return false
      return Boolean(element.closest(
        'textarea, input, select, [contenteditable]:not([contenteditable="false"])'
      ))
    }

    const clearPdfSelectAllMode = () => {
      pdfSelectAllActive = false
      pdfSelectAllText = ''
      document.querySelector('.pdf-pages-container')
        ?.classList.remove('pdf-select-all-mode')
    }

    const selectAllPdfText = () => {
      const selection = window.getSelection()
      if (!selection) return false

      const annotationLayers = Array.from(
        document.querySelectorAll('.pdf-pages-container .annotation-layer')
      )
      const previousDisplays = annotationLayers.map(layer => layer.style.display)
      let text = ''

      try {
        // Hide annotation overlays so their text/emoji cannot enter the Range.
        for (const layer of annotationLayers) {
          layer.style.display = 'none'
        }

        const layers = document.querySelectorAll('.pdf-pages-container .textLayer')
        let firstNode = null
        let lastNode = null

        for (const layer of layers) {
          const walker = document.createTreeWalker(
            layer,
            NodeFilter.SHOW_TEXT,
            {
              acceptNode(node) {
                return node.nodeValue && node.nodeValue.length > 0
                  ? NodeFilter.FILTER_ACCEPT
                  : NodeFilter.FILTER_REJECT
              }
            }
          )
          let node = walker.nextNode()
          while (node) {
            if (!firstNode) firstNode = node
            lastNode = node
            node = walker.nextNode()
          }
        }

        if (!firstNode || !lastNode) return false

        const range = document.createRange()
        range.setStart(firstNode, 0)
        range.setEnd(lastNode, lastNode.nodeValue.length)
        selection.removeAllRanges()
        selection.addRange(range)
        text = selection.toString()
      } finally {
        annotationLayers.forEach((layer, index) => {
          layer.style.display = previousDisplays[index]
        })
      }

      document.querySelector('.pdf-pages-container')
        ?.classList.add('pdf-select-all-mode')
      pdfSelectAllActive = true
      pdfSelectAllText = text
      return true
    }

    const handlePdfSelectAllCopy = (event) => {
      if (!pdfSelectAllActive || !pdfSelectAllText) return
      if (!event.clipboardData) return
      event.clipboardData.setData('text/plain', pdfSelectAllText)
      event.preventDefault()
    }

    const handlePdfSelectionChange = () => {
      if (!pdfSelectAllActive) return
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        clearPdfSelectAllMode()
      }
    }

    const handleGlobalKeydown = (e) => {
      // Esc leaves full-screen chat (unless a modal is open on top of it)
      if (e.key === 'Escape' && !e.defaultPrevented && store.state.chat.fullscreen && !settingsModalOpen.value) {
        e.preventDefault()
        store.dispatch('chat/setFullscreen', false)
        return
      }

      // Ctrl+F opens Find (also from the chat or a note: it searches the PDF)
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (canSearch()) {
          e.preventDefault()
          // Pressed in the popped-out chat: the PDF is in the main window
          if (e.view && e.view !== window) platform?.send('window:focus')
          openSearch()
        }
        return
      }

      // Ctrl+Shift+H: highlight the selected PDF text (or remove its highlights)
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'h') {
        if (canSearch()) {
          e.preventDefault()
          window.dispatchEvent(new Event('pdf:toggle-highlight'))
        }
        return
      }

      // F3 / Shift+F3: next / previous match
      if (e.key === 'F3' && !e.ctrlKey && !e.altKey) {
        if (canSearch()) {
          e.preventDefault()
          findStep(e.shiftKey ? -1 : 1)
        }
        return
      }

      // Ctrl+A / Cmd+A selects only the rendered PDF text, unless focus is in
      // a native text field where select-all should behave normally.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (!isTextEntryTarget(e.target) && selectAllPdfText()) {
          e.preventDefault()
        }
        return
      }

      // Ctrl+, to open settings
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault()
        openSettings()
      }

      // Ctrl+S to save
      if (e.ctrlKey && e.key === 's') {
        e.preventDefault()
        store.dispatch('savePdfmark', { commit: true })
      }
      
      // Ctrl+Z to undo
      if (e.ctrlKey && e.key === 'z' && !e.shiftKey) {
        // Don't undo if user is typing in an input
        if (isTextEntryTarget(e.target)) return
        
        e.preventDefault()
        store.dispatch('undo')
      }
      
      // Ctrl+Y or Ctrl+Shift+Z to redo
      if ((e.ctrlKey && e.key === 'y') || (e.ctrlKey && e.shiftKey && e.key === 'Z')) {
        // Don't redo if user is typing in an input
        if (isTextEntryTarget(e.target)) return
        
        e.preventDefault()
        store.dispatch('redo')
      }
      
      // Ctrl++ to zoom in (both = and + keys); the chat while it has focus
      if (e.ctrlKey && (e.key === '+' || e.key === '=')) {
        e.preventDefault()
        zoomShortcut('in', e.target)
      }

      // Ctrl+- to zoom out
      if (e.ctrlKey && e.key === '-') {
        e.preventDefault()
        zoomShortcut('out', e.target)
      }

      // Ctrl+0 to reset zoom
      if (e.ctrlKey && e.key === '0') {
        e.preventDefault()
        zoomShortcut('reset', e.target)
      }
    }
    
    // Handle PDF drop for concatenation
    const handleDrop = async (e) => {
      e.preventDefault()
      
      const files = Array.from(e.dataTransfer.files)
      const pdfFile = files.find(f => f.name.toLowerCase().endsWith('.pdf'))
      
      if (!pdfFile) return
      
      // If no PDF is open, just open this one
      if (!pdfDocument.value) {
        if (platform) {
          await platform.invoke('open-pdf-at-path', platform.getPathForFile(pdfFile))
        }
        return
      }
      
      // A PDF is already open - ask about concatenation
      if (platform) await handleConcatenatePdf(platform.getPathForFile(pdfFile))
    }
    
    const handleConcatenatePdf = async (droppedPdfPath) => {
      if (!platform) return

      const currentPdfPath = store.state.pdfPath
      if (!currentPdfPath) return
      
      try {
        // Show dialog asking where to concatenate
        const result = await platform.invoke('show-pdf-concat-dialog', {
          pdfName: basename(droppedPdfPath)
        })
        
        if (result === 'cancel') return
        
        const position = result // 'beginning' or 'end'
        const targetPath = join(dirname(currentPdfPath), basename(droppedPdfPath))
        
        // Copy the dropped PDF to the same folder (with overwrite confirmation)
        const copyResult = await platform.invoke('copy-pdf-file', {
          sourcePath: droppedPdfPath,
          targetPath: targetPath
        })
        
        if (!copyResult.success) {
          console.log('Copy cancelled or failed')
          return
        }
        
        // Load the dropped PDF
        const buffer = await platform.invoke('read-pdf-file', targetPath)
        if (!buffer) {
          console.error('Failed to read dropped PDF:', targetPath)
          return
        }
        const uint8Array = new Uint8Array(buffer)
        const loadingTask = pdfjsLib.getDocument({
          data: uint8Array,
          verbosity: 0,
          stopAtErrors: false,
          isEvalSupported: false,
          useSystemFonts: true
        })
        const droppedPdf = await loadingTask.promise
        
        // Add to store (page count comes from PDF.js, which parses the file
        // properly, including page objects inside compressed object streams)
        store.commit('ADD_CONCATENATED_PDF', {
          position,
          pdfPath: targetPath,
          pageCount: droppedPdf.numPages,
          document: droppedPdf
        })
        
        // Save the updated annotation data
        store.dispatch('savePdfmark', { commit: true })
        
      } catch (err) {
        console.error('Failed to concatenate PDF:', err)
      }
    }
    
    return {
      sandboxDisabled,
      sandboxBannerDismissed,
      chatPopout,
      popoutTitle,
      dockChat,
      onPopoutWindow,
      searchOpen,
      pdfViewer,
      pdfDocument,
      sidebarVisible,
      settingsModalOpen,
      settings,
      customTitleBar,
      toggleSidebar,
      zoomIn,
      zoomOut,
      zoomReset,
      openSettings,
      closeSettings,
      openFile,
      handleDrop,
      chatVisible,
      toggleChat,
      mode,
      chatPath,
      viewerOpen,
      newChat,
      openRecent,
      saveChatAs,
      closeWorkspace
    }
  }
}
</script>

<style scoped>
.chat-workspace {
  flex: 1;
  display: flex;
  min-width: 0;
  height: 100%;
}

.sidebar-expand-btn {
  position: fixed;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  background: var(--sidebar-bg);
  border: 1px solid var(--border-color);
  border-left: none;
  border-radius: 0 4px 4px 0;
  padding: 12px 6px;
  cursor: pointer;
  z-index: 100;
  color: var(--text-muted);
  font-size: 12px;
}

.sidebar-expand-btn:hover {
  background: var(--border-color);
  color: var(--text-color);
}

.sandbox-warning-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 14px;
  font-size: 12px;
  background: rgba(245, 158, 11, 0.14);
  border-bottom: 1px solid var(--warning-color);
  color: var(--text-color);
}

.sandbox-warning-dismiss {
  background: none;
  border: none;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;
}

.sandbox-warning-dismiss:hover {
  color: var(--text-color);
}
</style>
