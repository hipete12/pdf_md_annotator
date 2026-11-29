/**
 * Unit tests for the renderer's path helpers
 */
import { basename, dirname, join } from '../../src/renderer/utils/paths'

describe('Renderer path helpers', () => {
  it('basename', () => {
    expect(basename('/home/me/doc.pdf')).to.equal('doc.pdf')
    expect(basename('C:\\Users\\me\\doc.pdf')).to.equal('doc.pdf')
    expect(basename('doc.pdf')).to.equal('doc.pdf')
    expect(basename('')).to.equal('')
    expect(basename(null)).to.equal('')
  })

  it('dirname', () => {
    expect(dirname('/home/me/doc.pdf')).to.equal('/home/me')
    expect(dirname('/doc.pdf')).to.equal('/')
    expect(dirname('C:\\Users\\me\\doc.pdf')).to.equal('C:\\Users\\me')
    expect(dirname('C:\\doc.pdf')).to.equal('C:\\')
    expect(dirname('doc.pdf')).to.equal('.')
  })

  it('join uses the folder\'s separator', () => {
    expect(join('/home/me', 'doc.pdf')).to.equal('/home/me/doc.pdf')
    expect(join('/', 'doc.pdf')).to.equal('/doc.pdf')
    expect(join('C:\\Users\\me', 'doc.pdf')).to.equal('C:\\Users\\me\\doc.pdf')
    expect(join('C:\\', 'doc.pdf')).to.equal('C:\\doc.pdf')
    expect(join('.', 'doc.pdf')).to.equal('doc.pdf')
  })

  it('dirname + join puts a dropped file next to the open PDF', () => {
    const target = join(dirname('/home/me/papers/main.pdf'), basename('/tmp/downloads/extra.pdf'))
    expect(target).to.equal('/home/me/papers/extra.pdf')
  })
})
