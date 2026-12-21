import { build } from 'vite';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const outBase = resolve(root, 'dist/dev/page-translation-same-language-benchmark');

function manifestFor(browser) {
  if (browser === 'firefox') {
    return {
      manifest_version: 2,
      name: 'Page Translation Same-Language Benchmark',
      version: '1.0',
      permissions: ['storage'],
      browser_specific_settings: {
        gecko: { id: 'pt-same-language-benchmark@translate-it.invalid' },
      },
      browser_action: {
        default_title: 'Same-Language Benchmark',
        default_popup: 'harness.html',
      },
    };
  }
  return {
    manifest_version: 3,
    name: 'Page Translation Same-Language Benchmark',
    version: '1.0',
    permissions: ['storage'],
    background: { service_worker: 'background.js' },
    action: {
      default_title: 'Same-Language Benchmark',
      default_popup: 'harness.html',
    },
  };
}

for (const browser of ['chrome', 'firefox']) {
  const outDir = resolve(outBase, browser);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await build({
    root: here,
    base: './',
    logLevel: 'warn',
    resolve: {
      alias: {
        '@': resolve(root, 'src'),
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      minify: false,
      rollupOptions: {
        input: resolve(here, 'harness.html'),
      },
    },
  });

  await writeFile(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifestFor(browser), null, 2)}\n`);
  if (browser === 'chrome') {
    await copyFile(resolve(here, 'background.js'), resolve(outDir, 'background.js'));
  }
  console.log(`Built ${browser} benchmark extension: ${outDir}`);
}
