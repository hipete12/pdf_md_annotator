/**
 * The renderer runs without Node and reaches the main process only through
 * the preload script's allow-listed channels (src/common/ipcChannels.js).
 */
const { test, expect } = require('@playwright/test')
const path = require('path')
const fs = require('fs')
const { launchWithSettings, writeTestPdf } = require('./helpers')

test.describe('Renderer isolation', () => {
  let app, window, tempDir

  test.beforeEach(async () => {
    ({ app, window, tempDir } = await launchWithSettings(() => ({})))
  })

  test.afterEach(async () => {
    await app?.close()
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  })

  test('the page has no Node or Electron access', async () => {
    const globals = await window.evaluate(() => ({
      require: typeof require,
      process: typeof process,
      module: typeof module,
      bridge: Object.keys(window.pdfAnnotator).sort()
    }))
    expect(globals).toEqual({
      require: 'undefined',
      process: 'undefined',
      module: 'undefined',
      bridge: ['getPathForFile', 'invoke', 'on', 'os', 'send']
    })
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const { contextIsolation, nodeIntegration, sandbox } = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
      return { contextIsolation, nodeIntegration, sandbox }
    })
    expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true })
  })

  test('channels outside the allow-list are refused', async () => {
    const refused = await window.evaluate(() => window.pdfAnnotator.invoke('not-a-channel').then(() => 'allowed', err => err.message))
    expect(refused).toContain('not allowed')
    // Direct electron-store key access is removed so secrets/internal keys cannot be read or overwritten
    const refusedGet = await window.evaluate(() => window.pdfAnnotator.invoke('get-setting', 'llmKeys').then(() => 'allowed', err => err.message))
    expect(refusedGet).toContain('not allowed')
    const refusedSet = await window.evaluate(() => window.pdfAnnotator.invoke('set-setting', 'llmKeys', {}).then(() => 'allowed', err => err.message))
    expect(refusedSet).toContain('not allowed')
    const sendThrows = await window.evaluate(() => {
      try { window.pdfAnnotator.send('not-a-channel'); return false } catch { return true }
    })
    expect(sendThrows).toBe(true)
    // Allowed channels work
    const files = await window.evaluate(() => window.pdfAnnotator.invoke('get-recent-files'))
    expect(Array.isArray(files)).toBe(true)
    // set-settings cannot overwrite quarto.path directly (must use native picker)
    const after = await window.evaluate(() => window.pdfAnnotator.invoke('set-settings', { quarto: { path: '/bin/sh' } }))
    expect(after.quarto.path).toBe('')
  })

  test('dropped files still have their path, and copying goes through the main process', async () => {
    const pdf = path.join(tempDir, 'dropped.pdf')
    writeTestPdf(pdf, ['dropped'])
    await window.evaluate(() => {
      const input = Object.assign(document.createElement('input'), { type: 'file', id: 'probe-file' })
      document.body.appendChild(input)
    })
    await window.setInputFiles('#probe-file', pdf)
    const filePath = await window.evaluate(() => {
      const file = document.getElementById('probe-file').files[0]
      return window.pdfAnnotator.getPathForFile(file) || file.path
    })
    expect(filePath).toBe(pdf)

    expect(await window.evaluate(() => window.pdfAnnotator.invoke('clipboard:write-text', 'copied text'))).toBe(true)
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('copied text')
  })

  test('file handlers refuse paths that are not what they expect', async () => {
    const notes = path.join(tempDir, 'notes.txt')
    fs.writeFileSync(notes, 'keep me')
    const pdf = path.join(tempDir, 'paper.pdf')
    writeTestPdf(pdf, ['paper'])
    const invoke = (channel, payload) => window.evaluate(([c, p]) => window.pdfAnnotator.invoke(c, p), [channel, payload])

    // Reading: non-PDFs, relative paths, and unauthorized PDFs are refused
    expect(await invoke('read-pdf-file', notes)).toBe(null)
    expect(await invoke('read-pdf-file', 'paper.pdf')).toBe(null)
    expect(await invoke('read-pdf-file', pdf)).toBe(null)
    expect((await invoke('save-pdfmark', { pdfPath: pdf, data: { annotations: {} } })).success).toBe(false)

    // Writing next to a non-PDF path is refused and leaves the file alone
    for (const channel of ['save-pdfmark', 'commit-pdfmark', 'chat:save']) {
      const result = await invoke(channel, { pdfPath: notes, data: { annotations: {} } })
      expect(result.success, channel).toBe(false)
    }
    expect(fs.readFileSync(notes, 'utf8')).toBe('keep me')
    expect(fs.readdirSync(tempDir).sort()).toEqual(['notes.txt', 'paper.pdf', 'profile'])

    expect((await invoke('chatfile:save', { chatPath: notes, data: {} })).success).toBe(false)
    expect((await invoke('copy-pdf-file', { sourcePath: notes, targetPath: path.join(tempDir, 'copy.pdf') })).success).toBe(false)
    expect((await invoke('copy-pdf-file', { sourcePath: pdf, targetPath: path.join(tempDir, 'copy.txt') })).success).toBe(false)
    expect(await invoke('open-path', notes)).toBe(false)
    expect(await invoke('open-pdf-at-path', notes)).toBe(false)
    expect(fs.readdirSync(tempDir).sort()).toEqual(['notes.txt', 'paper.pdf', 'profile'])

    // Once opened/authorized, the PDF can be read and saved
    expect(await invoke('open-pdf-at-path', pdf)).toBe(true)
    expect((await invoke('read-pdf-file', pdf)).length).toBeGreaterThan(0)
    expect((await invoke('save-pdfmark', { pdfPath: pdf, data: { annotations: {} } })).success).toBe(true)
    expect(fs.existsSync(path.join(tempDir, 'paper.pdfmark.tmp'))).toBe(true)
  })

  test('shows a dismissible warning banner when running in --no-sandbox fallback mode', async () => {
    const fallback = await launchWithSettings(() => ({}), [], { PDF_ANNOTATOR_SANDBOX_FALLBACK: '1' })
    try {
      const banner = fallback.window.locator('.sandbox-warning-banner')
      await expect(banner).toBeVisible()
      await expect(banner).toContainText('Chromium sandbox is disabled')
      await fallback.window.locator('.sandbox-warning-dismiss').click()
      await expect(banner).toHaveCount(0)
    } finally {
      await fallback.app?.close()
      fs.rmSync(fallback.tempDir, { recursive: true, force: true })
    }
  })
})
