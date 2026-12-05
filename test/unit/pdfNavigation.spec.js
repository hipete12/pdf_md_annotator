/**
 * Unit tests for PDF page navigation helpers (src/renderer/utils/pdfNavigation.js)
 */
import {
  displayPageNumber,
  pageIdForDisplayNumber,
  computeViewPage
} from '../../src/renderer/utils/pdfNavigation'

describe('PDF navigation helpers', () => {
  describe('displayPageNumber', () => {
    it('maps the active virtual page ID to its 1-based visible position', () => {
      expect(displayPageNumber([1, 2, 3], 1)).to.equal(1)
      expect(displayPageNumber([1, 2, 3], 3)).to.equal(3)
      // Reordered / deleted pages
      expect(displayPageNumber([3, 1, 5], 5)).to.equal(3)
      expect(displayPageNumber([3, 1, 5], 3)).to.equal(1)
    })

    it('falls back to 1 when the active page is absent, and 0 when empty', () => {
      expect(displayPageNumber([1, 3, 4], 2)).to.equal(1)
      expect(displayPageNumber([1, 3, 4], null)).to.equal(1)
      expect(displayPageNumber([], 1)).to.equal(0)
    })
  })

  describe('pageIdForDisplayNumber', () => {
    it('resolves a 1-based display number to its virtual page ID', () => {
      expect(pageIdForDisplayNumber([3, 1, 5], 1)).to.equal(3)
      expect(pageIdForDisplayNumber([3, 1, 5], 2)).to.equal(1)
      expect(pageIdForDisplayNumber([3, 1, 5], 3)).to.equal(5)
    })

    it('returns null for out-of-range or invalid values', () => {
      expect(pageIdForDisplayNumber([3, 1, 5], 0)).to.equal(null)
      expect(pageIdForDisplayNumber([3, 1, 5], 4)).to.equal(null)
      expect(pageIdForDisplayNumber([3, 1, 5], NaN)).to.equal(null)
      expect(pageIdForDisplayNumber([], 1)).to.equal(null)
    })
  })

  describe('computeViewPage', () => {
    const offsets = new Map([
      [1, 20],
      [2, 832],
      [3, 1644]
    ])

    it('returns the first page when scrolled to the very top even if multiple short pages fit', () => {
      const shortOffsets = new Map([[1, 20], [2, 340]])
      expect(computeViewPage({
        orderedPages: [1, 2],
        offsets: shortOffsets,
        viewportTop: 0,
        viewportHeight: 900
      })).to.equal(1)
    })

    it('tracks the page under the middle of the viewport while scrolling', () => {
      expect(computeViewPage({
        orderedPages: [1, 2, 3],
        offsets,
        viewportTop: 100,
        viewportHeight: 600 // middle = 400
      })).to.equal(1)

      expect(computeViewPage({
        orderedPages: [1, 2, 3],
        offsets,
        viewportTop: 600,
        viewportHeight: 600 // middle = 900 (>= 832)
      })).to.equal(2)

      expect(computeViewPage({
        orderedPages: [1, 2, 3],
        offsets,
        viewportTop: 1400,
        viewportHeight: 600 // middle = 1700 (>= 1644)
      })).to.equal(3)
    })

    it('respects reordered pages', () => {
      const reordered = new Map([[3, 20], [1, 832], [2, 1644]])
      expect(computeViewPage({
        orderedPages: [3, 1, 2],
        offsets: reordered,
        viewportTop: 700,
        viewportHeight: 600 // middle = 1000
      })).to.equal(1)
    })
  })
})
