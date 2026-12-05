<template>
  <aside
    ref="panel"
    class="chat-panel"
    :class="{ fullscreen, resizing, standalone, popout }"
    :style="fullscreen || standalone || popout ? null : { width: `${width}px` }"
    aria-label="Chat"
  >
    <div
      v-if="!fullscreen && !standalone && !popout"
      class="chat-resizer"
      title="Drag to resize"
      @mousedown.prevent="startResize"
      @dblclick="resetWidth"
    />

    <!-- In the popped-out window (no frame) the header is the title bar -->
    <header
      class="chat-header"
      :class="{ 'window-drag': popout && customTitleBar }"
      @dblclick.self="popout && customTitleBar && $emit('window-maximize')"
    >
      <div
        v-if="standalone"
        class="chat-title"
        :title="chatPath"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
        ><path d="M2.5 3.5h11v7H6.5l-3 2.5v-2.5h-1z" /></svg>
        <span class="chat-session-name">{{ chatName }}</span>
      </div>
      <button
        v-else
        class="chat-session-toggle"
        :class="{ open: showSessions }"
        title="Sessions"
        @click="showSessions = !showSessions; showBranches = false"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
        ><path d="M2.5 4h11M2.5 8h11M2.5 12h7" /></svg>
        <span class="chat-session-name">{{ activeSession ? activeSession.title : 'New chat' }}</span>
        <svg
          class="chat-caret"
          viewBox="0 0 16 16"
          aria-hidden="true"
        ><path d="M4.5 6.5L8 10l3.5-3.5" /></svg>
      </button>

      <div class="chat-header-actions">
        <button
          class="chat-icon-btn"
          :class="{ active: showBranches }"
          title="Branches"
          :disabled="messages.length === 0"
          @click="showBranches = !showBranches; showSessions = false"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><circle
            cx="5"
            cy="3.5"
            r="1.5"
          /><circle
            cx="5"
            cy="12.5"
            r="1.5"
          /><circle
            cx="11"
            cy="7"
            r="1.5"
          /><path d="M5 5v6M5 9c0-2 6-1 6-3.5" /></svg>
        </button>
        <button
          v-if="standalone"
          class="chat-icon-btn"
          title="Save chat as… (Ctrl+Shift+S)"
          @click="$emit('save-as')"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M3 2.5h8l2 2v9H3z M5.5 2.5v3h4.5v-3 M5.5 13.5v-4h5v4" /></svg>
        </button>
        <button
          class="chat-icon-btn"
          :title="standalone ? 'New chat (Ctrl+N)' : 'New session'"
          @click="standalone ? $emit('new-chat') : newSession()"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M8 3.5v9M3.5 8h9" /></svg>
        </button>
        <button
          v-if="!standalone && !popout"
          class="chat-icon-btn"
          title="Pop out into its own window"
          aria-label="Pop out"
          @click="popOut"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4" /></svg>
        </button>
        <button
          v-if="popout"
          class="chat-icon-btn"
          title="Back into the main window"
          aria-label="Dock"
          @click="$emit('dock')"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M13.5 2.5L8 8M8 4.5V8h3.5M6.5 2.5h-4v11h11v-4" /></svg>
        </button>
        <button
          v-if="!standalone && !popout"
          class="chat-icon-btn"
          :title="fullscreen ? 'Exit full screen (Esc)' : 'Full screen'"
          @click="toggleFullscreen"
        >
          <svg
            v-if="!fullscreen"
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M3 6.5V3h3.5M13 6.5V3H9.5M3 9.5V13h3.5M13 9.5V13H9.5" /></svg>
          <svg
            v-else
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M6.5 3v3.5H3M9.5 3v3.5H13M6.5 13V9.5H3M9.5 13V9.5H13" /></svg>
        </button>
        <button
          v-if="!popout"
          class="chat-icon-btn"
          :title="standalone ? 'Close chat' : 'Close chat (Ctrl+Shift+L)'"
          @click="$emit('close')"
        >
          <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
          ><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
        <!-- Window buttons of the popped-out chat (Windows/Linux) -->
        <template v-if="popout && customTitleBar">
          <span class="chat-window-sep" />
          <button
            class="chat-icon-btn"
            title="Minimize"
            aria-label="Minimize"
            @click="$emit('window-minimize')"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M3.5 8.5h9" /></svg>
          </button>
          <button
            class="chat-icon-btn"
            title="Maximize"
            aria-label="Maximize"
            @click="$emit('window-maximize')"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><rect
              x="3.5"
              y="3.5"
              width="9"
              height="9"
              rx="1"
            /></svg>
          </button>
          <button
            class="chat-icon-btn chat-window-close"
            title="Close (the chat goes back into the main window)"
            aria-label="Close"
            @click="$emit('window-close')"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </template>
      </div>
    </header>

    <ChatBranchMap
      v-if="showBranches"
      :session="activeSession"
      :locked="isStreaming"
      @navigate="openBranch"
    />

    <ChatSessionList
      v-if="showSessions && !standalone"
      :sessions="sortedSessions"
      :active-id="activeSessionId"
      @select="selectSession"
      @new="newSession"
      @rename="renameSession"
      @delete="deleteSession"
    />

    <div
      ref="scroller"
      class="chat-messages"
      @scroll="onScroll"
    >
      <div
        class="chat-messages-inner"
        :style="zoomStyle"
      >
        <!-- Empty states -->
        <div
          v-if="!hasModel"
          class="chat-empty"
        >
          <p class="chat-empty-title">
            Connect a model to start chatting
          </p>
          <p class="chat-empty-text">
            Use OpenRouter, OpenAI, a local Ollama or LM Studio server, or any OpenAI-compatible API.
          </p>
          <button
            class="btn btn-primary"
            @click="$emit('open-settings')"
          >
            Open AI settings
          </button>
        </div>
        <div
          v-else-if="messages.length === 0"
          class="chat-empty"
        >
          <template v-if="standalone">
            <p class="chat-empty-title">
              What would you like to understand?
            </p>
            <p class="chat-empty-text">
              Ask about any concept. Type <code>/generate</code> later to turn the conversation into a Quarto document, and <code>/open</code> to read it; text you select there can be attached as context.
            </p>
          </template>
          <template v-else>
            <p class="chat-empty-title">
              Ask about {{ documentTitle }}
            </p>
            <p class="chat-empty-text">
              The document's text is included automatically. Select text or click a note to attach it as context.
            </p>
          </template>
          <div class="chat-suggestions">
            <button
              v-for="suggestion in suggestions"
              :key="suggestion"
              class="chat-suggestion"
              @click="send(suggestion)"
            >
              {{ suggestion }}
            </button>
          </div>
        </div>

        <template
          v-for="(message, index) in messages"
          :key="message.id"
        >
          <ChatMessage
            :message="message"
            :is-last="index === messages.length - 1"
            :editing="editingId === message.id"
            :locked="isStreaming"
            :sibling-index="branchInfo(message).index"
            :sibling-count="branchInfo(message).count"
            @retry="retry"
            @regenerate="startEdit(message.parentId)"
            @edit="startEdit(message.id)"
            @submit-edit="submitEdit(message.id, $event)"
            @cancel-edit="cancelEdit"
            @switch-branch="switchBranch(message.id, $event)"
            @delete-branch="deleteBranch(message.id)"
            @open-context="openContext"
            @preview-image="previewImage = $event"
          />
          <ChatDocEvent
            v-for="event in docEventsAfter(message.id)"
            :key="event.id"
            :event="event"
            :is-latest="event.id === latestDocEventId"
            @open="runCommandText('/open')"
          />
        </template>
      </div>
    </div>

    <div
      v-if="notice"
      class="chat-notice"
      :style="zoomStyle"
    >
      <span>{{ notice }}</span>
      <button
        class="chat-notice-close"
        title="Dismiss"
        @click="dismissNotice"
      >
        ×
      </button>
    </div>

    <!-- Zoom level, shown briefly after Ctrl +/-/0, floating above the composer -->
    <div class="chat-zoom-anchor">
      <Transition name="chat-zoom-fade">
        <div
          v-if="zoomIndicator"
          class="chat-zoom-indicator"
          role="status"
        >
          Chat zoom {{ zoomPercent }}%
        </div>
      </Transition>
    </div>

    <footer
      class="chat-composer"
      :style="zoomStyle"
    >
      <!-- Context for the next message: pending selection (dashed) and attached chips -->
      <div
        v-if="pendingContext || attachedContexts.length"
        class="chat-context-tray"
      >
        <div
          v-for="context in attachedContexts"
          :key="context.id"
          class="chat-chip attached"
          :class="contextClass(context)"
          :title="context.text"
        >
          <span class="chat-chip-kind">{{ contextKindLabel(context) }}</span>
          <span class="chat-chip-page">{{ contextLocation(context) }}</span>
          <span class="chat-chip-text">{{ context.text }}</span>
          <button
            class="chat-chip-btn"
            title="Remove"
            @click="removeContext(context.id)"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M5 5l6 6M11 5l-6 6" /></svg>
          </button>
        </div>
        <div
          v-if="pendingContext"
          :key="pendingContext.id"
          class="chat-chip pending"
          :class="contextClass(pendingContext)"
          :title="`Attach to your next message (Ctrl+L):\n${pendingContext.text}`"
          role="button"
          tabindex="0"
          @click="attachContext"
          @keydown.enter.prevent="attachContext"
        >
          <span
            class="chat-chip-add"
            aria-hidden="true"
          >
            <svg viewBox="0 0 16 16"><path d="M8 4v8M4 8h8" /></svg>
          </span>
          <span class="chat-chip-kind">{{ contextKindLabel(pendingContext, { pending: true }) }}</span>
          <span class="chat-chip-page">{{ contextLocation(pendingContext) }}</span>
          <span class="chat-chip-text">{{ pendingContext.text }}</span>
          <button
            class="chat-chip-btn"
            title="Dismiss"
            @click.stop="dismissPending"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M5 5l6 6M11 5l-6 6" /></svg>
          </button>
        </div>
      </div>
      <ul
        v-if="commandSuggestions.length"
        class="chat-commands"
        role="listbox"
        aria-label="Commands"
      >
        <li
          v-for="(command, i) in commandSuggestions"
          :key="command.name"
          role="option"
          :aria-selected="i === commandIndex"
          :class="{ active: i === commandIndex }"
          @mousedown.prevent="applyCommand(command)"
        >
          <code>{{ command.usage }}</code>
          <span>{{ command.description }}</span>
        </li>
      </ul>
      <!-- Images pasted into the message box (Ctrl+V), sent with the message -->
      <div
        v-if="attachedImages.length"
        class="chat-image-tray"
      >
        <span
          v-for="image in attachedImages"
          :key="image.id"
          class="chat-image-thumb"
        >
          <img
            :src="image.dataUrl"
            alt="Pasted image"
            :title="`${image.width} × ${image.height}. Click to enlarge.`"
            @click="previewImage = image"
          >
          <button
            class="chat-image-remove"
            title="Remove image"
            aria-label="Remove image"
            @click="removeImage(image.id)"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M5 5l6 6M11 5l-6 6" /></svg>
          </button>
        </span>
      </div>
      <div
        class="chat-input-wrap"
        :class="{ disabled: !hasModel }"
      >
        <textarea
          ref="input"
          v-model="draft"
          class="chat-input"
          rows="1"
          :placeholder="!hasModel ? 'Choose a model below or in Settings' : standalone ? 'Ask anything…  (/ for commands)' : 'Ask about this document…'"
          :disabled="!hasModel"
          @input="autoGrow"
          @keydown="onComposerKeydown"
          @paste="onComposerPaste"
        />
        <div class="chat-input-actions">
          <button
            v-if="hasModel && modelTools !== false"
            class="chat-vision-toggle chat-web-toggle"
            :class="{ on: webEnabled }"
            :title="webTitle"
            :aria-pressed="webEnabled"
            @click="toggleWeb"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><circle
              cx="8"
              cy="8"
              r="5.5"
            /><path d="M2.5 8h11M8 2.5c-2 2.2-2 8.8 0 11M8 2.5c2 2.2 2 8.8 0 11" /></svg>
          </button>
          <button
            v-if="hasModel && modelVision !== false && !standalone"
            class="chat-vision-toggle"
            :class="{ on: imagesEnabled, unknown: modelVision === null }"
            :title="visionTitle"
            :aria-pressed="imagesEnabled"
            @click="toggleImages"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><rect
              x="2.5"
              y="3.5"
              width="11"
              height="9"
              rx="1"
            /><path d="M2.5 10.5l3-3 3 3 2-2 3 3" /></svg>
          </button>
          <button
            v-if="isStreaming"
            class="chat-send stop"
            title="Stop generating"
            @click="stop"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><rect
              x="4.5"
              y="4.5"
              width="7"
              height="7"
              rx="1"
            /></svg>
          </button>
          <button
            v-else
            class="chat-send"
            title="Send (Enter)"
            :disabled="!canSend"
            @click="send()"
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
            ><path d="M8 13V3.5M3.5 8L8 3.5 12.5 8" /></svg>
          </button>
        </div>
      </div>
      <div class="chat-meta">
        <ChatModelPicker :disabled="isStreaming" />
        <span
          v-if="status"
          class="chat-status"
        >{{ status }}</span>
        <span
          v-else-if="lastRequest"
          class="chat-tokens"
          :class="tokenLevel"
          :title="tokenTitle"
        >
          ~{{ formatTokens(lastRequest.estimatedTokens) }}{{ contextLength ? ` / ${formatTokens(contextLength)}` : '' }} tokens{{ lastRequest.images ? ` + ${lastRequest.images} img` : '' }}{{ lastRequest.truncated ? ' · partial document' : '' }}
        </span>
        <span
          v-if="!status && sessionCost !== null"
          class="chat-cost"
          :title="costTitle"
        >
          {{ lastRequest ? '· ' : '' }}{{ formatCost(sessionCost) }}
        </span>
        <span class="chat-hint">Shift+Enter for a new line</span>
      </div>
    </footer>

    <!-- A pasted image at full size (click or Esc to close) -->
    <div
      v-if="previewImage"
      ref="previewEl"
      class="chat-image-preview"
      role="dialog"
      aria-label="Image"
      tabindex="-1"
      @click="previewImage = null"
      @keydown.esc.stop.prevent="previewImage = null"
    >
      <img
        :src="previewImage.dataUrl"
        alt="Pasted image"
      >
    </div>
  </aside>
</template>

<script>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useStore } from 'vuex'
import ChatMessage from './ChatMessage.vue'
import ChatSessionList from './ChatSessionList.vue'
import ChatModelPicker from './ChatModelPicker.vue'
import ChatBranchMap from './ChatBranchMap.vue'
import ChatDocEvent from './ChatDocEvent.vue'
import { listCommands, parseCommand } from '../../../common/docGen'
import { formatCost } from '../../../common/llm'
import { describePageRanges } from '../../utils/chatPrompt'
import { contextClass, contextKindLabel, contextLocation, rangeToText } from '../../utils/contextChips'
import { applyChatZoomAction, normalizeChatZoom } from '../../utils/chatZoom'
import { imageFilesFrom, prepareImage } from '../../utils/chatImages'
import { usesCustomTitleBar } from '../../../common/menuModel'
import { fitTextarea } from '../../utils/fitTextarea'

const MIN_WIDTH = 300
const DEFAULT_WIDTH = 420

export default {
  name: 'ChatPanel',

  components: { ChatMessage, ChatSessionList, ChatModelPicker, ChatBranchMap, ChatDocEvent },

  props: {
    // Standalone chat (no PDF): fills the window, one session per file
    standalone: { type: Boolean, default: false },
    // Drawn in its own window (ChatPopout.vue)
    popout: { type: Boolean, default: false }
  },

  emits: ['close', 'open-settings', 'new-chat', 'save-as', 'dock', 'window-minimize', 'window-maximize', 'window-close'],

  setup(props) {
    const store = useStore()
    const panel = ref(null)
    const scroller = ref(null)
    const input = ref(null)
    const draft = ref('')
    const showSessions = ref(false)
    const stickToBottom = ref(true)

    const chat = computed(() => store.state.chat)
    const activeSession = computed(() => store.getters['chat/activeSession'])
    const activeSessionId = computed(() => chat.value.activeSessionId)
    const sortedSessions = computed(() => store.getters['chat/sortedSessions'])
    // Visible branch of the session's conversation tree
    const messages = computed(() => store.getters['chat/activeMessages'])
    // Busy while a reply streams or /generate writes the document
    const isStreaming = computed(() => store.getters['chat/isBusy'])
    const fullscreen = computed(() => chat.value.fullscreen)
    const status = computed(() => chat.value.status)
    const notice = computed(() => chat.value.notice)
    const lastRequest = computed(() => chat.value.lastRequest)
    const sessionCost = computed(() => store.getters['chat/sessionCost'])
    const lastReplyCost = computed(() => store.getters['chat/lastReplyCost'])

    // Session's own model if chosen, else the default from Settings
    const modelId = computed(() => store.getters['chat/sessionModel'].model)
    const hasModel = computed(() => Boolean(modelId.value))
    const documentTitle = computed(() => String(store.state.pdfPath || 'this document').split(/[\\/]/).pop())

    // --- Context chips -----------------------------------------------------
    const pendingContext = computed(() => chat.value.pendingContext)
    const attachedContexts = computed(() => chat.value.attachedContexts)
    const MAX_CONTEXT_CHARS = 6000

    const displayPage = (pageId) => store.getters.visiblePages.indexOf(pageId) + 1

    const elementOf = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)

    // Text selected in the PDF's text layer becomes the pending chip. It is
    // only replaced by the next selection, not cleared when the selection
    // collapses (clicking into the chat panel always collapses it).
    const clip = (text) => (text.length > MAX_CONTEXT_CHARS ? `${text.slice(0, MAX_CONTEXT_CHARS)}…` : text)

    // A selection that is already attached must not replace the pending chip
    // (e.g. a PDF selection still active after a note was clicked)
    const isAttached = (candidate) => attachedContexts.value.some(c => c.kind === candidate.kind && c.text === candidate.text &&
      (c.pageId ?? null) === (candidate.pageId ?? null) && (c.messageId ?? null) === (candidate.messageId ?? null))

    // Text selected in the rendered document (DocumentViewer's frame) becomes
    // a "Report" chip; the frame posts it, so it arrives as an event
    const onReportSelection = (event) => {
      const { text: raw, section, sectionId } = event.detail || {}
      const text = clip(String(raw || '').trim())
      if (!text) return
      const pending = pendingContext.value
      if (pending?.kind === 'report' && pending.text === text && pending.sectionId === sectionId) return
      if (isAttached({ kind: 'report', text })) return
      store.dispatch('chat/setPendingContext', { kind: 'report', section, sectionId, text })
    }
    window.addEventListener('chat:report-selection', onReportSelection)

    // Text selected in an assistant reply becomes a "Reply" chip
    const captureReplySelection = (selection, answer) => {
      const messageId = answer.closest('[data-message-id]')?.dataset.messageId
      const message = messages.value.find(m => m.id === messageId)
      if (!message) return
      const text = clip(rangeToText(selection.getRangeAt(0)))
      if (!text) return
      const pending = pendingContext.value
      if (pending?.kind === 'reply' && pending.text === text && pending.messageId === messageId) return
      if (isAttached({ kind: 'reply', text, messageId })) return
      // Turn number = how many user messages lead up to this reply
      const index = messages.value.indexOf(message)
      const turn = messages.value.slice(0, index).filter(m => m.role === 'user').length
      store.dispatch('chat/setPendingContext', { kind: 'reply', messageId, turn, text })
    }

    // doc: where the selection is (the popped-out chat has its own document;
    // PDF text is always in the main one)
    const captureSelection = (doc = document) => {
      const selection = doc.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
      const start = elementOf(selection.getRangeAt(0).startContainer)
      const answer = start?.closest('.chat-message-assistant .chat-answer')
      if (answer) return captureReplySelection(selection, answer)

      const container = document.querySelector('.pdf-pages-container')
      // Ctrl+A selects the whole document, which is already in the prompt
      if (!container || container.classList.contains('pdf-select-all-mode')) return
      if (!start?.closest('.textLayer')) return
      const pageId = Number(start.closest('.pdf-page-wrapper')?.dataset.page)
      if (!pageId) return

      const text = clip(selection.toString().replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim())
      if (!text) return
      const pending = pendingContext.value
      if (pending?.kind === 'text' && pending.text === text && pending.pageId === pageId) return
      if (isAttached({ kind: 'text', text, pageId })) return
      store.dispatch('chat/setPendingContext', { kind: 'text', page: displayPage(pageId), pageId, text })
    }

    let selectionTimer = null
    const onSelectionChange = (event) => {
      const doc = event?.target?.nodeType === Node.DOCUMENT_NODE ? event.target : document
      clearTimeout(selectionTimer)
      selectionTimer = setTimeout(() => captureSelection(doc), 250)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    // The popped-out chat's document, for selections in replies there
    let ownDocument = null
    onMounted(() => {
      autoGrow()
      const doc = panel.value?.ownerDocument
      if (doc && doc !== document) {
        ownDocument = doc
        doc.addEventListener('selectionchange', onSelectionChange)
      }
    })

    // Selecting a note (with content) offers it as context too
    const findNotePage = (id) => {
      for (const [pageId, notes] of Object.entries(store.state.annotations)) {
        if (notes.some(n => n.id === id)) return Number(pageId)
      }
      return null
    }

    watch(
      () => {
        const id = store.state.selectedAnnotation
        const note = id ? store.getters.annotationById(id) : null
        return note ? `${id}\u0000${note.content}` : null
      },
      (key) => {
        if (!key) return
        const [noteId, content] = key.split('\u0000')
        const text = content.trim()
        if (!text || attachedContexts.value.some(c => c.noteId === noteId)) return
        const pageId = findNotePage(noteId)
        store.dispatch('chat/setPendingContext', { kind: 'note', noteId, page: displayPage(pageId), pageId, text })
      },
      // Also when the panel opens with a note already selected (Ctrl+L)
      { immediate: true }
    )

    const attachContext = () => {
      store.dispatch('chat/attachPendingContext')
      input.value?.focus()
    }

    // Ctrl+L (View > Add Selection to Chat): capture the selection now,
    // without waiting for the selection delay, and attach it
    const attachSelectionNow = () => {
      clearTimeout(selectionTimer)
      // A reply selected in the popped-out window wins over the PDF selection
      const ownSelection = ownDocument?.getSelection()
      captureSelection(ownSelection && !ownSelection.isCollapsed ? ownDocument : document)
      if (pendingContext.value) attachContext()
    }
    window.addEventListener('chat:attach-selection', attachSelectionNow)
    const dismissPending = () => store.dispatch('chat/setPendingContext', null)
    const removeContext = (id) => store.dispatch('chat/removeAttachedContext', id)

    // --- Page images (vision) -----------------------------------------------
    const modelVision = computed(() => store.getters['chat/modelVision'])
    const imagesEnabled = computed(() => store.getters['chat/imagesEnabled'])
    const visionTitle = computed(() => {
      const chatSettings = store.state.settings.chat
      const which = chatSettings.visionPages === 'all'
        ? `all pages (up to ${chatSettings.maxVisionPages})`
        : `pages of attached context, or the page in view (up to ${chatSettings.maxVisionPages})`
      const state = imagesEnabled.value ? `On: sends ${which} as images.` : 'Off: text only.'
      const unknown = modelVision.value === null ? ' This model does not report image support.' : ''
      return `Page images for this session. ${state}${unknown} Click to turn ${imagesEnabled.value ? 'off' : 'on'}.`
    })
    const toggleImages = () => store.dispatch('chat/setSessionVision', !imagesEnabled.value)

    // Web tools (Tavily) for this session
    const webEnabled = computed(() => store.getters['chat/webEnabled'])
    const modelTools = computed(() => store.getters['chat/sessionModelInfo']?.tools ?? null)
    const webTitle = computed(() => `Web search for this session: ${webEnabled.value ? 'on' : 'off'}. ` +
      `${modelTools.value === null ? 'This model does not report tool support. ' : ''}Click to turn ${webEnabled.value ? 'off' : 'on'}.`)
    const toggleWeb = () => store.dispatch('chat/setSessionWeb', !webEnabled.value)

    const canSend = computed(() => hasModel.value && !isStreaming.value &&
      (draft.value.trim().length > 0 || chat.value.attachedContexts.length > 0 || chat.value.attachedImages.length > 0))

    // --- Pasted images -------------------------------------------------------
    const attachedImages = computed(() => chat.value.attachedImages)
    const previewImage = ref(null)
    const previewEl = ref(null)

    // Ctrl+V of a screenshot or copied picture attaches it to the next
    // message; text pastes as usual
    const onComposerPaste = async (event) => {
      const files = imageFilesFrom(event.clipboardData)
      if (!files.length) return
      // Copied web content can carry text along with the picture: keep both
      if (!event.clipboardData.getData('text/plain')) event.preventDefault()
      for (const file of files) {
        try {
          if (!await store.dispatch('chat/attachImage', await prepareImage(file))) break
        } catch (err) {
          store.commit('chat/SET_NOTICE', `Could not read the pasted image: ${err.message}`)
        }
      }
    }

    const removeImage = (id) => {
      store.dispatch('chat/removeAttachedImage', id)
      input.value?.focus()
    }

    // Esc closes the image preview
    watch(previewImage, async (image) => {
      if (!image) return
      await nextTick()
      previewEl.value?.focus()
    })

    const suggestions = props.standalone
      ? [
          'Explain a concept step by step',
          'Quiz me on what we covered',
          'What are common misconceptions about this?'
        ]
      : [
          'Summarize this document',
          'Explain the key ideas on the current page',
          'What are the main conclusions?'
        ]
    const chatName = computed(() => store.getters['chat/chatName'])
    const chatPath = computed(() => store.state.chatPath)

    // --- Sending -----------------------------------------------------------
    // Up to the CSS max-height (see fitTextarea: zoom-safe, no stray scrollbar)
    const autoGrow = () => fitTextarea(input.value)

    // --- Slash commands (standalone chats) ----------------------------------
    const commandIndex = ref(0)
    const commandsDismissed = ref(false)
    watch(draft, () => {
      commandIndex.value = 0
      commandsDismissed.value = false
    })
    const commandSuggestions = computed(() => {
      if (!props.standalone || commandsDismissed.value) return []
      const value = draft.value
      if (!value.startsWith('/') || value.includes('\n')) return []
      const typed = value.slice(1)
      // Hide once the user is typing the /generate instructions
      if (/^generate\s+\S/i.test(typed)) return []
      return listCommands(value)
    })
    const applyCommand = (command) => {
      draft.value = command.name === 'generate' ? '/generate ' : `/${command.name}`
      nextTick(() => input.value?.focus())
    }
    const docEvents = computed(() => activeSession.value?.docEvents || [])
    const docEventsAfter = (messageId) => docEvents.value.filter(e => e.afterMessageId === messageId)
    const latestDocEventId = computed(() => [...docEvents.value].reverse().find(e => e.status === 'done')?.id || null)
    const runCommandText = async (text) => {
      stickToBottom.value = true
      return store.dispatch('chat/runCommand', text)
    }

    const send = async (text) => {
      const content = text ?? draft.value
      // Commands are handled by the app, never sent to the model
      if (parseCommand(content)) {
        if (isStreaming.value) return
        if (text === undefined) {
          draft.value = ''
          await nextTick()
          autoGrow()
        }
        await runCommandText(content)
        return
      }
      if (!hasModel.value || isStreaming.value) return
      if (!content.trim() && chat.value.attachedContexts.length === 0 && chat.value.attachedImages.length === 0) return
      // Checked before the draft is cleared, so the text is kept
      if (!await store.dispatch('chat/canSendImages')) return
      if (text === undefined) {
        draft.value = ''
        await nextTick()
        autoGrow()
      }
      stickToBottom.value = true
      await store.dispatch('chat/sendMessage', { text: content })
    }

    const stop = () => store.dispatch('chat/stop')
    const retry = (options) => {
      stickToBottom.value = true
      store.dispatch('chat/retry', options)
    }

    // Enter sends, Shift+Enter is a newline; ignore Enter while an IME
    // (Chinese/Japanese/Korean input) is still composing
    const onComposerKeydown = (event) => {
      const suggestions = commandSuggestions.value
      if (suggestions.length && !event.isComposing) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          commandIndex.value = (commandIndex.value + step + suggestions.length) % suggestions.length
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          applyCommand(suggestions[commandIndex.value])
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          commandsDismissed.value = true
          return
        }
      }
      if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      // "/gen" + Enter completes the highlighted command first
      if (suggestions.length && !parseCommand(draft.value)) {
        applyCommand(suggestions[commandIndex.value])
        return
      }
      send()
    }

    // --- Edit & regenerate, branches ---------------------------------------
    // Only one message is edited at a time; the edit box cancels itself on
    // Esc, on clicks outside it and when focus moves to another text field.
    const editingId = ref(null)

    const startEdit = (messageId) => {
      if (isStreaming.value || !messageId) return
      editingId.value = messageId
    }
    const cancelEdit = () => { editingId.value = null }
    const submitEdit = async (messageId, { text, contexts, attachments }) => {
      editingId.value = null
      stickToBottom.value = true
      await store.dispatch('chat/editAndRegenerate', { messageId, text, contexts, attachments })
    }

    // Alternatives at each message's fork: { index (1-based), count }
    const branchInfo = (message) => {
      const session = activeSession.value
      if (!session || message.role !== 'user') return { index: 1, count: 1 }
      const siblings = session.messages.filter(m => m.role === 'user' && (m.parentId ?? null) === (message.parentId ?? null))
      return { index: siblings.findIndex(m => m.id === message.id) + 1, count: siblings.length }
    }
    const switchBranch = (messageId, offset) => {
      cancelEdit()
      store.dispatch('chat/switchSibling', { messageId, offset })
    }
    const deleteBranch = (messageId) => {
      cancelEdit()
      store.dispatch('chat/deleteBranch', messageId)
    }

    // Branch map: open a branch and scroll to the chosen message
    const showBranches = ref(false)
    const openBranch = async (messageId) => {
      cancelEdit()
      const switched = await store.dispatch('chat/switchBranch', messageId)
      if (!switched) return
      showBranches.value = false
      stickToBottom.value = false
      await nextTick()
      scroller.value?.querySelector(`[data-message-id="${messageId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }

    // An edit never survives a session switch or its message leaving the view
    watch(activeSessionId, () => {
      cancelEdit()
      showBranches.value = false
    })
    watch(messages, (list) => {
      if (editingId.value && !list.some(m => m.id === editingId.value)) cancelEdit()
    })
    const dismissNotice = () => store.commit('chat/SET_NOTICE', '')

    // --- Sessions ----------------------------------------------------------
    const newSession = async () => {
      if (isStreaming.value) await stop()
      await store.dispatch('chat/newSession')
      showSessions.value = false
      input.value?.focus()
    }
    const selectSession = (id) => {
      store.dispatch('chat/selectSession', id)
      showSessions.value = false
      stickToBottom.value = true
      const costTitle = computed(() => {
      if (sessionCost.value === null) return ''
      const total = formatCost(sessionCost.value)
      if (lastReplyCost.value !== null && lastReplyCost.value !== sessionCost.value) {
        return `Session cost: ${total} (last reply: ${formatCost(lastReplyCost.value)})`
      }
      return `Session cost: ${total}`
    })

    scrollToBottom()
    }
    const renameSession = (payload) => store.dispatch('chat/renameSession', payload)
    const deleteSession = (id) => store.dispatch('chat/deleteSession', id)

    // Jump back to where an attached context came from
    const openContext = (context) => {
      if (context.kind === 'reply') {
        // Scroll to the quoted reply if it is on the visible branch
        scroller.value?.querySelector(`[data-message-id="${context.messageId}"]`)
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        return
      }
      if (context.kind === 'report') {
        // Show the rendered document (opening it if needed) at the section
        if (!chat.value.viewer.open) store.commit('chat/SET_VIEWER', { open: true })
        nextTick(() => window.dispatchEvent(new CustomEvent('chat:report-reveal', { detail: { sectionId: context.sectionId } })))
        return
      }
      if (context.pageId) store.commit('REQUEST_PAGE_SCROLL', context.pageId)
      if (context.kind === 'note' && context.noteId) store.dispatch('selectAnnotation', context.noteId)
      if (fullscreen.value) store.dispatch('chat/setFullscreen', false)
    }

    // --- Scrolling ---------------------------------------------------------
    const scrollToBottom = async () => {
      await nextTick()
      const el = scroller.value
      if (el) el.scrollTop = el.scrollHeight
    }

    const onScroll = () => {
      const el = scroller.value
      if (!el) return
      stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    }

    // Follow streaming output unless the user scrolled up to read
    watch(
      () => {
        const last = messages.value[messages.value.length - 1]
        return [messages.value.length, last?.content.length, last?.reasoning?.length, last?.error]
      },
      () => { if (stickToBottom.value) scrollToBottom() }
    )
    watch(activeSessionId, scrollToBottom)

    // --- Zoom --------------------------------------------------------------
    // Ctrl +/-/0 while the chat has focus (App.vue sends 'chat:zoom') scales
    // the messages and the composer; the header keeps its size.
    const zoom = computed(() => normalizeChatZoom(store.state.settings.chat.zoom))
    const zoomPercent = computed(() => Math.round(zoom.value * 100))
    const zoomStyle = computed(() => (zoom.value === 1 ? null : { zoom: zoom.value }))
    const zoomIndicator = ref(false)
    let zoomIndicatorTimer = null

    const onZoom = (event) => {
      const next = applyChatZoomAction(zoom.value, event.detail)
      if (next !== store.state.settings.chat.zoom) {
        store.commit('SET_SETTING', { path: 'chat.zoom', value: next })
        store.dispatch('saveSettings')
      }
      // Shown even at the limit, so the key press gets feedback
      zoomIndicator.value = true
      clearTimeout(zoomIndicatorTimer)
      zoomIndicatorTimer = setTimeout(() => { zoomIndicator.value = false }, 1200)
    }
    window.addEventListener('chat:zoom', onZoom)

    // Keep the newest message in view as the text grows or shrinks
    watch(zoom, () => { if (stickToBottom.value) scrollToBottom() })
    // The message box is sized while typing; size it again when its width
    // changes (zoom, full screen)
    watch([zoom, fullscreen], async () => {
      await nextTick()
      autoGrow()
    })

    // --- Full screen / own window --------------------------------------------
    const toggleFullscreen = () => store.dispatch('chat/setFullscreen', !fullscreen.value)
    const popOut = () => store.dispatch('chat/setPopout', true)
    const customTitleBar = typeof process !== 'undefined' && usesCustomTitleBar(process.platform)

    // --- Resizing ----------------------------------------------------------
    const width = ref(store.state.settings.chat.panelWidth || DEFAULT_WIDTH)
    const resizing = ref(false)
    watch(() => store.state.settings.chat.panelWidth, (value) => {
      if (!resizing.value && value) width.value = value
    })

    const maxWidth = () => Math.max(MIN_WIDTH, Math.min(window.innerWidth * 0.7, window.innerWidth - 360))
    const clampWidth = (value) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, value)))

    const saveWidth = () => {
      store.commit('SET_SETTING', { path: 'chat.panelWidth', value: width.value })
      store.dispatch('saveSettings')
    }

    const onResizeMove = (event) => {
      width.value = clampWidth(window.innerWidth - event.clientX)
    }

    const stopResize = () => {
      resizing.value = false
      document.body.classList.remove('chat-resizing')
      window.removeEventListener('mousemove', onResizeMove)
      window.removeEventListener('mouseup', stopResize)
      saveWidth()
    }

    const startResize = () => {
      resizing.value = true
      document.body.classList.add('chat-resizing')
      window.addEventListener('mousemove', onResizeMove)
      window.addEventListener('mouseup', stopResize)
    }

    const resetWidth = () => {
      width.value = clampWidth(DEFAULT_WIDTH)
      saveWidth()
    }

    // Keep the panel inside the window when the window shrinks
    const onWindowResize = () => { width.value = clampWidth(width.value) }
    window.addEventListener('resize', onWindowResize)

    onUnmounted(() => {
      document.removeEventListener('selectionchange', onSelectionChange)
      ownDocument?.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('chat:attach-selection', attachSelectionNow)
      window.removeEventListener('chat:report-selection', onReportSelection)
      window.removeEventListener('chat:zoom', onZoom)
      clearTimeout(zoomIndicatorTimer)
      clearTimeout(selectionTimer)
      window.removeEventListener('resize', onWindowResize)
      if (resizing.value) stopResize()
    })

    // --- Formatting --------------------------------------------------------
    const formatTokens = (n) => {
      if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
      if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
      return `${n}`
    }
    // Context window of the selected model, when the provider reports it
    const contextLength = computed(() => store.getters['chat/sessionModelInfo']?.contextLength || null)
    const tokenLevel = computed(() => {
      if (!lastRequest.value || !contextLength.value) return ''
      const ratio = lastRequest.value.estimatedTokens / contextLength.value
      return ratio > 1 ? 'over' : ratio > 0.8 ? 'near' : ''
    })
    const tokenTitle = computed(() => {
      const info = lastRequest.value
      if (!info) return ''
      if (props.standalone) return 'Estimated text size of the last request.'
      const pages = info.truncated
        ? `Pages ${describePageRanges(info.includedPages)} of ${info.totalPages} were included (document text budget reached).`
        : `All ${info.totalPages} pages were included.`
      const limit = tokenLevel.value === 'over'
        ? ' This is more than the model\'s context window: lower the document text budget in Settings or start a new session.'
        : tokenLevel.value === 'near' ? ' This is close to the model\'s context window.' : ''
      return `Estimated text size of the last request (images not counted). ${pages}${limit}`
    })

    const costTitle = computed(() => {
      if (sessionCost.value === null) return ''
      const total = formatCost(sessionCost.value)
      if (lastReplyCost.value !== null && lastReplyCost.value !== sessionCost.value) {
        return `Session cost: ${total} (last reply: ${formatCost(lastReplyCost.value)})`
      }
      return `Session cost: ${total}`
    })

    scrollToBottom()

    return {
      panel,
      popOut,
      customTitleBar,
      attachedImages,
      previewImage,
      previewEl,
      onComposerPaste,
      removeImage,
      zoomStyle,
      zoomPercent,
      zoomIndicator,
      chatName,
      chatPath,
      commandSuggestions,
      commandIndex,
      applyCommand,
      docEventsAfter,
      latestDocEventId,
      runCommandText,
      webEnabled,
      modelTools,
      webTitle,
      toggleWeb,
      contextClass,
      contextKindLabel,
      contextLocation,
      showBranches,
      openBranch,
      onComposerKeydown,
      editingId,
      startEdit,
      cancelEdit,
      submitEdit,
      branchInfo,
      switchBranch,
      deleteBranch,
      modelVision,
      imagesEnabled,
      visionTitle,
      toggleImages,
      pendingContext,
      attachedContexts,
      attachContext,
      dismissPending,
      removeContext,
      scroller,
      input,
      draft,
      showSessions,
      activeSession,
      activeSessionId,
      sortedSessions,
      messages,
      isStreaming,
      fullscreen,
      status,
      notice,
      lastRequest,
      modelId,
      hasModel,
      documentTitle,
      canSend,
      suggestions,
      width,
      resizing,
      autoGrow,
      send,
      stop,
      retry,
      dismissNotice,
      newSession,
      selectSession,
      renameSession,
      deleteSession,
      openContext,
      onScroll,
      toggleFullscreen,
      startResize,
      resetWidth,
      formatTokens,
      formatCost,
      sessionCost,
      costTitle,
      tokenTitle,
      tokenLevel,
      contextLength
    }
  }
}
</script>

<style scoped>
.chat-panel {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  min-width: 300px;
  height: 100%;
  background: var(--bg-color);
  border-left: 1px solid var(--border-color);
}

.chat-panel.fullscreen {
  position: fixed;
  /* Below the in-app title bar */
  inset: var(--titlebar-height) 0 0 0;
  z-index: 500;
  width: auto;
  /* Size from the insets; height: 100% would push the bottom past the window */
  height: auto;
  border-left: none;
}

.chat-panel.standalone,
.chat-panel.popout {
  flex: 1;
  width: auto;
  min-width: 320px;
  border-left: none;
}

/* The popped-out chat's header doubles as its title bar */
.chat-header.window-drag {
  -webkit-app-region: drag;
}

.chat-header.window-drag button,
.chat-header.window-drag :deep(button) {
  -webkit-app-region: no-drag;
}

.chat-window-sep {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--border-color);
}

.chat-window-close:hover {
  background: #e81123;
  color: #fff;
}

.chat-commands {
  list-style: none;
  margin: 0 0 6px;
  padding: 4px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--annotation-bg);
  box-shadow: var(--shadow-md);
  font-size: 12px;
}

.chat-commands li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
  color: var(--text-muted);
}

.chat-commands li.active,
.chat-commands li:hover {
  background: var(--sidebar-bg);
  color: var(--text-color);
}

.chat-commands code {
  flex: none;
  min-width: 170px;
  font-family: 'Consolas', monospace;
  color: var(--primary-color);
}

.chat-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
}

.chat-title svg {
  flex: none;
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linejoin: round;
}

.chat-panel.fullscreen .chat-messages-inner,
.chat-panel.fullscreen .chat-composer > *,
.chat-panel.standalone .chat-messages-inner,
.chat-panel.standalone .chat-composer > *,
.chat-panel.popout .chat-messages-inner,
.chat-panel.popout .chat-composer > * {
  width: 100%;
  max-width: 820px;
  margin-left: auto;
  margin-right: auto;
}

.chat-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  width: 6px;
  cursor: col-resize;
  z-index: 30;
}

.chat-resizer:hover,
.chat-panel.resizing .chat-resizer {
  background: var(--primary-color);
  opacity: 0.4;
}

/* Header */
.chat-header {
  flex: none;
  height: 48px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px 0 10px;
  background: var(--sidebar-bg);
  border-bottom: 1px solid var(--border-color);
}

.chat-session-toggle {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-color);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.chat-session-toggle:hover,
.chat-session-toggle.open {
  border-color: var(--border-color);
  background: var(--annotation-bg);
}

.chat-session-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-header-actions {
  display: flex;
  gap: 2px;
}

.chat-icon-btn {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
}

.chat-icon-btn.active {
  background: var(--selection-color);
  color: var(--primary-color);
}

.chat-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.chat-icon-btn:hover:not(:disabled) {
  background: var(--border-color);
  color: var(--text-color);
}

.chat-panel svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.chat-caret {
  width: 12px !important;
  height: 12px !important;
  color: var(--text-muted);
}

/* Messages */
.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 16px 14px;
}

.chat-messages-inner {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Zero-height row above the composer: the zoom indicator floats over the
   last messages without moving them */
.chat-zoom-anchor {
  position: relative;
  flex: none;
  height: 0;
  /* Above the messages, below the composer's menus */
  z-index: 4;
  pointer-events: none;
}

.chat-zoom-indicator {
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 10px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--annotation-bg);
  box-shadow: var(--shadow-md);
  color: var(--text-color);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.chat-zoom-fade-leave-active {
  transition: opacity 0.25s ease;
}

.chat-zoom-fade-leave-to {
  opacity: 0;
}

.chat-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 12vh;
  padding: 0 12px;
  text-align: center;
}

.chat-empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-color);
  overflow-wrap: anywhere;
}

.chat-empty-text {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}

.chat-suggestions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 320px;
}

.chat-suggestion {
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--annotation-bg);
  color: var(--text-color);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.chat-suggestion:hover {
  border-color: var(--primary-color);
}

.chat-notice {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 12px 8px;
  padding: 8px 10px;
  border: 1px solid var(--warning-color);
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.08);
  color: var(--text-color);
  font-size: 12px;
}

.chat-notice span {
  flex: 1;
}

.chat-notice-close {
  background: none;
  border: none;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

/* Context chips */
.chat-context-tray {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 6px;
  max-height: 140px;
  overflow-y: auto;
}

.chat-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 4px 3px 8px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-color);
  animation: chat-chip-in 0.16s ease-out;
}

.chat-chip.attached {
  border: 1px solid var(--border-color);
  border-left: 3px solid var(--ctx, var(--primary-color));
  background: var(--annotation-bg);
  box-shadow: var(--shadow-sm);
}

.chat-chip.pending {
  border: 1px dashed var(--ctx, var(--text-muted));
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding-left: 4px;
}

.chat-chip.pending:hover,
.chat-chip.pending:focus-visible {
  border-style: solid;
  color: var(--text-color);
  outline: none;
}

.chat-chip-add {
  flex: none;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  background: var(--ctx, var(--primary-color));
  color: #fff;
}

.chat-chip-add svg {
  width: 12px !important;
  height: 12px !important;
  stroke-width: 2 !important;
}

.chat-chip-kind {
  flex: none;
  font-weight: 600;
  font-size: 11px;
}

.chat-chip .chat-chip-kind {
  color: var(--ctx, var(--primary-color));
}

.chat-chip-page {
  flex: none;
  font-size: 11px;
  color: var(--text-muted);
}

.chat-chip-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-chip-btn {
  flex: none;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
}

.chat-chip-btn:hover {
  background: var(--border-color);
  color: var(--text-color);
}

.chat-chip-btn svg {
  width: 12px !important;
  height: 12px !important;
}

@keyframes chat-chip-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

/* Composer */
.chat-composer {
  /* Container for the narrow-composer rules below; it also makes the
     composer a stacking context, so it sits above the messages */
  container-type: inline-size;
  position: relative;
  z-index: 5;
  flex: none;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border-color);
  background: var(--bg-color);
}

.chat-image-tray {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.chat-image-thumb {
  position: relative;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: hidden;
  background: var(--sidebar-bg);
}

.chat-image-thumb img {
  display: block;
  height: 56px;
  max-width: 120px;
  object-fit: cover;
  cursor: zoom-in;
}

.chat-image-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  display: flex;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(15, 23, 42, 0.7);
  color: #fff;
  cursor: pointer;
}

.chat-image-remove svg {
  width: 12px;
  height: 12px;
  margin: auto;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
}

/* Covers the chat panel (not zoomed with the chat text) */
.chat-image-preview {
  position: absolute;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.85);
  cursor: zoom-out;
  outline: none;
}

.chat-image-preview img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 4px;
  box-shadow: var(--shadow-lg);
}

.chat-input-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 8px 6px 10px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--annotation-bg);
}

.chat-input-wrap:focus-within {
  border-color: var(--primary-color);
}

.chat-input-wrap.disabled {
  opacity: 0.6;
}

.chat-input {
  width: 100%;
  min-width: 0;
  min-height: 24px;
  max-height: 200px;
  padding: 2px 0;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--text-color);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
}

.chat-input-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* One line, cut with an ellipsis, so a narrow composer shows no scrollbar */
.chat-input::placeholder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-vision-toggle {
  flex: none;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
}

.chat-vision-toggle svg,
.chat-send svg {
  width: 14px;
  height: 14px;
}

.chat-vision-toggle:hover {
  background: var(--sidebar-bg);
}

.chat-vision-toggle.on {
  color: var(--primary-color);
  border-color: var(--primary-color);
  background: var(--selection-color);
}

.chat-vision-toggle.on.unknown {
  color: var(--warning-color);
  border-color: var(--warning-color);
  background: rgba(245, 158, 11, 0.1);
}

.chat-send {
  flex: none;
  margin-left: auto;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: var(--primary-color);
  color: #fff;
  cursor: pointer;
}

.chat-send:disabled {
  background: var(--border-color);
  color: var(--text-muted);
  cursor: default;
}

.chat-send.stop {
  background: var(--text-color);
  color: var(--bg-color);
}

.chat-send.stop svg {
  fill: currentColor;
  stroke: none;
}

.chat-meta {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.chat-model,
.chat-status,
.chat-tokens {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.chat-status {
  color: var(--primary-color);
}

.chat-tokens.near {
  color: var(--warning-color);
}

.chat-tokens.over {
  color: var(--danger-color);
  font-weight: 600;
}

.chat-cost {
  flex: none;
  font-variant-numeric: tabular-nums;
}

.chat-hint {
  margin-left: auto;
}

/* Narrow (or zoomed-in) composer: drop the hint so the model and the token
   count keep their room */
@container (max-width: 360px) {
  .chat-hint {
    display: none;
  }
}
</style>

<style>
/* While dragging the resizer, keep the col-resize cursor everywhere and stop
   text selection in the PDF */
body.chat-resizing,
body.chat-resizing * {
  cursor: col-resize !important;
  user-select: none !important;
}
</style>
