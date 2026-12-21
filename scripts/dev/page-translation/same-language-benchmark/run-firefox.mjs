import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  createBoundedRequests,
  createWallClockDeadline,
  fetchBounded,
  waitForSocketOpen,
  withDeadline,
} from '../../bilingual-direction-benchmark/lifecycle.mjs';
import { renderMarkdownReport, scoreCapture } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const addon = resolve(root, 'dist/dev/page-translation-same-language-benchmark/firefox');
const outputName = process.argv[2] || 'firefox-current';
const outDir = resolve(process.argv[3] || '/tmp/opencode/pt-same-language-benchmark');
const port = Number(process.env.FIREFOX_BIDI_PORT || 9223);
if (!/^[a-z0-9][a-z0-9-]*$/u.test(outputName)) throw new Error('Invalid Firefox output name.');

let profile;
let child;
let finished = false;
let close;
let socket;
let requests;
let browsingContext;

try {
  profile = await mkdtemp(join(tmpdir(), 'pt-same-lang-firefox-'));
  child = spawn('pnpm', [
    'exec', 'web-ext', 'run', '--target', 'firefox-desktop',
    '--source-dir', addon, '--firefox', '/usr/bin/firefox', '--firefox-profile', profile,
    '--no-reload', '--start-url', 'about:blank',
    '--args=--headless', `--args=--remote-debugging-port=${port}`, '--args=--remote-allow-hosts=127.0.0.1',
  ], {
    cwd: root,
    stdio: 'inherit',
    detached: true,
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  close = new Promise(resolveClose => {
    child.once('error', () => { finished = true; resolveClose(null); });
    child.once('close', code => { finished = true; resolveClose(code); });
  });

  let ready = false;
  for (let i = 0; i < 60 && !ready && !finished; i++) {
    await delay(500);
    try {
      await fetchBounded(`http://127.0.0.1:${port}/status`, 2000);
      ready = true;
    } catch { /* waiting for BiDi */ }
  }
  if (!ready) throw new Error(`Firefox Remote Agent did not start on port ${port}.`);

  const deadline = createWallClockDeadline(120000, 'Firefox benchmark');
  socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
  await deadline.run(() => waitForSocketOpen(socket), 'BiDi connection');
  requests = createBoundedRequests({ send: m => socket.send(JSON.stringify(m)), timeoutMs: 60000 });
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    requests.receive(msg.type === 'error'
      ? { ...msg, error: { message: `${msg.error}: ${msg.message}` } }
      : msg);
  });
  const call = (method, params = {}) => deadline.run(() => requests.request(method, params), method);
  const evaluate = async (context, expression, awaitPromise = false) => {
    const res = await call('script.evaluate', {
      expression, target: { context }, awaitPromise, resultOwnership: 'none',
    });
    if (res.type === 'exception') throw new Error(res.exceptionDetails?.text ?? 'Firefox script evaluation failed.');
    return res.result?.value;
  };

  const session = await call('session.new', { capabilities: {} });
  const extRes = await call('webExtension.moz:listExtensions');
  const extensions = Array.isArray(extRes) ? extRes : extRes.extensions ?? [];
  const extension = extensions.find(item => item.id === 'pt-same-language-benchmark@translate-it.invalid');
  if (!extension?.policy?.extensionURL) {
    throw new Error(`Firefox benchmark extension not found: ${JSON.stringify(extensions)}`);
  }

  browsingContext = (await call('browsingContext.create', { type: 'tab' })).context;
  const harnessUrl = `${extension.policy.extensionURL}harness.html`;
  await call('browsingContext.navigate', { context: browsingContext, url: harnessUrl, wait: 'complete' });

  let harnessReady = false;
  for (let i = 0; i < 60 && !harnessReady; i++) {
    harnessReady = await evaluate(browsingContext, 'window.sameLanguageReady === true', false) === true;
    if (!harnessReady) await deadline.sleep(200, 'wait for harness ready');
  }
  if (!harnessReady) throw new Error('Firefox harness did not become ready.');

  const status = await evaluate(
    browsingContext,
    "document.querySelector('#run')?.click(), document.querySelector('#status')?.textContent",
    false,
  );
  if (status !== 'Running') throw new Error(`Firefox benchmark did not start (status: ${status}).`);

  let capture;
  while (!capture) {
    await deadline.sleep(300, 'benchmark run');
    const state = JSON.parse(await evaluate(
      browsingContext,
      "JSON.stringify({status:document.querySelector('#status')?.textContent,output:document.querySelector('#output')?.textContent})",
      false,
    ));
    if (state.status === 'Complete') {
      capture = JSON.parse(await evaluate(browsingContext, 'JSON.stringify(window.sameLanguageCapture)', false));
    } else if (state.status?.startsWith('Benchmark failed')) {
      throw new Error(state.output || state.status);
    }
  }

  capture.browser = 'firefox';
  capture.browserVersion = session.capabilities?.browserVersion ?? null;
  await mkdir(outDir, { recursive: true });
  const capturePath = resolve(outDir, `${outputName}.capture.json`);
  const reportPath = resolve(outDir, `${outputName}.report.json`);
  const report = scoreCapture(capture);
  await writeFile(capturePath, `${JSON.stringify(capture, null, 2)}\n`);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(reportPath.replace(/\.json$/u, '.md'), renderMarkdownReport(report));
  if (!report.runValidity?.valid) {
    throw new Error(`Firefox benchmark run invalidated: ${(report.runValidity?.invalidReasons || []).join('; ')}`);
  }
  console.log(`Firefox benchmark complete: ${reportPath}`);
} finally {
  try { if (requests && browsingContext) await requests.request('browsingContext.close', { context: browsingContext }); } catch { /* cleanup */ }
  try { if (requests) await requests.request('session.end'); } catch { /* cleanup */ }
  requests?.fail(new Error('Firefox runner shutting down.'));
  socket?.close();
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* exited */ }
    try { await withDeadline(close, 5000, 'Firefox stop timeout'); } catch { /* escalate */ }
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
  }
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
