/**
 * File path helpers for the renderer, which has no access to Node's `path`.
 * They handle both POSIX ("/a/b.pdf") and Windows ("C:\\a\\b.pdf") paths, since
 * the renderer only ever sees paths the main process gave it.
 */

function lastSeparator(filePath) {
  return Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
}

/** "/a/b.pdf" -> "b.pdf" */
export function basename(filePath) {
  const value = String(filePath || '')
  return value.slice(lastSeparator(value) + 1)
}

/** "/a/b.pdf" -> "/a"; "/b.pdf" -> "/"; "C:\\b.pdf" -> "C:\\"; "b.pdf" -> "." */
export function dirname(filePath) {
  const value = String(filePath || '')
  const index = lastSeparator(value)
  if (index < 0) return '.'
  if (index === 0) return value[0]
  // Keep the separator after a Windows drive letter ("C:\")
  if (index === 2 && value[1] === ':') return value.slice(0, 3)
  return value.slice(0, index)
}

/** Joins a folder and a file name with the folder's own separator. */
export function join(dir, name) {
  const folder = String(dir || '')
  const file = String(name || '')
  if (!folder || folder === '.') return file
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
  return /[\\/]$/.test(folder) ? folder + file : folder + separator + file
}
