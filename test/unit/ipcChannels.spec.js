/**
 * The preload allow-lists must match what the main process and renderer use
 */
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../src/common/ipcChannels'

const fs = require('fs')
const path = require('path')

const root = process.cwd()
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const unique = (list) => [...new Set(list)].sort()
const matches = (text, pattern) => [...text.matchAll(pattern)].map(m => m[1])

function rendererSources(dir = 'src/renderer') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const rel = path.join(dir, entry.name)
    if (entry.isDirectory()) return rendererSources(rel)
    return /\.(js|vue)$/.test(entry.name) ? [read(rel)] : []
  }).join('\n')
}

describe('IPC channel allow-lists', () => {
  const main = read('src/main/main.js')

  it('INVOKE_CHANNELS = the ipcMain.handle channels', () => {
    expect(unique(INVOKE_CHANNELS)).to.deep.equal(unique(matches(main, /ipcMain\.handle\('([^']+)'/g)))
  })

  it('SEND_CHANNELS = the ipcMain.on channels', () => {
    expect(unique(SEND_CHANNELS)).to.deep.equal(unique(matches(main, /ipcMain\.on\('([^']+)'/g)))
  })

  it('EVENT_CHANNELS covers every event main sends to the window', () => {
    const sent = matches(main, /(?:webContents\.send|[^.]\bsend)\('([^']+)'/g)
    expect(sent.length).to.be.above(15)
    for (const channel of sent) expect(EVENT_CHANNELS, channel).to.include(channel)
  })

  it('every channel the renderer uses is allowed', () => {
    const renderer = rendererSources()
    expect(matches(renderer, /\.invoke\('([^']+)'/g).length).to.be.above(25)
    for (const channel of matches(renderer, /\.invoke\('([^']+)'/g)) expect(INVOKE_CHANNELS, channel).to.include(channel)
    for (const channel of matches(renderer, /\bsend\('([^']+)'/g)) expect(SEND_CHANNELS, channel).to.include(channel)
    for (const channel of matches(renderer, /\.on\('([^']+)'/g)) expect(EVENT_CHANNELS, channel).to.include(channel)
    for (const channel of matches(renderer, /\['([a-z][a-z:-]+)', handle\w+\]/g)) expect(EVENT_CHANNELS, channel).to.include(channel)
  })
})
