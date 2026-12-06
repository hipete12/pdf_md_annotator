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

function canonicalPath(filePath) {
  const resolved = path.resolve(filePath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    // Target does not exist yet: resolve its nearest existing ancestor directory
    const parts = []
    let cur = resolved
    while (cur !== path.dirname(cur)) {
      try {
        return path.join(fs.realpathSync(cur), ...parts.reverse())
      } catch {
        parts.push(path.basename(cur))
        cur = path.dirname(cur)
      }
    }
    return resolved
  }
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
  let exists = false
  let stats
  try {
    stats = fs.statSync(resolved)
    exists = true
  } catch {
    if (mustExist) throw new PathError(`The ${label} does not exist: ${resolved}`)
  }
  if (exists) {
    if (mustExist && !stats.isFile()) throw new PathError(`Not a file: ${resolved}`)
    // Resolve symlinks and verify the real target still has an allowed extension
    const real = fs.realpathSync(resolved)
    if (!hasExtension(real, extensions)) {
      throw new PathError(`Symlink target is not a ${extensions.join(' or ')} file: ${resolved}`)
    }
  }
  return resolved
}

/**
 * Tracks files and directories explicitly authorized by the user (via open/save
 * dialogs, CLI arguments, OS file open, recent files, or the chats folder) so a
 * compromised renderer cannot read or overwrite arbitrary files on disk.
 */
function createPathScope() {
  const authorizedFiles = new Set()
  const authorizedDirs = new Set()

  function authorizeFile(filePath) {
    if (typeof filePath === 'string' && filePath.trim()) {
      authorizedFiles.add(canonicalPath(filePath))
    }
  }

  function authorizeDir(dirPath) {
    if (typeof dirPath === 'string' && dirPath.trim()) {
      authorizedDirs.add(canonicalPath(dirPath))
    }
  }

  function isWithinDir(targetCanon, dirCanon) {
    return targetCanon === dirCanon || targetCanon.startsWith(dirCanon + path.sep)
  }

  function isAuthorized(filePath, { allowSameDirOf = [] } = {}) {
    if (typeof filePath !== 'string' || !filePath.trim()) return false
    const canon = canonicalPath(filePath)
    if (authorizedFiles.has(canon)) return true
    for (const dir of authorizedDirs) {
      if (isWithinDir(canon, dir)) return true
    }
    const parent = path.dirname(canon)
    for (const ref of allowSameDirOf) {
      if (ref && path.dirname(canonicalPath(ref)) === parent) return true
    }
    return false
  }

  function requireAuthorized(filePath, options) {
    if (!isAuthorized(filePath, options)) {
      throw new PathError(`Access to path is not authorized: ${filePath}`)
    }
    return path.resolve(filePath)
  }

  return { authorizeFile, authorizeDir, isAuthorized, requireAuthorized }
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
  canonicalPath,
  checkPath,
  checkPdfPath,
  checkChatPath,
  checkOpenablePath,
  createPathScope,
  siblingPath
}
