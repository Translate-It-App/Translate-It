// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import copyPdfJsAssets from '../shared/copy-pdfjs-assets.js'

const rootDir = path.resolve(import.meta.dirname, '../..')
let tempDir

afterEach(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('PDF.js asset copying', () => {
  it('ships only the image decoders and character maps', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-assets-'))

    await copyPdfJsAssets(rootDir, tempDir)

    const wasm = fs.readdirSync(path.join(tempDir, 'assets/pdfjs/wasm'))
    const cmaps = fs.readdirSync(path.join(tempDir, 'assets/pdfjs/cmaps'))

    expect(wasm.filter(name => !name.startsWith('LICENSE'))).toEqual(['jbig2.wasm', 'openjpeg.wasm'])
    expect(cmaps).toEqual(expect.arrayContaining(['90ms-RKSJ-H.bcmap', 'UniGB-UCS2-H.bcmap']))
  })
})
