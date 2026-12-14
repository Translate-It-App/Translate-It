import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';

const [browserName = 'chrome', portText = browserName === 'chrome' ? '9232' : '9233'] = process.argv.slice(2);
const outputName = process.argv[4] ?? 'chrome-current';
const port = Number(portText);
if (!['chrome', 'firefox'].includes(browserName) || !Number.isInteger(port)) {
  throw new Error('Usage: node capture-chrome.mjs chrome [remote-debugging-port]');
}

const targetResponse = await fetch(`http://127.0.0.1:${port}/json/list`);
if (!targetResponse.ok) throw new Error(`Cannot read browser debugging targets on port ${port}: HTTP ${targetResponse.status}`);
const targets = await targetResponse.json();
const versionResponse = await fetch(`http://127.0.0.1:${port}/json/version`);
if (!versionResponse.ok) throw new Error(`Cannot read browser version on port ${port}: HTTP ${versionResponse.status}`);
const browserVersion = await versionResponse.json();
const target = targets.find((item) => item.type === 'page' && item.url.includes('/harness.html'));
if (!target) throw new Error(`No loaded extension harness page found on browser debugging port ${port}.`);
if (target.url.startsWith('chrome-error:') || target.url.startsWith('about:')) {
  throw new Error(`Harness did not load as an extension page: ${target.url}`);
}

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolveOpen, rejectOpen) => {
  socket.addEventListener('open', resolveOpen, { once: true });
  socket.addEventListener('error', rejectOpen, { once: true });
});
let nextId = 0;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
function call(method, params = {}) {
  return new Promise((resolveCall, rejectCall) => {
    const id = ++nextId;
    pending.set(id, (message) => message.error ? rejectCall(new Error(message.error.message)) : resolveCall(message.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result?.value;
}

try {
  await call('Runtime.enable');
  let identity = await evaluate('({title:document.title,url:location.href})');
  if (identity.url.startsWith('chrome-error:') || identity.url.startsWith('about:')) {
    await call('Page.navigate', { url: target.url });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
      identity = await evaluate('({title:document.title,url:location.href})');
      if (identity.url.includes('/harness.html') && !identity.url.startsWith('chrome-error:')) break;
    }
  }
  if (!identity.url.includes('/harness.html')) throw new Error(`Unexpected browser page: ${identity.url}`);
  await evaluate("document.querySelector('#run')?.click(); 'started'");
  let report;
  for (let attempt = 0; attempt < 1200; attempt += 1) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    const state = await evaluate("({status:document.querySelector('#status')?.textContent,error:document.querySelector('#output')?.textContent})");
    if (state.status === 'Complete') {
      report = JSON.parse(await evaluate('JSON.stringify(window.bilingualDirectionCapture)'));
      break;
    }
    if (state.status?.startsWith('Benchmark failed:')) throw new Error(state.error || state.status);
  }
  if (!report) throw new Error('Benchmark did not finish within 10 minutes.');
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
  socket.close();
}
