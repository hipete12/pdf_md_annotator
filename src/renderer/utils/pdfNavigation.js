/**
 * Pure helpers for mapping between virtual PDF page IDs (which may be
 * reordered or have deleted entries) and 1-based page numbers shown in the UI.
 */

/**
 * Resolve the 1-based page number to show in the toolbar for the currently
 * viewed page ID.
 * @param {number[]} visiblePages - ordered list of visible virtual page IDs
 * @param {number|null|undefined} activePageId - viewPage or currentPage ID
 * @returns {number} 1-based page number (0 when there are no visible pages)
 */
export function displayPageNumber(visiblePages, activePageId) {
  if (!Array.isArray(visiblePages) || visiblePages.length === 0) return 0
  const index = visiblePages.indexOf(activePageId)
  return index >= 0 ? index + 1 : 1
}

/**
 * Resolve the virtual page ID for a 1-based toolbar page number.
 * @param {number[]} visiblePages
 * @param {number} displayPage - 1-based index
 * @returns {number|null}
 */
export function pageIdForDisplayNumber(visiblePages, displayPage) {
  if (!Array.isArray(visiblePages) || visiblePages.length === 0) return null
  const index = displayPage - 1
  if (!Number.isInteger(index) || index < 0 || index >= visiblePages.length) return null
  return visiblePages[index]
}

/**
 * Determine which page is currently being viewed inside the scrollable viewer.
 * @param {object} params
 * @param {number[]} params.orderedPages - visible page IDs in display order
 * @param {Map<number, number>} params.offsets - top offset of each page in scroll coordinates
 * @param {number} params.viewportTop - container.scrollTop
 * @param {number} params.viewportHeight - container.clientHeight
 * @returns {number|null} pageId currently in view
 */
export function computeViewPage({ orderedPages, offsets, viewportTop, viewportHeight }) {
  if (!Array.isArray(orderedPages) || orderedPages.length === 0) return null
  if (viewportTop <= 1) return orderedPages[0]
  const viewportMiddle = viewportTop + viewportHeight / 2
  let middlePage = orderedPages[0]
  for (const pageNum of orderedPages) {
    if (offsets.get(pageNum) <= viewportMiddle) middlePage = pageNum
    else break
  }
  return middlePage
}
