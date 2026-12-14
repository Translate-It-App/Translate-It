import { spawn, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { findChromeWorker } from './manifest.mjs';
import { acquireRunResources, createBoundedRequests, createCancellation, fetchJson, reserveOutput, runBoundedProcess, waitForSocketOpen, withDeadline } from './lifecycle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../');
const addon = resolve(root, 'dist/dev/bilingual-direction-benchmark-v2/chrome');
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const requestedBinary = args[0] ?? process.env.CHROME_BIN;
const outputName = args[1] ?? 'chrome-current';
if (!/^[a-z0-9][a-z0-9-]*$/u.test(outputName)) throw new Error('Invalid Chrome output name.');
const candidates = requestedBinary ? [requestedBinary]
  : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const binary = candidates.map(candidate => {
  if (candidate.includes('/')) return candidate;
  const found = spawnSync('which', [candidate], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.trim() : null;
}).find(Boolean);
if (!binary) throw new Error('Chrome/Chromium not found; pass its path or set CHROME_BIN.');
await access(binary, constants.X_OK);

const capturePath = resolve(root, `dist/dev/bilingual-direction-benchmark-v2/captures/${outputName}.json`);
const reportPath = resolve(root, `dist/dev/bilingual-direction-benchmark-v2/reports/${outputName}.json`);
let releaseReservation;
let profile;
let artifactsChecked = false;
const cancellation = createCancellation();
let child;
let finished = false;
let close;
let socket;
let diagnostic = 'DevToolsActivePort not created';
let pipeBuffer = Buffer.alloc(0);
let pipeRequests;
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
    createProfile: () => mkdtemp(join(tmpdir(), 'bilingual-direction-chrome-')),
  }));
  child = spawn(binary, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging', '--remote-debugging-pipe',
    '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`,
    'about:blank',
  ], { cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], detached: true });
  close = new Promise(resolveClose => {
    child.once('error', error => { finished = true; diagnostic = error.message; resolveClose(null); });
    child.once('close', code => { finished = true; resolveClose(code); });
  });
  const pipeReader = child.stdio[4];
  pipeRequests = createBoundedRequests({
    send: message => child.stdio[3].write(`${JSON.stringify(message)}\0`),
    timeoutMs: 30000,
  });
  pipeReader.on('data', chunk => {
    pipeBuffer = Buffer.concat([pipeBuffer, chunk]);
    let separator;
    while ((separator = pipeBuffer.indexOf(0)) !== -1) {
      const raw = pipeBuffer.subarray(0, separator).toString('utf8');
      pipeBuffer = pipeBuffer.subarray(separator + 1);
      if (!raw) continue;
      const message = JSON.parse(raw);
      pipeRequests.receive(message);
    }
  });
  const failPipeRequests = () => {
    pipeRequests.fail(new Error('Chrome debugging pipe closed.'));
  };
  pipeReader.on('error', failPipeRequests);
  pipeReader.on('close', failPipeRequests);
  child.stdio[3].on('error', failPipeRequests);
  const pipeCall = (method, params) => pipeRequests.request(method, params);
  const loadedExtension = await cancellation.race(() => pipeCall('Extensions.loadUnpacked', { path: addon }));
  if (!/^[a-p]{32}$/u.test(loadedExtension.id)) {
    throw new Error('Chrome returned an invalid unpacked extension ID.');
  }
  const activePortFile = resolve(profile, 'DevToolsActivePort');
  let port;
  for (let attempt = 0; attempt < 60 && !port && !finished; attempt++) {
    await cancellation.race(() => delay(500, undefined, { signal: cancellation.signal }));
    try { [port] = (await readFile(activePortFile, 'utf8')).split('\n'); }
    catch (error) { cancellation.throwIfCancelled(); diagnostic = error.message; }
  }
  if (!port) throw new Error(`Chrome remote debugging endpoint did not start: ${diagnostic}`);
  const endpoint = `http://127.0.0.1:${port}`;
  let worker;
  for (let attempt = 0; attempt < 60 && !worker && !finished; attempt++) {
    await cancellation.race(() => delay(500, undefined, { signal: cancellation.signal }));
    try {
      const targets = await cancellation.race(() => fetchJson(`${endpoint}/json/list`));
      worker = findChromeWorker(targets, loadedExtension.id);
    } catch (error) { cancellation.throwIfCancelled(); diagnostic = error.message; }
  }
  if (!worker) throw new Error(`Loaded benchmark extension worker not found in Chrome targets: ${diagnostic}`);

  // Open the page from the extension worker; browser-level Target.createTarget can yield chrome-error://webdata.
  socket = new WebSocket(worker.webSocketDebuggerUrl);
  await cancellation.race(() => waitForSocketOpen(socket));
  const workerRequests = createBoundedRequests({ send: message => socket.send(JSON.stringify(message)) });
  socket.addEventListener('message', event => workerRequests.receive(JSON.parse(event.data)));
  socket.addEventListener('error', () => workerRequests.fail(new Error('Chrome worker socket error.')));
  socket.addEventListener('close', () => workerRequests.fail(new Error('Chrome worker socket closed.')));
  const tabResult = await cancellation.race(() => workerRequests.request('Runtime.evaluate', {
    expression: "chrome.tabs.create({url:chrome.runtime.getURL('harness.html')}).then(tab=>tab.id)",
    awaitPromise: true, returnByValue: true,
  }));
  if (tabResult.exceptionDetails) throw new Error(tabResult.exceptionDetails.text);
  const tabId = tabResult.result.value;
  if (!Number.isInteger(tabId)) throw new Error('Chrome extension worker did not open the harness tab.');
  socket.close();
  socket = null;
  // Capture owns harness discovery and marker-based readiness; this runner only opens the page.
  const captureCode = await runBoundedProcess(process.execPath, [
    resolve(root, 'scripts/dev/bilingual-direction-benchmark/capture-chrome.mjs'),
    'chrome', String(port), outputName,
  ], { cwd: root, stdio: 'inherit', timeoutMs: 10 * 60 * 1000 + 15000, signal: cancellation.signal });
  if (captureCode !== 0) throw new Error(`Chrome capture failed (${captureCode}).`);
  const reportCode = await runBoundedProcess(process.execPath, [
    resolve(root, 'scripts/dev/bilingual-direction-benchmark/report.mjs'), 'chrome',
    capturePath, reportPath,
  ], { cwd: root, stdio: 'inherit', timeoutMs: 120000, signal: cancellation.signal });
  if (reportCode !== 0) throw new Error(`Chrome report failed (${reportCode}).`);
} finally {
  pipeRequests?.fail(new Error('Chrome runner is shutting down.'));
  socket?.close();
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    try { await withDeadline(close, 5000, 'Chrome did not stop within 5 seconds.'); } catch { /* escalate below */ }
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group already exited */ }
    if (!finished) try { await withDeadline(close, 1000, 'Chrome did not close after SIGKILL.'); } catch { /* bounded cleanup */ }
  }
  if (profile) {
    try { await rm(profile, { recursive: true, force: true }); }
    catch (error) { console.error(`Could not remove temporary Chrome profile ${profile}: ${error.message}`); }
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
