/**
 * Unit tests for live LaTeX chat input parsing, key handling, and rendering
 * (src/renderer/utils/latexInput.js & renderMathStrict/renderUserMessage)
 */
import {
  applyBackspaceKey,
  applyDollarKey,
  applyEnterKey,
  findActiveMathSegment,
  parseLatexSegments
} from '../../src/renderer/utils/latexInput'
import { renderMathStrict, renderUserMessage } from '../../src/renderer/utils/markdown'

describe('Live LaTeX chat input', () => {
  describe('parseLatexSegments', () => {
    it('splits plain text, inline math, and multiline display math', () => {
      const text = 'Given $x^2 + 1$ and\n$$\n\\int_0^1 x\\,dx\n$$\nfind the area.'
      const segments = parseLatexSegments(text)
      expect(segments.map(s => ({ type: s.type, math: s.math }))).to.deep.equal([
        { type: 'text', math: undefined },
        { type: 'inline', math: 'x^2 + 1' },
        { type: 'text', math: undefined },
        { type: 'display', math: '\\int_0^1 x\\,dx' },
        { type: 'text', math: undefined }
      ])
    })

    it('treats an empty "$|$" pair as active inline math only when caret is between them', () => {
      const active = parseLatexSegments('$$', 1)
      expect(active).to.have.length(1)
      expect(active[0]).to.include({ type: 'inline', raw: '$$', math: '', start: 0, end: 2 })

      // Caret outside "$$": stays plain text so the user can press Enter for display math
      const outside = parseLatexSegments('$$', 2)
      expect(outside).to.have.length(1)
      expect(outside[0]).to.include({ type: 'text', raw: '$$' })
    })

    it('keeps prices like "$5 and $10" as plain text when cursor is outside', () => {
      const segments = parseLatexSegments('It costs $5 and $10 total.')
      expect(segments.map(s => s.type)).to.deep.equal(['text'])
    })

    it('ignores escaped dollar signs', () => {
      const segments = parseLatexSegments('Price is \\$5 and $x+1$ here.')
      expect(segments.map(s => s.type)).to.deep.equal(['text', 'inline', 'text'])
      expect(segments[1].math).to.equal('x+1')
    })
  })

  describe('applyDollarKey', () => {
    it('auto-closes "$" with caret placed in the middle', () => {
      expect(applyDollarKey('Let ', 4, 4)).to.deep.equal({ text: 'Let $$', caret: 5 })
    })

    it('wraps selected text in "$...$"', () => {
      expect(applyDollarKey('Let x^2 be', 4, 7)).to.deep.equal({ text: 'Let $x^2$ be', caret: 8 })
    })

    it('skips past closing "$" when typing "$" at the end of inline math', () => {
      expect(applyDollarKey('Let $x^2$', 8, 8)).to.deep.equal({ text: 'Let $x^2$', caret: 9 })
    })

    it('advances past the second "$" when typing "$$" from an empty auto-closed "$|$"', () => {
      expect(applyDollarKey('$$', 1, 1)).to.deep.equal({ text: '$$', caret: 2 })
    })

    it('skips past closing "$$" inside a multiline block', () => {
      // Typing "$" twice on the closing "$$" line
      const block = '$$\nx^2\n$$'
      const first = applyDollarKey(block, 7, 7)
      expect(first).to.deep.equal({ text: block, caret: 8 })
      const second = applyDollarKey(block, 8, 8)
      expect(second).to.deep.equal({ text: block, caret: 9 })

      // Typing "$$" at the end of the content line right before "\n$$"
      expect(applyDollarKey(block, 6, 6)).to.equal(null) // first "$" inserts
      const exit = applyDollarKey('$$\nx^2$\n$$', 7, 7) // second "$" removes extra "$" and exits
      expect(exit).to.deep.equal({ text: block, caret: 9 })
    })

    it('does not auto-close escaped "\\$"', () => {
      expect(applyDollarKey('\\', 1, 1)).to.equal(null)
    })
  })

  describe('applyEnterKey', () => {
    it('expands "$$" followed by Enter or Shift+Enter into a multiline display block', () => {
      expect(applyEnterKey('$$', 2, 2, { shiftKey: false })).to.deep.equal({
        text: '$$\n\n$$',
        caret: 3
      })
      expect(applyEnterKey('Here:\n$$', 8, 8, { shiftKey: true })).to.deep.equal({
        text: 'Here:\n$$\n\n$$',
        caret: 9
      })
    })

    it('inserts a newline when pressing Enter inside a display math block', () => {
      expect(applyEnterKey('$$\na + b\n$$', 8, 8, { shiftKey: false })).to.deep.equal({
        text: '$$\na + b\n\n$$',
        caret: 9
      })
    })

    it('returns null (submit) when pressing Enter right after a closed display block', () => {
      const closed = '$$\nx^2\n$$'
      expect(applyEnterKey(closed, closed.length, closed.length, { shiftKey: false })).to.equal(null)
    })

    it('returns null for normal Enter and inserts newline for Shift+Enter', () => {
      expect(applyEnterKey('Hello', 5, 5, { shiftKey: false })).to.equal(null)
      expect(applyEnterKey('Hello', 5, 5, { shiftKey: true })).to.deep.equal({
        text: 'Hello\n',
        caret: 6
      })
    })
  })

  describe('applyBackspaceKey', () => {
    it('removes both delimiters of an empty "$|$" or "$$\n|\n$$"', () => {
      expect(applyBackspaceKey('a$$b', 2, 2)).to.deep.equal({ text: 'ab', caret: 1 })
      expect(applyBackspaceKey('$$\n\n$$', 3, 3)).to.deep.equal({ text: '', caret: 0 })
      expect(applyBackspaceKey('$x$', 2, 2)).to.equal(null)
    })
  })

  describe('findActiveMathSegment', () => {
    it('is active strictly inside delimiters and inactive once cursor moves outside', () => {
      const text = 'See $x^2$ ok'
      expect(findActiveMathSegment(text, 4)).to.equal(null) // before opening $
      expect(findActiveMathSegment(text, 5)?.math).to.equal('x^2')
      expect(findActiveMathSegment(text, 8)?.math).to.equal('x^2')
      expect(findActiveMathSegment(text, 9)).to.equal(null) // after closing $
    })
  })

  describe('renderMathStrict & renderUserMessage', () => {
    it('renders valid LaTeX and flags invalid expressions as errors', () => {
      const ok = renderMathStrict('x^2 + 1', { displayMode: false })
      expect(ok.ok).to.equal(true)
      expect(ok.html).to.include('katex')

      const bad = renderMathStrict('\\frac{1', { displayMode: false })
      expect(bad.ok).to.equal(false)
      expect(bad.error).to.be.a('string')
    })

    it('renders inline and display LaTeX inside user messages while keeping plain text safe', () => {
      const html = renderUserMessage('Check <script> $x^2$ and\n$$\n\\frac{1}{2}\n$$')
      expect(html).to.not.include('<script>')
      expect(html).to.include('&lt;script&gt;')
      expect(html).to.include('math-inline')
      expect(html).to.include('math-block')

      const errHtml = renderUserMessage('Bad $\\frac{1$')
      expect(errHtml).to.include('&lt;error&gt;')
    })
  })
})
