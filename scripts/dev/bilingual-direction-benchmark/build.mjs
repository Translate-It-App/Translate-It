import { build } from 'vite';
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectProductionProvenance } from './provenance.mjs';
import { manifestFor, validateChromeWorker } from './manifest.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../');
const here = resolve(root, 'scripts/dev/bilingual-direction-benchmark');
const productionProvenance = await collectProductionProvenance(root);
for (const browserName of ['chrome', 'firefox']) {
  const outDir = resolve(root, `dist/dev/bilingual-direction-benchmark-v2/${browserName}`);
  await mkdir(outDir, { recursive: true });
  const firefox = browserName === 'firefox';
  if (!firefox) await copyFile(resolve(here, 'background.js'), resolve(outDir, 'background.js'));
  await writeFile(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifestFor(browserName), null, 2)}\n`);
  await build({ configFile: false, root: here, resolve: { alias: { '@': resolve(root, 'src') } },
    define: { __PRODUCTION_PROVENANCE__: JSON.stringify(productionProvenance) },
    build: { outDir, emptyOutDir: false, rollupOptions: { input: resolve(here, 'harness.html') } }, logLevel: 'warn' });
  if (!firefox) await validateChromeWorker(outDir, resolve(here, 'background.js'));
  console.log(`${browserName}: ${outDir}`);
}
