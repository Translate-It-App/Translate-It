import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { root, output } from './freeze.mjs';

const [browser, port] = process.argv.slice(2);
if (!['chrome', 'firefox'].includes(browser) || !/^\d+$/.test(port)) {
  throw new Error('Usage: node capture.mjs chrome|firefox <port>');
}
const reports = `${output}/reports`;
mkdirSync(reports, { recursive: true });
// Both historical clients write relative to cwd. Never run them from the repository root here.
const cwd = mkdtempSync(`${output}/capture-`);
const client = browser === 'chrome' ? 'capture-report.mjs' : 'capture-firefox-report.mjs';
const args = browser === 'chrome' ? [browser, port] : [port];
try {
  execFileSync(process.execPath, [`${root}scripts/dev/bilingual-direction-benchmark/${client}`, ...args],
    { cwd, stdio: 'inherit' });
  renameSync(`${cwd}/dist/dev/bilingual-direction-benchmark/reports/${browser}.json`, `${reports}/${browser}.json`);
  console.log(`Saved safety capture: ${reports}/${browser}.json`);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
