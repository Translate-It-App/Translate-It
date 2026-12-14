import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import {
  createBoundedRequests, createWallClockDeadline, triggerAndVerifyStart,
  waitForHarnessReady, waitForSocketOpen,
} from './lifecycle.mjs';

const port = Number(process.argv[2] ?? 9222);
const outputName = process.argv[3] ?? 'firefox-current';
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Usage: node capture-firefox-report.mjs [Firefox Remote Agent port]');
}

const deadline = createWallClockDeadline(10 * 60 * 1000, 'Firefox capture');
const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
let requests;
let browsingContext;
try {
  await deadline.run(() => waitForSocketOpen(socket), 'BiDi connection');
  requests = createBoundedRequests({ send: message => socket.send(JSON.stringify(message)) });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    requests.receive(message.type === 'error'
      ? { ...message, error: { message: `${message.error}: ${message.message}` } }
      : message);
  });
  socket.addEventListener('error', () => requests.fail(new Error('Firefox BiDi socket error.')));
  socket.addEventListener('close', () => requests.fail(new Error('Firefox BiDi socket closed.')));
  const rawCall = (method, params = {}) => requests.request(method, params);
  const call = (method, params = {}) => deadline.run(() => rawCall(method, params), method);
  async function evaluate(context, expression) {
    const response = await call('script.evaluate', {
      expression, target: { context }, awaitPromise: true, resultOwnership: 'none',
    });
    if (response.type === 'exception') {
      throw new Error(response.exceptionDetails?.text ?? 'Firefox script evaluation failed.');
    }
    return response.result?.value;
  }

  const session = await call('session.new', { capabilities: {} });
  const extensionsResult = await call('webExtension.moz:listExtensions');
  const extensions = Array.isArray(extensionsResult) ? extensionsResult : extensionsResult.extensions ?? [];
  const extension = extensions.find(item =>
    item.id === 'bilingual-direction-benchmark@translate-it.invalid'
      || item.name === 'Bilingual benchmark'
      || item.policy?.extensionURL?.includes('bilingual-direction-benchmark'));
  if (!extension?.policy?.extensionURL) {
    throw new Error(`Firefox benchmark extension was not found in Remote Agent: ${JSON.stringify(extensions)}`);
  }

  browsingContext = (await call('browsingContext.create', { type: 'tab' })).context;
  if (!browsingContext) throw new Error('Firefox BiDi did not create a fresh benchmark browsing context.');
  const context = browsingContext;
  const harnessUrl = `${extension.policy.extensionURL}harness.html`;
  await call('browsingContext.navigate', { context, url: harnessUrl, wait: 'complete' });
  const identity = await evaluate(context, 'JSON.stringify({title:document.title,url:location.href})');
  const page = JSON.parse(identity);
  if (!page.url.includes('/harness.html') || !page.url.startsWith('moz-extension://')) {
    throw new Error(`Firefox harness did not load as an extension page: ${identity}`);
  }
  const evaluatePage = expression => evaluate(context, expression);
  await waitForHarnessReady(evaluatePage, 'Firefox');
  await triggerAndVerifyStart(evaluatePage, 'Firefox');

  let report;
  while (!report) {
    await deadline.sleep(500, 'benchmark execution');
    const state = JSON.parse(await evaluate(context,
      "JSON.stringify({status:document.querySelector('#status')?.textContent,output:document.querySelector('#output')?.textContent})"));
    if (state.status === 'Complete') report = JSON.parse(await evaluate(context, 'JSON.stringify(window.bilingualDirectionCapture)'));
    else if (state.status?.startsWith('Benchmark failed')) throw new Error(state.output || state.status);
  }
  report.browserVersion = session.capabilities?.browserVersion ?? null;
  report.browser = 'firefox';
  report.executionContext = page.url;

  const outputDirectory = resolve('dist/dev/bilingual-direction-benchmark-v2/captures');
  await mkdir(outputDirectory, { recursive: true });
  const reportPath = resolve(outputDirectory, `${outputName}.json`);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved Firefox extension-context capture: ${reportPath}`);
} finally {
  try {
    if (requests && browsingContext) await requests.request('browsingContext.close', { context: browsingContext });
  } catch { /* best-effort BiDi cleanup */ }
  try { if (requests) await requests.request('session.end'); } catch { /* best-effort BiDi cleanup */ }
  requests?.fail(new Error('Firefox capture is shutting down.'));
  socket.close();
}
