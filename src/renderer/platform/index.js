/**
 * The renderer's only connection to the desktop shell.
 *
 * Components and stores import `platform` from here instead of reaching for
 * Electron or Node. It is null when there is no desktop shell (a plain
 * browser, or unit tests that don't inject one), so callers keep their
 * existing "if (!platform) return" guards.
 *
 * Interface (see ./mock.js for an in-memory implementation):
 *   os                          'linux' | 'win32' | 'darwin' | ...
 *   invoke(channel, ...args)    request/response call to the main process (Promise)
 *   send(channel, ...args)      fire-and-forget message to the main process
 *   on(channel, listener)       main -> renderer event; listener(...args) gets
 *                               the payload only. Returns an unsubscribe function
 *   writeClipboardText(text)    copy plain text to the system clipboard
 *   getPathForFile(file)        file system path of a dropped File ('' if none)
 */
import { createElectronPlatform } from './electron'

export const platform = createElectronPlatform()

export default platform
