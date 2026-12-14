import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import {
  createBoundedRequests, createWallClockDeadline, fetchJson, triggerAndVerifyStart,
  waitForHarnessReady, waitForSocketOpen,
} from './lifecycle.mjs';

const [browserName = 'chrome', portText = browserName === 'chrome' ? '9232' : '9233'] = process.argv.slice(2);
const outputName = process.argv[4] ?? 'chrome-current';
const port = Number(portText);
if (!['chrome', 'firefox'].includes(browserName) || !Number.isInteger(port)) {
  throw new Error('Usage: node capture-chrome.mjs chrome [remote-debugging-port]');
}

const deadline = createWallClockDeadline(10 * 60 * 1000, 'Chrome capture');
const discoveryEnd = Date.now() + 30000;
let target;
let diagnostic = 'harness target not listed';
while (!target && Date.now() < discoveryEnd) {
  try {
    const targets = await deadline.run(() => fetchJson(`http://127.0.0.1:${port}/json/list`), 'target discovery');
    target = targets.find(item => item.type === 'page' && item.url.includes('/harness.html'));
  } catch (error) { diagnostic = error.message; }
  if (!target && Date.now() < discoveryEnd) await deadline.sleep(250, 'target discovery');
}
if (!target) throw new Error(`No loaded extension harness page found on browser debugging port ${port}: ${diagnostic}`);
if (target.url.startsWith('chrome-error:') || target.url.startsWith('about:')) {
  throw new Error(`Harness did not load as an extension page: ${target.url}`);
}
const browserVersion = await deadline.run(
  () => fetchJson(`http://127.0.0.1:${port}/json/version`), 'browser version lookup');

const socket = new WebSocket(target.webSocketDebuggerUrl);
let requests;
try {
  await deadline.run(() => waitForSocketOpen(socket), 'DevTools connection');
  requests = createBoundedRequests({ send: message => socket.send(JSON.stringify(message)) });
  socket.addEventListener('message', event => requests.receive(JSON.parse(event.data)));
  socket.addEventListener('error', () => requests.fail(new Error('Chrome DevTools socket error.')));
  socket.addEventListener('close', () => requests.fail(new Error('Chrome DevTools socket closed.')));
  const call = (method, params = {}) => deadline.run(() => requests.request(method, params), method);
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result?.value;
  }

  await call('Runtime.enable');
  let identity = await evaluate('({title:document.title,url:location.href})');
  if (identity.url.startsWith('chrome-error:') || identity.url.startsWith('about:')) {
    await call('Page.navigate', { url: target.url });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await deadline.sleep(250, 'harness navigation');
      identity = await evaluate('({title:document.title,url:location.href})');
      if (identity.url.includes('/harness.html') && !identity.url.startsWith('chrome-error:')) break;
    }
  }
  if (!identity.url.includes('/harness.html')) throw new Error(`Unexpected browser page: ${identity.url}`);
  await waitForHarnessReady(evaluate, 'Chrome', {
    timeoutMs: 30000,
    intervalMs: 250,
  });
  await triggerAndVerifyStart(evaluate, 'Chrome');
  let report;
  while (!report) {
    await deadline.sleep(500, 'benchmark execution');
    const state = await evaluate("({status:document.querySelector('#status')?.textContent,error:document.querySelector('#output')?.textContent})");
    if (state.status === 'Complete') report = JSON.parse(await evaluate('JSON.stringify(window.bilingualDirectionCapture)'));
    else if (state.status?.startsWith('Benchmark failed')) throw new Error(state.error || state.status);
  }
  if (!identity.url.startsWith('chrome-extension://')) throw new Error(`Not an extension page: ${identity.url}`);
  report.browserVersion = browserVersion.Browser?.match(/\/([\d.]+)$/u)?.[1] ?? null;
  report.browser = 'chrome';
  report.executionContext = identity.url;
  const outputDirectory = resolve('dist/dev/bilingual-direction-benchmark-v2/captures');
  await mkdir(outputDirectory, { recursive: true });
  const reportPath = resolve(outputDirectory, `${outputName}.json`);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved Chrome extension-context capture: ${reportPath}`);
} finally {
  requests?.fail(new Error('Chrome capture is shutting down.'));
  socket.close();
}
