import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const port = Number(process.argv[2] ?? 9222);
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

try {
  const session = await call('session.new', { capabilities: {} });
  const extensionsResult = await call('webExtension.moz:listExtensions');
  const extensions = Array.isArray(extensionsResult)
    ? extensionsResult
    : extensionsResult.extensions ?? [];
  const extension = extensions.find((item) =>
    item.id === 'bilingual-direction-benchmark@translate-it.invalid'
      || item.name === 'Translate It Bilingual direction benchmark'
      || item.policy?.extensionURL?.includes('bilingual-direction-benchmark'));
  if (!extension?.policy?.extensionURL) {
    throw new Error(`Firefox benchmark extension was not found in Remote Agent: ${JSON.stringify(extensions)}`);
  }

  const tree = await call('browsingContext.getTree', {});
  let context = tree.contexts?.[0]?.context;
  if (!context) context = (await call('browsingContext.create', { type: 'tab' })).context;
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
    if (state.status?.startsWith('Complete:')) {
      report = JSON.parse(await evaluate(context, 'JSON.stringify(window.bilingualDirectionBenchmarkReport)'));
      break;
    }
    if (state.status?.startsWith('Benchmark failed:')) {
      throw new Error(state.output || state.status);
    }
  }
  if (!report) throw new Error('Firefox benchmark did not finish within 10 minutes.');
  if (report.browser?.actualExtensionContext !== true || report.browser?.name !== 'firefox') {
    throw new Error(`Wrong benchmark context: ${JSON.stringify(report.browser)}`);
  }
  report.browser.browserVersion = session.capabilities?.browserVersion ?? report.browser.browserVersion;
  report.browser.headless = session.capabilities?.['moz:headless'] ?? null;
  report.browser.automationProtocol = 'WebDriver BiDi';

  const outputDirectory = resolve('dist/dev/bilingual-direction-benchmark/reports');
  await mkdir(outputDirectory, { recursive: true });
  const reportPath = resolve(outputDirectory, 'firefox.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved actual Firefox extension-context report: ${reportPath}`);
  console.log(`Dataset ${report.dataset.version}: ${report.dataset.total} rows; browser ${report.browser.browserVersion}; heldout ${report.dataset.countsBySplit.heldout}`);
} finally {
  try {
    await call('session.end');
  } finally {
    socket.close();
  }
}
