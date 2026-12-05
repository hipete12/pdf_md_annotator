<template>
  <div class="toolbar">
    <div class="toolbar-group">
      <button class="toolbar-button" @click="$emit('zoom-out')" title="Zoom out">
        −
      </button>
      <span class="zoom-display">{{ Math.round(scale * 100) }}%</span>
      <button class="toolbar-button" @click="$emit('zoom-in')" title="Zoom in">
        +
      </button>
      <button class="toolbar-button" @click="$emit('zoom-reset')" title="Reset zoom">
        Reset
      </button>
    </div>
    
    <div class="toolbar-group">
      <button 
        class="toolbar-button" 
        @click="prevPage" 
        :disabled="currentPage <= 1"
        title="Previous page"
      >
        ◀
      </button>
      <span class="page-info">
        <input 
          type="number" 
          class="page-input" 
          :value="currentPage" 
          @change="handlePageInput"
          @keydown.enter.prevent="handlePageInput"
          :min="1"
          :max="pageCount"
        />
        <span class="page-separator">/</span>
        <span class="page-total">{{ pageCount }}</span>
      </span>
      <button 
        class="toolbar-button" 
        @click="nextPage" 
        :disabled="currentPage >= pageCount"
        title="Next page"
      >
        ▶
      </button>
    </div>
    
    <div class="toolbar-spacer"></div>
    
    <div class="toolbar-group">
      <button
        class="toolbar-button"
        :class="{ active: chatOpen }"
        title="Chat about this document (Ctrl+Shift+L)"
        @click="$emit('toggle-chat')"
      >
        <svg class="toolbar-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" /></svg>
        Chat
      </button>
      <button 
        class="toolbar-button" 
        @click="$emit('open-settings')" 
        title="Settings"
      >
        ⚙ Settings
      </button>
    </div>
    
    <div class="toolbar-group" v-if="isDirty">
      <span class="unsaved-indicator" title="Unsaved changes">●</span>
    </div>
  </div>
</template>

<script>
import { computed } from 'vue'
import { useStore } from 'vuex'
import { displayPageNumber, pageIdForDisplayNumber } from '../utils/pdfNavigation'

export default {
  name: 'Toolbar',
  
  props: {
    chatOpen: { type: Boolean, default: false }
  },
  
  emits: ['zoom-in', 'zoom-out', 'zoom-reset', 'open-settings', 'toggle-chat'],
  
  setup() {
    const store = useStore()
    
    const scale = computed(() => store.state.scale)
    const visiblePages = computed(() => store.getters.visiblePages)
    const pageCount = computed(() => visiblePages.value.length)
    const currentPage = computed(() => displayPageNumber(
      visiblePages.value,
      store.state.viewPage ?? store.state.currentPage
    ))
    const isDirty = computed(() => store.state.isDirty)
    
    const navigateToDisplayPage = (displayPage) => {
      const pageId = pageIdForDisplayNumber(visiblePages.value, displayPage)
      if (pageId == null) return false
      store.commit('SET_CURRENT_PAGE', pageId)
      store.commit('SET_VIEW_PAGE', pageId)
      store.commit('REQUEST_PAGE_SCROLL', pageId)
      return true
    }
    
    const prevPage = () => {
      if (currentPage.value > 1) {
        navigateToDisplayPage(currentPage.value - 1)
      }
    }
    
    const nextPage = () => {
      if (currentPage.value < pageCount.value) {
        navigateToDisplayPage(currentPage.value + 1)
      }
    }
    
    const handlePageInput = (event) => {
      const page = parseInt(event.target.value, 10)
      if (page >= 1 && page <= pageCount.value) {
        navigateToDisplayPage(page)
      } else {
        event.target.value = currentPage.value
      }
    }
    
    return {
      scale,
      currentPage,
      pageCount,
      isDirty,
      prevPage,
      nextPage,
      handlePageInput
    }
  }
}
</script>

<style scoped>
.toolbar-spacer {
  flex: 1;
}

.page-info {
  display: flex;
  align-items: center;
  gap: 4px;
}

.page-separator {
  color: var(--text-muted);
}

.page-total {
  color: var(--text-muted);
  font-size: 13px;
}

.toolbar-button.active {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: var(--selection-color);
}

.toolbar-icon {
  width: 14px;
  height: 14px;
  margin-right: 4px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linejoin: round;
}

.unsaved-indicator {
  color: var(--warning-color);
  font-size: 18px;
}
</style>
