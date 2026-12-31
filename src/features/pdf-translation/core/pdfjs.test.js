import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }))

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { getURL: (path) => `chrome-extension://test-id/${path}` } }
}))

vi.mock('pdfjs-dist', () => ({
  AnnotationType: {},
  VerbosityLevel: { ERRORS: 0, WARNINGS: 1, INFOS: 5 },
  GlobalWorkerOptions: {},
  getDocument
}))

vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: 'pdf.worker.mjs' }))

import { loadPdfDocumentFromBuffer } from './pdfjs.js'

describe('loadPdfDocumentFromBuffer', () => {
  beforeEach(() => {
    getDocument.mockReset()
    URL.createObjectURL = vi.fn(() => 'blob:pdf')
  })

  it('points PDF.js to the bundled image decoders and character maps', async () => {
    getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 1 }) })

    await loadPdfDocumentFromBuffer({ buffer: new ArrayBuffer(8) })

    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({
      wasmUrl: 'chrome-extension://test-id/assets/pdfjs/wasm/',
      cMapUrl: 'chrome-extension://test-id/assets/pdfjs/cmaps/'
    }))
  })
})
