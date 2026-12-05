<template>
  <div
    ref="host"
    class="chat-latex-host"
  >
    <Transition name="latex-popup-fade">
      <div
        v-if="popup.visible"
        ref="popupEl"
        class="chat-latex-popup"
        :class="{ 'is-error': popup.isError, 'is-display': popup.displayMode }"
        :style="popupStyle"
        role="status"
        aria-live="polite"
        @mousedown.prevent
      >
        <span
          v-if="popup.isEmpty"
          class="chat-latex-popup-empty"
        >LaTeX</span>
        <span
          v-else-if="popup.isError"
          class="chat-latex-popup-error"
          :title="popup.errorMessage"
        >&lt;error&gt;</span>
        <div
          v-else
          class="chat-latex-popup-render"
          v-html="popup.html"
        />
      </div>
    </Transition>

    <div
      ref="editor"
      class="chat-input"
      :class="{ 'is-empty': !modelValue, disabled }"
      :contenteditable="disabled ? 'false' : 'true'"
      role="textbox"
      aria-multiline="true"
      :aria-disabled="disabled ? 'true' : undefined"
      :data-placeholder="placeholder"
      spellcheck="true"
      @input="onInput"
      @keydown="onKeydown"
      @paste="onPaste"
      @mousedown="onMouseDown"
      @scroll="positionPopup"
      @focus="onFocus"
      @blur="onBlur"
      @compositionstart="composing = true"
      @compositionend="onCompositionEnd"
    />
  </div>
</template>

<script>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useStore } from 'vuex'
import {
  applyBackspaceKey,
  applyDollarKey,
  applyEnterKey,
  findActiveMathSegment,
  parseLatexSegments
} from '../../utils/latexInput'
import { renderMathStrict } from '../../utils/markdown'

export default {
  name: 'ChatLatexInput',

  props: {
    modelValue: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    disabled: { type: Boolean, default: false }
  },

  emits: ['update:modelValue', 'keydown', 'paste'],

  setup(props, { emit, expose }) {
    const store = useStore()
    const host = ref(null)
    const editor = ref(null)
    const popupEl = ref(null)
    const composing = ref(false)
    const isFocused = ref(false)

    const latexMacros = computed(() => store.getters.latexMacros)

    const popup = reactive({
      visible: false,
      isEmpty: false,
      isError: false,
      displayMode: false,
      html: '',
      errorMessage: '',
      left: 0,
      bottom: 0
    })

    const popupStyle = computed(() => ({
      left: `${popup.left}px`,
      bottom: `${popup.bottom}px`
    }))

    let lastEmitted = props.modelValue
    let lastStructureKey = ''
    let previousMathStates = new Map()
    let listenDoc = null

    const getDoc = () => editor.value?.ownerDocument || document

    /**
     * Read the canonical plain-text value and selection offsets from the
     * contenteditable DOM.
     */
    const readState = () => {
      const root = editor.value
      if (!root) return { text: '', selStart: 0, selEnd: 0, hasSelection: false }
      // Chromium leaves a lone placeholder <br> when the last character is deleted
      if (root.childNodes.length === 1 && root.firstChild.nodeType === Node.ELEMENT_NODE && root.firstChild.tagName === 'BR') {
        return { text: '', selStart: 0, selEnd: 0, hasSelection: isFocused.value }
      }
      const sel = getDoc().getSelection()
      const range = sel && sel.rangeCount > 0 && root.contains(sel.anchorNode) ? sel.getRangeAt(0) : null

      let text = ''
      let selStart = null
      let selEnd = null

      const markPoint = (container, index) => {
        if (!range) return
        if (range.startContainer === container && range.startOffset === index) selStart = text.length
        if (range.endContainer === container && range.endOffset === index) selEnd = text.length
      }

      const walk = (parent) => {
        const children = parent.childNodes
        for (let i = 0; i < children.length; i++) {
          markPoint(parent, i)
          const node = children[i]
          if (node.nodeType === Node.TEXT_NODE) {
            const val = node.nodeValue || ''
            if (range) {
              if (range.startContainer === node) selStart = text.length + range.startOffset
              if (range.endContainer === node) selEnd = text.length + range.endOffset
            }
            text += val
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.dataset.sentinel !== undefined) continue
            if (node.dataset.raw !== undefined) {
              text += node.dataset.raw
              continue
            }
            if (node.tagName === 'BR') {
              text += '\n'
              continue
            }
            const isBlock = node.tagName === 'DIV' || node.tagName === 'P'
            if (isBlock && text.length > 0 && !text.endsWith('\n')) {
              text += '\n'
            }
            walk(node)
          }
        }
        markPoint(parent, children.length)
      }

      walk(root)
      text = text.replace(/\r\n?/g, '\n')
      const hasSelection = selStart !== null && selEnd !== null
      return {
        text,
        selStart: selStart ?? text.length,
        selEnd: selEnd ?? text.length,
        hasSelection
      }
    }

    /**
     * Resolve a character offset in the canonical string back to a DOM point.
     */
    const resolveDomPoint = (targetOffset) => {
      const root = editor.value
      if (!root) return null
      let running = 0

      const walk = (parent) => {
        const children = parent.childNodes
        for (let i = 0; i < children.length; i++) {
          const node = children[i]
          if (node.nodeType === Node.TEXT_NODE) {
            const len = (node.nodeValue || '').length
            if (targetOffset <= running + len) {
              return { node, offset: Math.max(0, targetOffset - running) }
            }
            running += len
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.dataset.sentinel !== undefined) continue
            if (node.dataset.raw !== undefined) {
              const len = node.dataset.raw.length
              if (targetOffset <= running) return { node: parent, offset: i }
              if (targetOffset <= running + len) return { node: parent, offset: i + 1 }
              running += len
              continue
            }
            if (node.tagName === 'BR') {
              if (targetOffset <= running) return { node: parent, offset: i }
              running += 1
              continue
            }
            const found = walk(node)
            if (found) return found
          }
        }
        return null
      }

      const point = walk(root)
      if (point) return point
      // Fallback: end of last non-sentinel child
      let count = root.childNodes.length
      if (count > 0 && root.childNodes[count - 1].dataset?.sentinel !== undefined) count--
      if (count > 0 && root.childNodes[count - 1].nodeType === Node.TEXT_NODE) {
        const last = root.childNodes[count - 1]
        return { node: last, offset: last.nodeValue.length }
      }
      return { node: root, offset: count }
    }

    const setDomSelection = (startOffset, endOffset = startOffset) => {
      const root = editor.value
      if (!root) return
      const sel = getDoc().getSelection()
      if (!sel) return
      const start = resolveDomPoint(startOffset)
      const end = resolveDomPoint(endOffset)
      if (!start || !end) return
      const range = getDoc().createRange()
      try {
        range.setStart(start.node, start.offset)
        range.setEnd(end.node, end.offset)
        sel.removeAllRanges()
        sel.addRange(range)
      } catch {
        // Best-effort caret placement
      }
    }

    const structureKeyFor = (segments, activeStart) => {
      const parts = []
      for (const seg of segments) {
        if (seg.type === 'text') continue
        const mode = seg.start === activeStart ? 'raw' : 'rendered'
        parts.push(`${seg.type}:${mode}:${mode === 'raw' ? seg.start : seg.raw}`)
      }
      return parts.join('|')
    }

    const updatePopup = async (text, caretOffset) => {
      const active = isFocused.value ? findActiveMathSegment(text, caretOffset) : null
      if (!active) {
        popup.visible = false
        return
      }

      const trimmed = active.math.trim()
      popup.displayMode = active.type === 'display'
      if (!trimmed) {
        popup.isEmpty = true
        popup.isError = false
        popup.html = ''
        popup.errorMessage = ''
      } else {
        const rendered = renderMathStrict(trimmed, {
          displayMode: active.type === 'display',
          macros: latexMacros.value
        })
        popup.isEmpty = false
        if (rendered.ok) {
          popup.isError = false
          popup.html = rendered.html
          popup.errorMessage = ''
        } else {
          popup.isError = true
          popup.html = ''
          popup.errorMessage = rendered.error
        }
      }

      popup.visible = true
      await nextTick()
      positionPopup()
    }

    const positionPopup = () => {
      if (!popup.visible || !host.value || !editor.value) return
      const rawEl = editor.value.querySelector('.latex-raw')
      if (!rawEl) return

      const hostRect = host.value.getBoundingClientRect()
      const rawRect = rawEl.getBoundingClientRect()
      const scale = host.value.offsetWidth ? hostRect.width / host.value.offsetWidth : 1

      let left = (rawRect.left - hostRect.left) / scale
      const bottom = (hostRect.bottom - rawRect.top) / scale + 6

      const popupWidth = popupEl.value?.offsetWidth || 0
      const maxLeft = Math.max(0, host.value.offsetWidth - popupWidth)
      left = Math.max(0, Math.min(left, maxLeft))

      popup.left = Math.round(left)
      popup.bottom = Math.round(bottom)
    }

    /**
     * Synchronize the contenteditable DOM with `(text, selStart, selEnd)`.
     * Skips rebuilding when only plain text or characters inside an already-open
     * raw math span changed, avoiding cursor disruption during normal typing.
     */
    const syncDom = (text, selStart, selEnd, { force = false } = {}) => {
      const root = editor.value
      if (!root) return

      const caret = isFocused.value && selStart === selEnd ? selStart : null
      const segments = parseLatexSegments(text, caret)
      const active = caret !== null
        ? segments.find(seg => seg.type !== 'text' && caret > seg.start && caret < seg.end) || null
        : null
      const activeStart = active ? active.start : -1
      const nextKey = structureKeyFor(segments, activeStart)

      // Fast path: structure didn't change and caller didn't force a DOM rewrite
      if (!force && nextKey === lastStructureKey) {
        if (active) {
          const rawEl = root.querySelector('.latex-raw')
          if (rawEl) {
            rawEl.dataset.mathStart = String(active.start)
            rawEl.dataset.mathEnd = String(active.end)
          }
        }
        // Maintain trailing sentinel <br> when text ends with a newline
        const hasSentinel = root.lastChild?.nodeType === Node.ELEMENT_NODE && root.lastChild.dataset?.sentinel !== undefined
        if (text.endsWith('\n') && !hasSentinel) {
          const br = getDoc().createElement('br')
          br.dataset.sentinel = 'true'
          root.appendChild(br)
        } else if (!text.endsWith('\n') && hasSentinel) {
          root.removeChild(root.lastChild)
        }
        updatePopup(text, caret)
        return
      }

      const doc = getDoc()
      const frag = doc.createDocumentFragment()
      const nextMathStates = new Map()

      for (const seg of segments) {
        if (seg.type === 'text') {
          frag.appendChild(doc.createTextNode(seg.raw))
          continue
        }

        const isActive = seg.start === activeStart
        const stateId = `${seg.type}:${seg.raw}`
        const mode = isActive ? 'raw' : 'rendered'
        const prevMode = previousMathStates.get(stateId)
        const transitioned = prevMode !== undefined && prevMode !== mode
        nextMathStates.set(stateId, mode)

        if (isActive) {
          const span = doc.createElement('span')
          span.className = transitioned ? 'latex-raw latex-fade-in' : 'latex-raw'
          span.dataset.mathStart = String(seg.start)
          span.dataset.mathEnd = String(seg.end)
          span.dataset.mathType = seg.type
          span.appendChild(doc.createTextNode(seg.raw))
          frag.appendChild(span)
        } else {
          const el = doc.createElement(seg.type === 'display' ? 'div' : 'span')
          el.className = [
            'latex-rendered',
            seg.type === 'display' ? 'latex-display' : 'latex-inline',
            transitioned ? 'latex-fade-in' : ''
          ].filter(Boolean).join(' ')
          el.contentEditable = 'false'
          el.dataset.raw = seg.raw
          el.dataset.mathStart = String(seg.start)
          el.dataset.mathEnd = String(seg.end)
          el.dataset.mathType = seg.type
          const rendered = renderMathStrict(seg.math, {
            displayMode: seg.type === 'display',
            macros: latexMacros.value
          })
          if (rendered.ok) {
            el.innerHTML = rendered.html
          } else {
            el.classList.add('latex-error')
            el.title = rendered.error
            const errSpan = doc.createElement('span')
            errSpan.className = 'latex-error-tag'
            errSpan.textContent = '<error>'
            el.appendChild(errSpan)
          }
          frag.appendChild(el)
        }
      }

      if (text.endsWith('\n')) {
        const br = doc.createElement('br')
        br.dataset.sentinel = 'true'
        frag.appendChild(br)
      }

      root.replaceChildren(frag)
      lastStructureKey = nextKey
      previousMathStates = nextMathStates

      if (isFocused.value) {
        setDomSelection(selStart, selEnd)
      }
      updatePopup(text, caret)
    }

    const commitEdit = (newText, newCaret, { force = true } = {}) => {
      lastEmitted = newText
      emit('update:modelValue', newText)
      syncDom(newText, newCaret, newCaret, { force })
    }

    const onInput = () => {
      if (composing.value) return
      const { text, selStart, selEnd } = readState()
      lastEmitted = text
      emit('update:modelValue', text)
      syncDom(text, selStart, selEnd)
    }

    const onCompositionEnd = () => {
      composing.value = false
      onInput()
    }

    /**
     * Expand an inactive rendered math widget into raw text at `caretOffset`.
     */
    const openRenderedMath = (start, end, type) => {
      const text = lastEmitted
      let caret = end - 1
      if (type === 'display') {
        caret = text.slice(start, end).endsWith('\n$$') ? end - 3 : end - 2
        if (caret < start + 2) caret = start + 2
      }
      isFocused.value = true
      editor.value?.focus()
      syncDom(text, caret, caret, { force: true })
    }

    const onMouseDown = (event) => {
      if (props.disabled) return
      const widget = event.target?.closest?.('.latex-rendered')
      if (!widget || !editor.value?.contains(widget)) return
      event.preventDefault()
      const start = Number(widget.dataset.mathStart)
      const end = Number(widget.dataset.mathEnd)
      const type = widget.dataset.mathType || 'inline'
      if (Number.isFinite(start) && Number.isFinite(end)) {
        openRenderedMath(start, end, type)
      }
    }

    const onKeydown = (event) => {
      if (props.disabled) return
      if (composing.value || event.isComposing || event.keyCode === 229) return

      // Let parent (e.g. slash commands) handle first if needed
      if (event.key === '$' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const { text, selStart, selEnd } = readState()
        const result = applyDollarKey(text, selStart, selEnd)
        if (result) {
          event.preventDefault()
          commitEdit(result.text, result.caret, { force: true })
          return
        }
      }

      if (event.key === 'Backspace' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const { text, selStart, selEnd } = readState()
        // If caret is immediately after a rendered math widget, open it for editing
        if (selStart === selEnd) {
          const segments = parseLatexSegments(text, selStart)
          const beforeWidget = segments.find(seg => seg.type !== 'text' && seg.end === selStart)
          if (beforeWidget) {
            event.preventDefault()
            openRenderedMath(beforeWidget.start, beforeWidget.end, beforeWidget.type)
            return
          }
        }
        const result = applyBackspaceKey(text, selStart, selEnd)
        if (result) {
          event.preventDefault()
          commitEdit(result.text, result.caret, { force: true })
          return
        }
      }

      // ArrowLeft / ArrowRight seamlessly enter adjacent rendered math widgets
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const { text, selStart, selEnd } = readState()
        if (selStart === selEnd) {
          const segments = parseLatexSegments(text, selStart)
          if (event.key === 'ArrowLeft') {
            const left = segments.find(seg => seg.type !== 'text' && seg.end === selStart)
            if (left) {
              event.preventDefault()
              openRenderedMath(left.start, left.end, left.type)
              return
            }
          } else {
            const right = segments.find(seg => seg.type !== 'text' && seg.start === selStart)
            if (right) {
              event.preventDefault()
              const caret = right.type === 'display'
                ? (text.slice(right.start, right.end).startsWith('$$\n') ? right.start + 3 : right.start + 2)
                : right.start + 1
              isFocused.value = true
              syncDom(text, caret, caret, { force: true })
              return
            }
          }
        }
      }

      if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const { text, selStart, selEnd } = readState()
        const result = applyEnterKey(text, selStart, selEnd, { shiftKey: event.shiftKey })
        if (result) {
          event.preventDefault()
          commitEdit(result.text, result.caret, { force: true })
          return
        }
      }

      emit('keydown', event)
    }

    const onPaste = (event) => {
      emit('paste', event)
      if (event.defaultPrevented) return
      const plain = event.clipboardData?.getData('text/plain')
      if (typeof plain !== 'string') return
      event.preventDefault()
      const normalized = plain.replace(/\r\n?/g, '\n')
      const { text, selStart, selEnd } = readState()
      const next = text.slice(0, selStart) + normalized + text.slice(selEnd)
      commitEdit(next, selStart + normalized.length, { force: true })
    }

    const onSelectionChange = () => {
      if (!isFocused.value || composing.value || !editor.value) return
      const sel = getDoc().getSelection()
      if (!sel || sel.rangeCount === 0 || !editor.value.contains(sel.anchorNode)) return
      const { text, selStart, selEnd, hasSelection } = readState()
      if (!hasSelection) return
      syncDom(text, selStart, selEnd)
    }

    const onFocus = () => {
      isFocused.value = true
      const { text, selStart, selEnd } = readState()
      syncDom(text, selStart, selEnd)
    }

    const onBlur = () => {
      isFocused.value = false
      popup.visible = false
      const { text } = readState()
      syncDom(text, text.length, text.length)
    }

    const focus = () => {
      const el = editor.value
      if (!el || props.disabled) return
      isFocused.value = true
      el.focus()
      const len = lastEmitted.length
      setDomSelection(len, len)
      syncDom(lastEmitted, len, len)
    }

    expose({ focus })

    watch(() => props.modelValue, (nextVal) => {
      const val = nextVal ?? ''
      if (val === lastEmitted) return
      lastEmitted = val
      const len = val.length
      syncDom(val, len, len, { force: true })
    })

    watch(latexMacros, () => {
      const { text, selStart, selEnd } = readState()
      syncDom(text, selStart, selEnd, { force: true })
    })

    onMounted(() => {
      listenDoc = getDoc()
      listenDoc.addEventListener('selectionchange', onSelectionChange)
      syncDom(props.modelValue || '', (props.modelValue || '').length, (props.modelValue || '').length, { force: true })
    })

    onUnmounted(() => {
      listenDoc?.removeEventListener('selectionchange', onSelectionChange)
    })

    return {
      host,
      editor,
      popupEl,
      composing,
      popup,
      popupStyle,
      onInput,
      onKeydown,
      onPaste,
      onMouseDown,
      positionPopup,
      onFocus,
      onBlur,
      onCompositionEnd,
      focus
    }
  }
}
</script>

<style scoped>
.chat-latex-host {
  position: relative;
  width: 100%;
}

.chat-input {
  width: 100%;
  min-width: 0;
  min-height: 24px;
  max-height: 200px;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-color);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-wrap: break-word;
  overflow-wrap: anywhere;
  cursor: text;
}

.chat-input.disabled {
  cursor: default;
}

/* Single-line placeholder with ellipsis so narrow composers never overflow */
.chat-input.is-empty::before {
  content: attr(data-placeholder);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
  pointer-events: none;
}

/* Active raw LaTeX while cursor is inside */
.chat-input :deep(.latex-raw) {
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 0.94em;
  background: var(--selection-color);
  border-radius: 3px;
  padding: 0 2px;
}

/* Rendered LaTeX when cursor leaves */
.chat-input :deep(.latex-rendered) {
  cursor: pointer;
  border-radius: 4px;
  transition: background-color 0.15s ease;
}

.chat-input :deep(.latex-rendered:hover) {
  background: var(--selection-color);
}

.chat-input :deep(.latex-inline) {
  display: inline-block;
  padding: 0 2px;
  vertical-align: baseline;
}

.chat-input :deep(.latex-display) {
  display: block;
  margin: 4px 0;
  padding: 4px 6px;
  text-align: center;
  overflow-x: auto;
}

.chat-input :deep(.latex-display .katex-display) {
  margin: 0;
}

.chat-input :deep(.katex) {
  font-size: 1.02em;
}

.chat-input :deep(.latex-error-tag) {
  color: var(--danger-color);
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 0.9em;
}

.chat-input :deep(.latex-fade-in) {
  animation: latex-subtle-fade 0.14s ease-out;
}

@keyframes latex-subtle-fade {
  from { opacity: 0.35; }
  to { opacity: 1; }
}

/* Floating preview popup directly above the active LaTeX expression */
.chat-latex-popup {
  position: absolute;
  z-index: 30;
  max-width: min(100%, 420px);
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--annotation-bg);
  box-shadow: var(--shadow-md);
  color: var(--text-color);
  font-size: 13px;
  line-height: 1.4;
  pointer-events: none;
  overflow-x: auto;
}

.chat-latex-popup.is-display {
  padding: 6px 10px;
}

.chat-latex-popup.is-error {
  border-color: var(--danger-color);
}

.chat-latex-popup-render :deep(.katex-display) {
  margin: 0;
}

.chat-latex-popup-render :deep(.katex) {
  font-size: 1em;
}

.chat-latex-popup-empty {
  font-size: 11px;
  color: var(--text-muted);
  font-style: italic;
}

.chat-latex-popup-error {
  color: var(--danger-color);
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 12px;
}

.latex-popup-fade-enter-active,
.latex-popup-fade-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.latex-popup-fade-enter-from,
.latex-popup-fade-leave-to {
  opacity: 0;
  transform: translateY(3px);
}
</style>
