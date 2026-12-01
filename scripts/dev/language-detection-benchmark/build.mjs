import { build } from 'vite';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseDirtySourceFiles } from './gitStatus.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../');
const here = resolve(root, 'scripts/dev/language-detection-benchmark');
const outputRoot = resolve(root, 'dist/dev/language-detection-benchmark');
const sourceFiles = [
  'src/shared/services/LanguageDetectionService.js',
  'src/shared/config/languageConstants.js',
  'src/shared/config/config.js',
  'src/shared/utils/text/textAnalysis.js',
];
const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirtySourceFiles = parseDirtySourceFiles(execFileSync('git', ['status', '--porcelain', '--', ...sourceFiles], {
  cwd: root, encoding: 'utf8',
}));
const sourceHash = createHash('sha256');
for (const file of sourceFiles) {
  sourceHash.update(file);
  sourceHash.update(await readFile(resolve(root, file)));
}
const sourceMetadata = {
  revision: sourceRevision,
  sourceHash: sourceHash.digest('hex'),
  dirtySourceFiles,
  productionSourceClean: dirtySourceFiles.length === 0,
  files: sourceFiles,
};

async function buildHarness(browserName) {
  const outDir = resolve(outputRoot, browserName);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const firefox = browserName === 'firefox';
  const manifest = firefox ? {
    manifest_version: 2,
    name: 'Translate It language detection benchmark',
    version: '1.0',
    permissions: ['storage'],
    browser_specific_settings: { gecko: { id: 'language-benchmark@translate-it.invalid', strict_min_version: '120.0' } },
    browser_action: { default_title: 'Language benchmark', default_popup: 'harness.html' },
  } : {
    manifest_version: 3,
    name: 'Translate It language detection benchmark',
    version: '1.0',
    permissions: ['storage'],
    action: { default_title: 'Language benchmark', default_popup: 'harness.html' },
  };
  await writeFile(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await build({
    configFile: false,
    root: here,
    define: {
      __BROWSER__: JSON.stringify(browserName),
      __BUILD_YEAR__: '2026',
      __SOURCE_METADATA__: JSON.stringify(sourceMetadata),
      __IS_PRODUCTION__: 'false',
      __IS_DEVELOPMENT__: 'true',
      __VUE_OPTIONS_API__: 'false',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      'process.env.BROWSER': JSON.stringify(browserName),
      'process.env.NODE_ENV': '"production"',
    },
    resolve: { alias: { '@': resolve(root, 'src') } },
    build: {
      outDir,
      emptyOutDir: false,
      rollupOptions: { input: resolve(here, 'harness.html') },
    },
    logLevel: 'warn',
  });
  return outDir;
}

for (const browserName of ['chrome', 'firefox']) {
  console.log(`${browserName}: ${await buildHarness(browserName)}`);
}
