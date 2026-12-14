import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { acquireRunResources, createCancellation, fetchBounded, reserveOutput, runBoundedProcess, withDeadline } from './lifecycle.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../');
const addon = resolve(root, 'dist/dev/bilingual-direction-benchmark-v2/firefox');
const port = 9222;
const outputName = process.argv[2] ?? 'firefox-current';
if (!/^[a-z0-9][a-z0-9-]*$/u.test(outputName)) throw new Error('Invalid Firefox output name.');
const capturePath = resolve(root, `dist/dev/bilingual-direction-benchmark-v2/captures/${outputName}.json`);
const reportPath = resolve(root, `dist/dev/bilingual-direction-benchmark-v2/reports/${outputName}.json`);
let releaseReservation;
let profile;
const cancellation = createCancellation();
let child;
let finished = false;
let close;
let diagnostic = 'no response';
let artifactsChecked = false;
try {
  ({ releaseReservation, profile } = await acquireRunResources({
    cancellation,
    reserve: () => reserveOutput(`${capturePath}.lock`),
    checkArtifacts: async () => {
      for (const path of [capturePath, reportPath, reportPath.replace(/\.json$/u, '.md')]) {
        try {
          await access(path);
          throw new Error(`Refusing to overwrite existing benchmark artifact: ${path}`);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      artifactsChecked = true;
    },
    createProfile: () => mkdtemp(join(tmpdir(), 'bilingual-direction-firefox-')),
  }));
  try {
    await cancellation.race(() => fetchBounded(`http://127.0.0.1:${port}/status`, 1000));
    throw new Error('Port 9222 already has a listener; refusing to attach to an existing browser profile.');
  } catch (error) {
    cancellation.throwIfCancelled();
    if (error.message.includes('already has a listener')) throw error;
    if (error.name !== 'TypeError') throw error;
  }
  child = spawn('pnpm', ['exec', 'web-ext', 'run', '--target', 'firefox-desktop',
    '--source-dir', addon, '--firefox', '/usr/bin/firefox', '--firefox-profile', profile,
    '--no-reload', '--start-url', 'about:blank',
    '--args=--headless', '--args=--remote-debugging-port=9222', '--args=--remote-allow-hosts=127.0.0.1'],
  { cwd: root, stdio: 'inherit', detached: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  close = new Promise(resolveClose => {
    child.once('error', error => { finished = true; diagnostic = error.message; resolveClose(error); });
    child.once('close', code => { finished = true; resolveClose(code); });
  });
  let ready = false;
  for (let i = 0; i < 60 && !ready && !finished; i++) {
    await cancellation.race(() => delay(500, undefined, { signal: cancellation.signal }));
    try {
      const response = await cancellation.race(() => fetchBounded(`http://127.0.0.1:${port}/status`, 2000));
      // Firefox Remote Agent serves BiDi at /session; /status returns 404 in the installed Firefox build.
      ready = true;
      diagnostic = `HTTP ${response.status}`;
    } catch (error) { cancellation.throwIfCancelled(); diagnostic = error.message; /* connection refused while waiting is expected */ }
  }
  if (!ready) throw new Error(`Firefox Remote Agent did not become ready at http://127.0.0.1:${port}/status: ${diagnostic}`);
  const code = await runBoundedProcess(process.execPath,
    [resolve(root, 'scripts/dev/bilingual-direction-benchmark/capture-firefox.mjs'), String(port), outputName],
    { cwd: root, stdio: 'inherit', timeoutMs: 10 * 60 * 1000 + 15000, signal: cancellation.signal });
  if (code !== 0) throw new Error(`Firefox capture failed (${code}).`);
  const reportCode = await runBoundedProcess(process.execPath,
    [resolve(root, 'scripts/dev/bilingual-direction-benchmark/report.mjs'), 'firefox', capturePath, reportPath],
    { cwd: root, stdio: 'inherit', timeoutMs: 120000, signal: cancellation.signal });
  if (reportCode !== 0) throw new Error(`Firefox report generation failed (${reportCode}).`);
} finally {
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    try { await withDeadline(close, 5000, 'Firefox runner did not stop within 5 seconds.'); } catch { /* escalate below */ }
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group already exited */ }
    if (!finished) try { await withDeadline(close, 1000, 'Firefox runner did not close after SIGKILL.'); } catch { /* bounded cleanup */ }
  }
  if (profile) {
    try { await rm(profile, { recursive: true, force: true }); }
    catch (error) { console.error(`Could not remove temporary Firefox profile ${profile}: ${error.message}`); }
  }
  if (cancellation.signal.aborted && artifactsChecked && releaseReservation) {
    for (const path of [capturePath, reportPath, reportPath.replace(/\.json$/u, '.md')]) {
      try { await rm(path, { force: true }); }
      catch (error) { console.error(`Could not remove interrupted benchmark artifact ${path}: ${error.message}`); }
    }
  }
  try { await releaseReservation?.(); }
  finally { cancellation.dispose(); }
  cancellation.throwIfCancelled();
}
