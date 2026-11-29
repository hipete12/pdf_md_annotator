/**
 * Checks for file paths that arrive over IPC. The renderer is untrusted
 * (it renders Markdown from shared files, LLM replies and web content), so
 * every handler that reads, writes, copies or opens a path it was given
 * checks it here first.
 *
 * Kept free of Electron imports so it can be unit tested.
 */
const fs = require('fs')
const path = require('path')

class PathError extends Error {
  constructor(message) {
    super(message)
    this.code = 'invalid_path'
  }
}

const PDF_EXTENSIONS = ['.pdf']
const CHAT_EXTENSIONS = ['.chat']

function hasExtension(filePath, extensions) {
  const ext = path.extname(filePath).toLowerCase()
  return extensions.includes(ext)
}

/**
 * Validate a path from the renderer.
 * @param {unknown} candidate - the value the renderer sent
 * @param {object} options
 * @param {string[]} options.extensions - allowed extensions, lower case with the dot
 * @param {boolean} [options.mustExist=false] - it must be an existing regular file
 * @param {string} [options.label='file'] - used in error messages
 * @returns {string} the normalized absolute path
 * @throws {PathError}
 */
function checkPath(candidate, { extensions, mustExist = false, label = 'file' }) {
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new PathError(`No ${label} path given`)
  }
  if (candidate.includes('\0')) throw new PathError(`Invalid ${label} path`)
  if (!path.isAbsolute(candidate)) throw new PathError(`The ${label} path must be absolute: ${candidate}`)
  const resolved = path.resolve(candidate)
  if (!hasExtension(resolved, extensions)) {
    throw new PathError(`Not a ${extensions.join(' or ')} file: ${resolved}`)
  }
  if (mustExist) {
    let stats
    try {
      stats = fs.statSync(resolved)
    } catch {
      throw new PathError(`The ${label} does not exist: ${resolved}`)
    }
    if (!stats.isFile()) throw new PathError(`Not a file: ${resolved}`)
  }
  return resolved
}

/** A .pdf path (see checkPath for options) */
function checkPdfPath(candidate, options = {}) {
  return checkPath(candidate, { extensions: PDF_EXTENSIONS, label: 'PDF', ...options })
}

/** A .chat path (see checkPath for options) */
function checkChatPath(candidate, options = {}) {
  return checkPath(candidate, { extensions: CHAT_EXTENSIONS, label: 'chat', ...options })
}

/** A .pdf or .chat path (see checkPath for options) */
function checkOpenablePath(candidate, options = {}) {
  return checkPath(candidate, { extensions: [...PDF_EXTENSIONS, ...CHAT_EXTENSIONS], ...options })
}

/**
 * The file next to a PDF with another extension:
 * siblingPath('/a/Paper.PDF', '.pdfmark') -> '/a/Paper.pdfmark'.
 * Unlike a regex replace, a path that is not a PDF is an error instead of
 * coming back unchanged (which would make callers overwrite the input).
 */
function siblingPath(pdfPath, extension) {
  if (!hasExtension(pdfPath, PDF_EXTENSIONS)) throw new PathError(`Not a .pdf file: ${pdfPath}`)
  return pdfPath.slice(0, -path.extname(pdfPath).length) + extension
}

module.exports = {
  PathError,
  checkPath,
  checkPdfPath,
  checkChatPath,
  checkOpenablePath,
  siblingPath
}
