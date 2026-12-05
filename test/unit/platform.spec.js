/**
 * Unit tests for the renderer's platform adapter
 */
import platform from '../../src/renderer/platform'
import { createElectronPlatform } from '../../src/renderer/platform/electron'
import { createMockPlatform } from '../../src/renderer/platform/mock'
import { createAppStore } from '../../src/renderer/store'

describe('Platform adapter', () => {
  it('is null outside the desktop app', () => {
    expect(createElectronPlatform()).to.equal(null)
    expect(platform).to.equal(null)
  })

  it('the default store works without a platform', async () => {
    const store = createAppStore()
    await store.dispatch('loadSettings')
    await store.dispatch('saveSettings')
    expect(store.state.mode).to.equal(null)
  })

  describe('mock', () => {
    it('answers invoke from handlers, else with success', async () => {
      const mock = createMockPlatform({ 'get-recent-files': () => [{ path: '/a.pdf' }] })
      expect(await mock.invoke('get-recent-files')).to.deep.equal([{ path: '/a.pdf' }])
      expect(await mock.invoke('save-pdfmark', { pdfPath: '/a.pdf' })).to.deep.equal({ success: true })
      expect(mock.lastCall('save-pdfmark').payload).to.deep.equal({ pdfPath: '/a.pdf' })
    })

    it('delivers events with the payload only and can unsubscribe', () => {
      const mock = createMockPlatform()
      const received = []
      const unsubscribe = mock.on('window:title', (title) => received.push(title))
      mock.emit('window:title', 'One')
      unsubscribe()
      mock.emit('window:title', 'Two')
      expect(received).to.deep.equal(['One'])
      expect(mock.listenerCount('window:title')).to.equal(0)
    })

    it('records sends and clipboard writes', () => {
      const mock = createMockPlatform()
      mock.send('theme:changed', 'dark')
      mock.writeClipboardText('copied')
      expect(mock.sent).to.deep.equal([{ channel: 'theme:changed', payload: 'dark' }])
      expect(mock.clipboard).to.deep.equal(['copied'])
    })
  })
})
