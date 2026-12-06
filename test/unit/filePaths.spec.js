/**
 * Unit tests for the main process's checks on paths that arrive over IPC
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
const { PathError, checkPdfPath, checkChatPath, checkOpenablePath, createPathScope, siblingPath } = require('../../src/main/filePaths')

describe('IPC file path checks', () => {
  let dir
  let pdf

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annotator-paths-'))
    pdf = path.join(dir, 'Paper.PDF')
    fs.writeFileSync(pdf, '%PDF-1.4\n')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const refused = (fn, pattern) => {
    expect(fn).to.throw(PathError, pattern)
  }

  describe('checkPdfPath', () => {
    it('accepts absolute .pdf paths in any letter case and normalizes them', () => {
      expect(checkPdfPath(pdf)).to.equal(pdf)
      expect(checkPdfPath(path.join(dir, 'sub', '..', 'Paper.PDF'))).to.equal(pdf)
      expect(checkPdfPath(path.join(dir, 'new.pdf'))).to.equal(path.join(dir, 'new.pdf'))
    })

    it('refuses other extensions, relative paths and non-strings', () => {
      refused(() => checkPdfPath(path.join(dir, 'notes.txt')), /Not a \.pdf file/)
      refused(() => checkPdfPath(path.join(dir, 'Paper.pdfmark')), /Not a \.pdf file/)
      refused(() => checkPdfPath(path.join(dir, 'pdf')), /Not a \.pdf file/)
      refused(() => checkPdfPath('Paper.pdf'), /must be absolute/)
      refused(() => checkPdfPath(''), /No PDF path/)
      refused(() => checkPdfPath(undefined), /No PDF path/)
      refused(() => checkPdfPath({ path: pdf }), /No PDF path/)
      refused(() => checkPdfPath(`${dir}/a\0.pdf`), /Invalid/)
    })

    it('mustExist requires an existing regular file', () => {
      expect(checkPdfPath(pdf, { mustExist: true })).to.equal(pdf)
      refused(() => checkPdfPath(path.join(dir, 'missing.pdf'), { mustExist: true }), /does not exist/)
      fs.mkdirSync(path.join(dir, 'folder.pdf'))
      refused(() => checkPdfPath(path.join(dir, 'folder.pdf'), { mustExist: true }), /Not a file/)
    })

    it('refuses symlinks whose real target does not have an allowed extension', () => {
      const secret = path.join(dir, 'secret.txt')
      const link = path.join(dir, 'fake.pdf')
      fs.writeFileSync(secret, 'top-secret')
      fs.symlinkSync(secret, link)
      refused(() => checkPdfPath(link, { mustExist: true }), /Symlink target/)
      refused(() => checkPdfPath(link), /Symlink target/)
    })

    it('errors carry a code for IPC replies', () => {
      try {
        checkPdfPath('relative.pdf')
      } catch (err) {
        expect(err.code).to.equal('invalid_path')
      }
    })
  })

  it('checkChatPath accepts only .chat files', () => {
    expect(checkChatPath(path.join(dir, 'untitled1.chat'))).to.equal(path.join(dir, 'untitled1.chat'))
    refused(() => checkChatPath(pdf), /Not a \.chat file/)
    refused(() => checkChatPath(path.join(dir, 'untitled1.qmd')), /Not a \.chat file/)
  })

  it('checkOpenablePath accepts PDFs and chats', () => {
    const chat = path.join(dir, 'a.chat')
    fs.writeFileSync(chat, '{}')
    expect(checkOpenablePath(pdf, { mustExist: true })).to.equal(pdf)
    expect(checkOpenablePath(chat, { mustExist: true })).to.equal(chat)
    refused(() => checkOpenablePath(path.join(dir, 'a.txt')), /Not a \.pdf or \.chat file/)
  })

  describe('siblingPath', () => {
    it('swaps the .pdf extension', () => {
      expect(siblingPath('/a/b/Paper.pdf', '.pdfmark')).to.equal('/a/b/Paper.pdfmark')
      expect(siblingPath('/a/b/Paper.PDF', '.pdfchat')).to.equal('/a/b/Paper.pdfchat')
      expect(siblingPath('/a/b.pdf/c.pdf', '.pdfmark')).to.equal('/a/b.pdf/c.pdfmark')
    })

    it('refuses paths that are not PDFs instead of returning them unchanged', () => {
      // A regex replace would return the input, and commit-pdfmark would
      // then rename "<path>.tmp" over the original file
      refused(() => siblingPath('/a/b/notes.txt', '.pdfmark'), /Not a \.pdf file/)
      refused(() => siblingPath('/a/b/notes', '.pdfmark'), /Not a \.pdf file/)
    })
  })

  describe('createPathScope', () => {
    it('allows only explicitly authorized files, directories, or same-dir siblings when permitted', () => {
      const scope = createPathScope()
      const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annotator-other-'))
      try {
        const otherPdf = path.join(otherDir, 'other.pdf')
        const siblingPdf = path.join(dir, 'part2.pdf')
        fs.writeFileSync(otherPdf, '%PDF-1.4\n')
        fs.writeFileSync(siblingPdf, '%PDF-1.4\n')

        expect(scope.isAuthorized(pdf)).to.equal(false)
        refused(() => scope.requireAuthorized(pdf), /not authorized/)

        scope.authorizeFile(pdf)
        expect(scope.isAuthorized(pdf)).to.equal(true)
        expect(scope.isAuthorized(otherPdf)).to.equal(false)
        expect(scope.isAuthorized(siblingPdf)).to.equal(false)
        expect(scope.isAuthorized(siblingPdf, { allowSameDirOf: [pdf] })).to.equal(true)
        expect(scope.isAuthorized(otherPdf, { allowSameDirOf: [pdf] })).to.equal(false)

        scope.authorizeDir(otherDir)
        expect(scope.isAuthorized(otherPdf)).to.equal(true)
      } finally {
        fs.rmSync(otherDir, { recursive: true, force: true })
      }
    })
  })
})
