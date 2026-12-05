/**
 * Pure parsing and key-handling logic for the live LaTeX chat composer.
 *
 * Delimiters:
 *  - Inline math:    $...$   (single line, no unescaped newline)
 *  - Multiline math: $$...$$ (display math, typically $$\n...\n$$)
 *
 * A math segment is "active" (shown as raw text with a floating preview popup)
 * whenever the caret lies strictly inside its outer delimiters:
 *   start < caretOffset < end
 * Outside that range, valid closed math segments collapse to rendered KaTeX.
 */

/**
 * True when the character at `index` is preceded by an odd number of backslashes.
 * @param {string} text
 * @param {number} index
 * @returns {boolean}
 */
export function isEscaped(text, index) {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

/**
 * Split `text` into ordered text / inline-math / display-math segments.
 * @param {string} text
 * @param {number|null} [caretOffset=null] - current collapsed caret offset, if any
 * @returns {Array<{ type: 'text'|'inline'|'display', raw: string, math?: string, start: number, end: number }>}
 */
export function parseLatexSegments(text, caretOffset = null) {
  if (!text) return []
  const segments = []
  let textStart = 0
  let i = 0

  const flushText = (end) => {
    if (end > textStart) {
      segments.push({ type: 'text', raw: text.slice(textStart, end), start: textStart, end })
    }
  }

  while (i < text.length) {
    if (text[i] !== '$' || isEscaped(text, i)) {
      i++
      continue
    }

    // Two consecutive dollars: either an active empty inline "$|$" or display "$$...$$"
    if (text[i + 1] === '$') {
      // Search for a matching closing "$$" after i + 2
      let close = -1
      for (let j = i + 2; j < text.length - 1; j++) {
        if (text[j] === '$' && text[j + 1] === '$' && !isEscaped(text, j)) {
          close = j
          break
        }
      }

      // If caret sits strictly between these two dollars and they don't open a
      // closed display block, treat "$$" as an active empty inline math pair.
      if (close === -1) {
        if (caretOffset === i + 1) {
          flushText(i)
          segments.push({ type: 'inline', raw: '$$', math: '', start: i, end: i + 2 })
          i += 2
          textStart = i
          continue
        }
        i += 2
        continue
      }

      const end = close + 2
      const inner = text.slice(i + 2, close)
      const isActive = caretOffset !== null && caretOffset > i && caretOffset < end
      if (isActive || inner.trim().length > 0) {
        flushText(i)
        segments.push({
          type: 'display',
          raw: text.slice(i, end),
          math: inner.trim(),
          start: i,
          end
        })
        i = end
        textStart = i
        continue
      }

      i += 2
      continue
    }

    // Single "$": search for closing unescaped "$" on the same line
    let close = -1
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\n') break
      if (text[j] === '$' && !isEscaped(text, j)) {
        close = j
        break
      }
    }

    if (close !== -1) {
      const end = close + 1
      const inner = text.slice(i + 1, close)
      const isActive = caretOffset !== null && caretOffset > i && caretOffset < end
      const followedByDigit = end < text.length && text[end] >= '0' && text[end] <= '9'
      if (isActive || (inner.trim().length > 0 && !followedByDigit)) {
        flushText(i)
        segments.push({
          type: 'inline',
          raw: text.slice(i, end),
          math: inner,
          start: i,
          end
        })
        i = end
        textStart = i
        continue
      }
    }

    i++
  }

  flushText(text.length)
  return segments
}

/**
 * Find the math segment strictly containing `caretOffset`, or null.
 * @param {string} text
 * @param {number|null} caretOffset
 * @returns {object|null}
 */
export function findActiveMathSegment(text, caretOffset) {
  if (caretOffset === null || caretOffset === undefined) return null
  const segments = parseLatexSegments(text, caretOffset)
  return segments.find(
    seg => seg.type !== 'text' && caretOffset > seg.start && caretOffset < seg.end
  ) || null
}

/**
 * Handle typing "$" inside the composer.
 * Returns `{ text, caret }` when handled specially, or `null` to fall back to
 * a plain "$" insertion.
 */
export function applyDollarKey(text, selStart, selEnd) {
  if (selStart !== selEnd) {
    const before = text.slice(0, selStart)
    const selected = text.slice(selStart, selEnd)
    const after = text.slice(selEnd)
    return { text: `${before}$${selected}$${after}`, caret: selEnd + 1 }
  }

  const pos = selStart
  if (isEscaped(text, pos)) return null

  const active = findActiveMathSegment(text, pos)
  if (active) {
    if (active.type === 'inline') {
      // Empty "$|$" -> advance past the second "$" to form "$$|" (ready for multiline Enter)
      // Non-empty "$x^2|$" -> skip past the closing "$" without adding a duplicate
      if (pos === active.end - 1) {
        return { text, caret: pos + 1 }
      }
      return null
    }

    if (active.type === 'display') {
      // Right before closing "$$" or between the two closing "$"s -> skip over one "$"
      if (pos === active.end - 2 || pos === active.end - 1) {
        return { text, caret: pos + 1 }
      }
      // At end of content right before "\n$$": typing "$$" removes the first typed "$" and exits
      if (text.slice(pos, active.end) === '\n$$') {
        if (pos > active.start + 2 && text[pos - 1] === '$' && !isEscaped(text, pos - 1)) {
          return {
            text: text.slice(0, pos - 1) + text.slice(pos),
            caret: active.end - 1
          }
        }
        return null
      }
      return null
    }
  }

  // Outside math: auto-close "$" -> "$|$"
  return {
    text: `${text.slice(0, pos)}$$${text.slice(pos)}`,
    caret: pos + 1
  }
}

/**
 * Handle pressing Enter (with or without Shift) inside the composer.
 * Returns `{ text, caret }` if the keypress edits the text (multiline "$$"
 * expansion, newline inside display math, or Shift+Enter), or `null` if Enter
 * should submit the chat message.
 */
export function applyEnterKey(text, selStart, selEnd, { shiftKey = false } = {}) {
  if (selStart === selEnd) {
    const pos = selStart
    const segments = parseLatexSegments(text, pos)
    const active = segments.find(seg => seg.type !== 'text' && pos > seg.start && pos < seg.end)

    // "$$" followed by newline -> expand to "$$\n|\n$$" (unless "$$" was closing a display block)
    const hasOpeningDoubleDollar = pos >= 2 &&
      text.slice(pos - 2, pos) === '$$' &&
      !isEscaped(text, pos - 2) &&
      !segments.some(seg => seg.type === 'display' && seg.end === pos)

    if (hasOpeningDoubleDollar && !active) {
      return {
        text: `${text.slice(0, pos)}\n\n$$${text.slice(pos)}`,
        caret: pos + 1
      }
    }

    // Inside an open multiline display math block: Enter adds a newline inside the block
    if (active?.type === 'display') {
      return {
        text: `${text.slice(0, pos)}\n${text.slice(pos)}`,
        caret: pos + 1
      }
    }
  }

  if (shiftKey) {
    return {
      text: `${text.slice(0, selStart)}\n${text.slice(selEnd)}`,
      caret: selStart + 1
    }
  }

  return null
}

/**
 * Handle pressing Backspace inside an empty auto-closed "$|$" or "$$\n|\n$$".
 * Returns `{ text, caret }` when removing the empty pair, or `null` for normal Backspace.
 */
export function applyBackspaceKey(text, selStart, selEnd) {
  if (selStart !== selEnd || selStart <= 0) return null
  const pos = selStart

  const active = findActiveMathSegment(text, pos)
  if (active?.type === 'inline' && active.raw === '$$' && pos === active.start + 1) {
    return {
      text: text.slice(0, active.start) + text.slice(active.end),
      caret: active.start
    }
  }
  if (active?.type === 'display' && active.raw === '$$\n\n$$' && pos === active.start + 3) {
    return {
      text: text.slice(0, active.start) + text.slice(active.end),
      caret: active.start
    }
  }
  return null
}
