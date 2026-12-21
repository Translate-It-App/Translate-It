import { spawn, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  createBoundedRequests,
  createWallClockDeadline,
  fetchJson,
  waitForSocketOpen,
  withDeadline,
} from '../../bilingual-direction-benchmark/lifecycle.mjs';
import { renderMarkdownReport, scoreCapture } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const addon = resolve(root, 'dist/dev/page-translation-same-language-benchmark/chrome');
const outDir = resolve(process.argv[3] || '/tmp/opencode/pt-same-language-benchmark');
const outputName = process.argv[2] || 'chrome-current';
if (!/^[a-z0-9][a-z0-9-]*$/u.test(outputName)) throw new Error('Invalid Chrome output name.');

const candidates = [process.env.CHROME_BIN, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
const binary = candidates.map(c => {
  if (c.includes('/')) return c;
  const found = spawnSync('which', [c], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.trim() : null;
}).find(Boolean);
if (!binary) throw new Error('Chrome/Chromium not found; set CHROME_BIN.');
await access(binary, constants.X_OK);

let profile;
let child;
let finished = false;
let close;
let workerSocket;
let pageSocket;
let pipeRequests;
let pipeBuffer = Buffer.alloc(0);

try {
  profile = await mkdtemp(join(tmpdir(), 'pt-same-lang-chrome-'));
  child = spawn(binary, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging', '--remote-debugging-pipe',
    '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`,
    'about:blank',
  ], { cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], detached: true });
  close = new Promise(resolveClose => {
    child.once('error', () => { finished = true; resolveClose(null); });
    child.once('close', code => { finished = true; resolveClose(code); });
  });

  pipeRequests = createBoundedRequests({
    send: msg => child.stdio[3].write(`${JSON.stringify(msg)}\0`),
    timeoutMs: 30000,
  });
  child.stdio[4].on('data', chunk => {
    pipeBuffer = Buffer.concat([pipeBuffer, chunk]);
    let sep;
    while ((sep = pipeBuffer.indexOf(0)) !== -1) {
      const raw = pipeBuffer.subarray(0, sep).toString('utf8');
      pipeBuffer = pipeBuffer.subarray(sep + 1);
      if (raw) pipeRequests.receive(JSON.parse(raw));
    }
  });
  const failPipe = () => pipeRequests.fail(new Error('Chrome debugging pipe closed.'));
  child.stdio[4].on('error', failPipe);
  child.stdio[4].on('close', failPipe);
  child.stdio[3].on('error', failPipe);

  const loaded = await pipeRequests.request('Extensions.loadUnpacked', { path: addon });
  if (!/^[a-p]{32}$/u.test(loaded.id)) throw new Error('Invalid Chrome extension ID.');

  const activePortFile = resolve(profile, 'DevToolsActivePort');
  let port;
  for (let i = 0; i < 60 && !port && !finished; i++) {
    await delay(500);
    try { [port] = (await readFile(activePortFile, 'utf8')).split('\n'); } catch { /* waiting */ }
  }
  if (!port) throw new Error('Chrome DevToolsActivePort did not appear.');
  const endpoint = `http://127.0.0.1:${port}`;
  const versionInfo = await fetchJson(`${endpoint}/json/version`);

  let worker;
  for (let i = 0; i < 60 && !worker && !finished; i++) {
    await delay(500);
    try {
      const targets = await fetchJson(`${endpoint}/json/list`);
      worker = targets.find(t => t.type === 'service_worker'
        && t.url === `chrome-extension://${loaded.id}/background.js`);
    } catch { /* waiting */ }
  }
  if (!worker) throw new Error('Extension service worker not found in Chrome targets.');

  workerSocket = new WebSocket(worker.webSocketDebuggerUrl);
  await waitForSocketOpen(workerSocket);
  const workerReq = createBoundedRequests({ send: m => workerSocket.send(JSON.stringify(m)) });
  workerSocket.addEventListener('message', e => workerReq.receive(JSON.parse(e.data)));
  await workerReq.request('Runtime.evaluate', {
    expression: "chrome.tabs.create({url:chrome.runtime.getURL('harness.html')}).then(t=>t.id)",
    awaitPromise: true,
    returnByValue: true,
  });
  workerSocket.close();
  workerSocket = null;

  let pageTarget;
  const deadline = createWallClockDeadline(120000, 'Chrome benchmark');
  for (let i = 0; i < 60 && !pageTarget; i++) {
    await deadline.sleep(250, 'find harness tab');
    const targets = await fetchJson(`${endpoint}/json/list`);
    pageTarget = targets.find(t => t.type === 'page'
      && t.url === `chrome-extension://${loaded.id}/harness.html`);
  }
  if (!pageTarget) throw new Error('Harness page tab not found.');

  pageSocket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await waitForSocketOpen(pageSocket);
  const pageReq = createBoundedRequests({ send: m => pageSocket.send(JSON.stringify(m)), timeoutMs: 60000 });
  pageSocket.addEventListener('message', e => pageReq.receive(JSON.parse(e.data)));
  const evalPage = async (expression) => {
    const res = await pageReq.request('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result?.value;
  };

  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await evalPage('window.sameLanguageReady === true') === true;
    if (!ready) await deadline.sleep(200, 'wait for harness ready');
  }
  if (!ready) throw new Error('Chrome harness did not become ready.');

  const status = await evalPage("document.querySelector('#run')?.click(); document.querySelector('#status')?.textContent");
  if (status !== 'Running') throw new Error(`Chrome benchmark did not start (status: ${status}).`);

  let capture;
  while (!capture) {
    await deadline.sleep(300, 'benchmark run');
    const state = JSON.parse(await evalPage(
      "JSON.stringify({status:document.querySelector('#status')?.textContent,output:document.querySelector('#output')?.textContent})",
    ));
    if (state.status === 'Complete') {
      capture = JSON.parse(await evalPage('JSON.stringify(window.sameLanguageCapture)'));
    } else if (state.status?.startsWith('Benchmark failed')) {
      throw new Error(state.output || state.status);
    }
  }

  capture.browser = 'chrome';
  capture.browserVersion = versionInfo?.Browser ?? null;
  await mkdir(outDir, { recursive: true });
  const capturePath = resolve(outDir, `${outputName}.capture.json`);
  const reportPath = resolve(outDir, `${outputName}.report.json`);
  const report = scoreCapture(capture);
  await writeFile(capturePath, `${JSON.stringify(capture, null, 2)}\n`);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(reportPath.replace(/\.json$/u, '.md'), renderMarkdownReport(report));
  if (!report.runValidity?.valid) {
    throw new Error(`Chrome benchmark run invalidated: ${(report.runValidity?.invalidReasons || []).join('; ')}`);
  }
  console.log(`Chrome benchmark complete: ${reportPath}`);
} finally {
  pipeRequests?.fail(new Error('shutting down'));
  workerSocket?.close();
  pageSocket?.close();
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* exited */ }
    try { await withDeadline(close, 5000, 'Chrome stop timeout'); } catch { /* escalate */ }
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
  }
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
