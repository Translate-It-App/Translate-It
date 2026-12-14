import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';

const port = Number(process.argv[2] ?? 9222);
const outputName = process.argv[3] ?? 'firefox-current';
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Usage: node capture-firefox-report.mjs [Firefox Remote Agent port]');
}

const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
await new Promise((resolveOpen, rejectOpen) => {
  socket.addEventListener('open', resolveOpen, { once: true });
  socket.addEventListener('error', rejectOpen, { once: true });
});

let nextId = 0;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (Number.isInteger(message.id) && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
function call(method, params = {}) {
  return new Promise((resolveCall, rejectCall) => {
    const id = ++nextId;
    pending.set(id, (message) => {
      if (message.type === 'error') rejectCall(new Error(`${message.error}: ${message.message}`));
      else resolveCall(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(context, expression) {
  const response = await call('script.evaluate', {
    expression,
    target: { context },
    awaitPromise: true,
    resultOwnership: 'none',
  });
  if (response.type === 'exception') {
    throw new Error(response.exceptionDetails?.text ?? 'Firefox script evaluation failed.');
  }
  return response.result?.value;
}

let browsingContext;
try {
  const session = await call('session.new', { capabilities: {} });
  const extensionsResult = await call('webExtension.moz:listExtensions');
  const extensions = Array.isArray(extensionsResult)
    ? extensionsResult
    : extensionsResult.extensions ?? [];
  const extension = extensions.find((item) =>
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
  await evaluate(context, "document.querySelector('#run')?.click(); 'started'");

  let report;
  for (let attempt = 0; attempt < 1200; attempt += 1) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    const state = JSON.parse(await evaluate(context,
      "JSON.stringify({status:document.querySelector('#status')?.textContent,output:document.querySelector('#output')?.textContent})"));
    if (state.status === 'Complete') {
      report = JSON.parse(await evaluate(context, 'JSON.stringify(window.bilingualDirectionCapture)'));
      break;
    }
    if (state.status?.startsWith('Benchmark failed:')) {
      throw new Error(state.output || state.status);
    }
  }
  if (!report) throw new Error('Firefox benchmark did not finish within 10 minutes.');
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
    if (browsingContext) await call('browsingContext.close', { context: browsingContext });
  } finally {
    try { await call('session.end'); } finally { socket.close(); }
  }
}
