import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, resolve } from 'node:path';

export const manifestFor = browser => browser === 'firefox' ? {
  manifest_version: 2, name: 'Bilingual benchmark', version: '1.0',
  permissions: ['storage'], browser_specific_settings: { gecko: { id: 'bilingual-benchmark@translate-it.invalid' } },
  browser_action: { default_title: 'Benchmark', default_popup: 'harness.html' },
} : {
  manifest_version: 3, name: 'Bilingual benchmark', version: '1.0',
  permissions: ['storage'], background: { service_worker: 'background.js' },
  action: { default_title: 'Benchmark', default_popup: 'harness.html' },
};

export function findChromeWorker(targets, extensionId) {
  return targets.find(target => target.type === 'service_worker'
    && target.url === `chrome-extension://${extensionId}/background.js`);
}

export async function validateChromeWorker(outDir, sourceWorker) {
  const manifest = JSON.parse(await readFile(resolve(outDir, 'manifest.json'), 'utf8'));
  const worker = manifest.background?.service_worker;
  if (manifest.manifest_version !== 3 || !worker || isAbsolute(worker) || basename(worker) !== worker) {
    throw new Error('Chrome benchmark manifest must reference a bundled MV3 service worker.');
  }
  const [actual, expected] = await Promise.all([
    readFile(resolve(outDir, worker)), readFile(sourceWorker),
  ]);
  if (!actual.equals(expected)) throw new Error(`Chrome service worker mismatch: ${worker}`);
  return worker;
}
