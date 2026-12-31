import path from 'node:path'
import fs from 'fs-extra'

// Files PDF.js loads on demand: decoders for JPEG 2000, JBIG2 and fax images,
// and character maps for Chinese, Japanese and Korean fonts. Left out are the
// JavaScript fallbacks, the scripting engine and the color engine, which the
// viewer does not use.
function isViewerAsset(source) {
  return !/\.js$|quickjs|qcms/i.test(path.basename(source))
}

export default async function copyPdfJsAssets(rootDir, outDir) {
  for (const directory of ['wasm', 'cmaps']) {
    await fs.copy(
      path.resolve(rootDir, 'node_modules/pdfjs-dist', directory),
      path.resolve(outDir, 'assets/pdfjs', directory),
      { filter: isViewerAsset }
    )
  }
}
