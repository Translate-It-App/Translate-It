import { spawn, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { findChromeWorker } from './manifest.mjs';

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
for (const path of [capturePath, reportPath, reportPath.replace(/\.json$/u, '.md')]) {
  try {
    await access(path);
    throw new Error(`Refusing to overwrite existing benchmark artifact: ${path}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const profile = await mkdtemp('/tmp/opencode/bilingual-direction-chrome-');
let child;
let finished = false;
let close;
let socket;
let diagnostic = 'DevToolsActivePort not created';
let pipeBuffer = Buffer.alloc(0);
let pipeRequestId = 0;
const pipeRequests = new Map();
try {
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
  pipeReader.on('data', chunk => {
    pipeBuffer = Buffer.concat([pipeBuffer, chunk]);
    let separator;
    while ((separator = pipeBuffer.indexOf(0)) !== -1) {
      const raw = pipeBuffer.subarray(0, separator).toString('utf8');
      pipeBuffer = pipeBuffer.subarray(separator + 1);
      if (!raw) continue;
      const message = JSON.parse(raw);
      const request = pipeRequests.get(message.id);
      if (request) {
        pipeRequests.delete(message.id);
        message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
      }
    }
  });
  const failPipeRequests = () => {
    for (const request of pipeRequests.values()) request.reject(new Error('Chrome debugging pipe closed.'));
    pipeRequests.clear();
  };
  pipeReader.on('error', failPipeRequests);
  pipeReader.on('close', failPipeRequests);
  function pipeCall(method, params) {
    const id = ++pipeRequestId;
    const response = new Promise((resolveResponse, rejectResponse) => {
      pipeRequests.set(id, { resolve: resolveResponse, reject: rejectResponse });
    });
    child.stdio[3].write(`${JSON.stringify({ id, method, params })}\0`);
    return response;
  }
  const loadTimeout = new AbortController();
  let loadedExtension;
  try {
    loadedExtension = await Promise.race([
      pipeCall('Extensions.loadUnpacked', { path: addon }),
      delay(30000, undefined, { signal: loadTimeout.signal })
        .then(() => { throw new Error('Chrome did not answer Extensions.loadUnpacked within 30 seconds.'); }),
    ]);
  } finally { loadTimeout.abort(); }
  if (!/^[a-p]{32}$/u.test(loadedExtension.id)) {
    throw new Error('Chrome returned an invalid unpacked extension ID.');
  }
  const extensionUrl = `chrome-extension://${loadedExtension.id}/`;
  const activePortFile = resolve(profile, 'DevToolsActivePort');
  let port;
  for (let attempt = 0; attempt < 60 && !port && !finished; attempt++) {
    await delay(500);
    try { [port] = (await readFile(activePortFile, 'utf8')).split('\n'); }
    catch (error) { diagnostic = error.message; }
  }
  if (!port) throw new Error(`Chrome remote debugging endpoint did not start: ${diagnostic}`);
  const endpoint = `http://127.0.0.1:${port}`;
  let worker;
  for (let attempt = 0; attempt < 60 && !worker && !finished; attempt++) {
    await delay(500);
    try {
      const targetsResponse = await fetch(`${endpoint}/json/list`);
      if (!targetsResponse.ok) continue;
      const targets = await targetsResponse.json();
      worker = findChromeWorker(targets, loadedExtension.id);
    } catch (error) { diagnostic = error.message; }
  }
  if (!worker) throw new Error(`Loaded benchmark extension worker not found in Chrome targets: ${diagnostic}`);

  // Open the page from the extension worker; browser-level Target.createTarget can yield chrome-error://webdata.
  socket = new WebSocket(worker.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  const tabId = await new Promise((resolveId, rejectId) => {
    const id = 1;
    const onMessage = event => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      socket.removeEventListener('message', onMessage);
      if (message.error) rejectId(new Error(message.error.message));
      else if (message.result.exceptionDetails) rejectId(new Error(message.result.exceptionDetails.text));
      else resolveId(message.result.result.value);
    };
    socket.addEventListener('message', onMessage);
    socket.send(JSON.stringify({
      id, method: 'Runtime.evaluate', params: {
        expression: "chrome.tabs.create({url:chrome.runtime.getURL('harness.html')}).then(tab=>tab.id)",
        awaitPromise: true, returnByValue: true,
      },
    }));
  });
  if (!Number.isInteger(tabId)) throw new Error('Chrome extension worker did not open the harness tab.');
  socket.close();
  socket = null;
  const harnessUrl = `${extensionUrl}harness.html`;
  let harnessReady = false;
  for (let attempt = 0; attempt < 60 && !harnessReady && !finished; attempt++) {
    await delay(250);
    const response = await fetch(`${endpoint}/json/list`);
    if (!response.ok) continue;
    const page = (await response.json()).find(target => target.type === 'page' && target.url === harnessUrl);
    if (!page) continue;
    socket = new WebSocket(page.webSocketDebuggerUrl);
    try {
      await new Promise((resolveOpen, rejectOpen) => {
        socket.addEventListener('open', resolveOpen, { once: true });
        socket.addEventListener('error', rejectOpen, { once: true });
      });
      const identity = await new Promise((resolveIdentity, rejectIdentity) => {
        const id = 1;
        const onMessage = event => {
          const message = JSON.parse(event.data);
          if (message.id !== id) return;
          socket.removeEventListener('message', onMessage);
          if (message.error) rejectIdentity(new Error(message.error.message));
          else if (message.result.exceptionDetails) rejectIdentity(new Error(message.result.exceptionDetails.text));
          else resolveIdentity(message.result.result.value);
        };
        socket.addEventListener('message', onMessage);
        socket.send(JSON.stringify({
          id, method: 'Runtime.evaluate',
          params: { expression: 'location.href', returnByValue: true },
        }));
      });
      harnessReady = identity === harnessUrl;
    } catch (error) { diagnostic = error.message; }
    finally { socket.close(); socket = null; }
  }
  if (!harnessReady) throw new Error(`Chrome extension harness page did not become ready: ${diagnostic}`);
  const capture = spawn(process.execPath, [
    resolve(root, 'scripts/dev/bilingual-direction-benchmark/capture-chrome.mjs'),
    'chrome', String(port), outputName,
  ], { cwd: root, stdio: 'inherit' });
  const captureCode = await new Promise((resolveCode, reject) => {
    capture.once('error', reject);
    capture.once('close', resolveCode);
  });
  if (captureCode !== 0) throw new Error(`Chrome capture failed (${captureCode}).`);
  const report = spawn(process.execPath, [
    resolve(root, 'scripts/dev/bilingual-direction-benchmark/report.mjs'), 'chrome',
    capturePath, reportPath,
  ], { cwd: root, stdio: 'inherit' });
  const reportCode = await new Promise((resolveCode, reject) => {
    report.once('error', reject);
    report.once('close', resolveCode);
  });
  if (reportCode !== 0) throw new Error(`Chrome report failed (${reportCode}).`);
} finally {
  socket?.close();
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    await Promise.race([close, delay(5000)]);
    if (!finished) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } }
  }
  await rm(profile, { recursive: true, force: true });
}
