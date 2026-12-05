/**
 * E2E tests for QoL additions and fixes:
 *  1. Top-bar page number syncs while scrolling and navigating
 *  2. Chat session cost next to tokens (only when API returns cost/pricing)
 *  3. Full-width chat composer input above compact action buttons
 *  4. Live inline/multiline LaTeX composer with popup preview & click-to-edit
 *  5. Configurable inactivity auto-save with settings toggle
 */

const { test, expect } = require('@playwright/test')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { launchWithSettings, startFakeLlm, writeTestPdf } = require('./helpers')

test.describe('QoL additions and fixes', () => {
  let app
  let window
  let tempDir
  let pdfDir
  let fake

  test.beforeEach(() => {
    pdfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annotator-qol-'))
    writeTestPdf(path.join(pdfDir, 'multi.pdf'), ['First page content', 'Second page content', 'Third page content'])
  })

  test.afterEach(async () => {
    if (app) await app.close()
    fake?.server.close()
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
    if (pdfDir) fs.rmSync(pdfDir, { recursive: true, force: true })
    app = null
    fake = null
    tempDir = null
  })

  const launch = async (settings = {}, pdfName = 'multi.pdf') => {
    const launched = await launchWithSettings(() => ({
      ...(fake ? { llm: { provider: 'custom', baseUrls: { custom: fake.baseUrl }, models: { custom: 'fake-model' } } } : {}),
      ...settings
    }), [path.join(pdfDir, pdfName)])
    app = launched.app
    window = launched.window
    tempDir = launched.tempDir
    await window.waitForSelector('.pdf-page-wrapper[data-page="1"] .textLayer span')
  }

  test('1. top-bar page number updates when scrolling and navigates accurately', async () => {
    await launch()
    const pageInput = window.locator('.page-input')
    await expect(pageInput).toHaveValue('1')
    await expect(window.locator('.page-total')).toHaveText('3')

    // Scroll down to page 2 and page 3
    await window.evaluate(() => {
      const viewer = document.querySelector('.pdf-viewer')
      const page2 = document.querySelector('.pdf-page-wrapper[data-page="2"]')
      viewer.scrollTop = page2.offsetTop
    })
    await expect(pageInput).toHaveValue('2')

    await window.evaluate(() => {
      const viewer = document.querySelector('.pdf-viewer')
      const page3 = document.querySelector('.pdf-page-wrapper[data-page="3"]')
      viewer.scrollTop = page3.offsetTop
    })
    await expect(pageInput).toHaveValue('3')

    // Previous page button steps back from 3 -> 2
    await window.locator('.toolbar-button[title="Previous page"]').click()
    await expect(pageInput).toHaveValue('2')
  })

  test('2. chat session cost displays next to tokens only when API returns cost info', async () => {
    // First: API returns usage WITHOUT cost -> .chat-cost must not appear
    fake = await startFakeLlm(() => ({ content: 'No cost reply', usage: { prompt_tokens: 40, completion_tokens: 10 } }))
    await launch({ chat: { panelVisible: true } })
    await window.fill('.chat-input', 'Hi')
    await window.press('.chat-input', 'Enter')
    await expect(window.locator('.chat-message-assistant .chat-answer')).toContainText('No cost reply')
    await expect(window.locator('.chat-tokens')).toBeVisible()
    await expect(window.locator('.chat-cost')).toHaveCount(0)
    await app.close()
    fake.server.close()
    fs.rmSync(tempDir, { recursive: true, force: true })

    // Second: API returns usage WITH cost -> .chat-cost accumulates next to tokens
    let turn = 0
    fake = await startFakeLlm(() => ({
      content: `Reply ${++turn}`,
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: turn === 1 ? 0.0015 : 0.0025 }
    }))
    await launch({ chat: { panelVisible: true } })
    await window.fill('.chat-input', 'First')
    await window.press('.chat-input', 'Enter')
    await expect(window.locator('.chat-cost')).toContainText('$0.0015')

    await window.fill('.chat-input', 'Second')
    await window.press('.chat-input', 'Enter')
    await expect(window.locator('.chat-cost')).toContainText('$0.0040')
  })

  test('3. chat composer places action buttons below a full-width input', async () => {
    fake = await startFakeLlm(() => 'Ok')
    await launch({ chat: { panelVisible: true } })
    const layout = await window.evaluate(() => {
      const wrap = document.querySelector('.chat-input-wrap').getBoundingClientRect()
      const input = document.querySelector('.chat-input').getBoundingClientRect()
      const actions = document.querySelector('.chat-input-actions').getBoundingClientRect()
      return {
        inputWidthRatio: input.width / wrap.width,
        actionsBelowInput: actions.top >= input.bottom - 1
      }
    })
    expect(layout.inputWidthRatio).toBeGreaterThan(0.9)
    expect(layout.actionsBelowInput).toBe(true)
  })

  test('4. live inline and multiline LaTeX composer with preview popup and click-to-edit', async () => {
    fake = await startFakeLlm(() => 'Got it')
    await launch({ chat: { panelVisible: true } })
    const input = window.locator('.chat-input')
    await input.focus()

    // Typing "$" auto-closes "$|$" and opens the floating preview popup
    await window.keyboard.type('Let $')
    await expect(input).toContainText('Let $$')
    await expect(window.locator('.chat-latex-popup')).toBeVisible()

    // Invalid LaTeX shows "<error>" in red inside the popup
    await window.keyboard.type('\\frac{1')
    await expect(window.locator('.chat-latex-popup-error')).toHaveText('<error>')

    // Finishing valid LaTeX renders KaTeX in the popup
    await window.keyboard.type('}{2}')
    await expect(window.locator('.chat-latex-popup .katex')).toHaveCount(1)

    // Typing "$" again skips to the end without duplicating "$" and renders inline KaTeX
    await window.keyboard.type('$')
    await expect(window.locator('.chat-latex-popup')).toHaveCount(0)
    await expect(input.locator('.latex-rendered.latex-inline .katex')).toHaveCount(1)

    // Clicking the rendered LaTeX brings back raw LaTeX and the popup above
    await input.locator('.latex-rendered.latex-inline').click()
    await expect(input.locator('.latex-raw')).toHaveText('$\\frac{1}{2}$')
    await expect(window.locator('.chat-latex-popup .katex')).toHaveCount(1)

    // Move cursor out with "$" -> collapses again, then add multiline "$$" + Enter
    await window.keyboard.type('$ and ')
    await expect(input.locator('.latex-rendered.latex-inline .katex')).toHaveCount(1)

    await window.keyboard.type('$$')
    await window.keyboard.press('Enter')
    await expect(window.locator('.chat-latex-popup')).toBeVisible()
    await window.keyboard.type('x^2 + y^2')
    await expect(window.locator('.chat-latex-popup .katex')).toHaveCount(1)

    // Typing "$$" exits the multiline block and renders display KaTeX
    await window.keyboard.type('$$')
    await expect(window.locator('.chat-latex-popup')).toHaveCount(0)
    await expect(input.locator('.latex-rendered.latex-display .katex')).toHaveCount(1)

    // Sending renders KaTeX in the sent user chat bubble
    await window.keyboard.press('Enter')
    const bubble = window.locator('.chat-bubble').first()
    await expect(bubble.locator('.katex')).toHaveCount(2)
  })

  test('5. configurable inactivity auto-save saves .pdfmark and respects the settings toggle', async () => {
    await launch({ autoSave: { enabled: true, delaySeconds: 1 } })
    const pdfmarkPath = path.join(pdfDir, 'multi.pdfmark')

    // Add a note: unsaved indicator appears, then auto-save commits .pdfmark after ~1s of inactivity
    const page = await window.locator('.pdf-page-wrapper[data-page="1"]').boundingBox()
    await window.mouse.dblclick(page.x + 80, page.y + 150)
    await expect(window.locator('.unsaved-indicator')).toBeVisible()
    await expect.poll(() => fs.existsSync(pdfmarkPath), { timeout: 5000 }).toBe(true)
    await expect(window.locator('.unsaved-indicator')).toHaveCount(0)

    // Open Settings -> disable Auto-Save
    await window.keyboard.press('Control+,')
    const toggle = window.locator('#autosave-enabled')
    const delayInput = window.locator('#autosave-delay')
    await expect(toggle).toBeChecked()
    await expect(delayInput).toBeEnabled()
    await toggle.uncheck()
    await expect(delayInput).toBeDisabled()
    await window.getByRole('button', { name: 'Save & Close' }).click()

    // Make another edit: with Auto-Save off, .pdfmark is NOT updated and unsaved dot stays
    const beforeMtime = fs.statSync(pdfmarkPath).mtimeMs
    await window.mouse.dblclick(page.x + 220, page.y + 250)
    await expect(window.locator('.unsaved-indicator')).toBeVisible()
    await window.waitForTimeout(1500)
    expect(fs.statSync(pdfmarkPath).mtimeMs).toBe(beforeMtime)
    await expect(window.locator('.unsaved-indicator')).toBeVisible()
  })

  test('6. note-to-chat + chip debounces typing by 1 second instead of flickering per character', async () => {
    fake = await startFakeLlm(() => 'Ok')
    await launch({ chat: { panelVisible: true } })

    const page = await window.locator('.pdf-page-wrapper[data-page="1"]').boundingBox()
    await window.mouse.dblclick(page.x + 80, page.y + 180)
    const note = window.locator('.annotation-box').last()
    await note.locator('.markdown-preview').click()
    await window.locator('.markdown-textarea').waitFor()

    // Type a phrase: the pending chip must NOT appear immediately while typing
    await window.keyboard.type('hello world')
    await window.waitForTimeout(400)
    await expect(window.locator('.chat-chip.pending')).toHaveCount(0)

    // After ~1 second of no typing, the pending chip appears with the full text
    const pending = window.locator('.chat-chip.pending')
    await expect(pending).toBeVisible({ timeout: 2000 })
    await expect(pending).toContainText('hello world')

    // Continuing to type does not replace/flicker the chip immediately, and updates after 1s
    await window.keyboard.type(' again')
    await window.waitForTimeout(400)
    await expect(pending).toContainText('hello world')
    await expect(pending).not.toContainText('again')
    await expect(pending).toContainText('hello world again', { timeout: 2000 })
  })
})
