#!/usr/bin/env node
/**
 * Portable headless Chrome verification for the offline blinded human
 * evaluation tool.
 *
 * - Reuses createPipeTransport from scripts/dev/page-translation/e2e-benchmark/chrome.mjs.
 * - Discovers Chrome/Chromium dynamically via --chrome-bin, CHROME_BIN, PATH,
 *   or the user's Puppeteer cache directory (no hardcoded user or version).
 * - Uses the committed synthetic example dataset and disposable profiles.
 * - Makes zero external network requests and leaves zero test artifacts behind.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { accessSync, constants } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { createPipeTransport } from '../../page-translation/e2e-benchmark/chrome.mjs';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_PATH = path.join(TOOL_DIR, 'examples/synthetic-dataset.json');
const SERVE_SCRIPT = path.join(TOOL_DIR, 'serve.mjs');
const PREPARE_SCRIPT = path.join(TOOL_DIR, 'prepare-dataset.mjs');

function parseArgs(argv) {
  const opts = { chromeBin: process.env.CHROME_BIN || null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--chrome-bin') opts.chromeBin = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function isExecutable(filePath) {
  try {
    accessSync(filePath, constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findPuppeteerCachedChrome() {
  const cacheRoot = path.join(homedir(), '.cache', 'puppeteer', 'chrome');
  if (!fs.existsSync(cacheRoot)) return null;
  const entries = fs.readdirSync(cacheRoot).sort().reverse();
  for (const entry of entries) {
    for (const rel of [
      path.join('chrome-linux64', 'chrome'),
      path.join('chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      path.join('chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
    ]) {
      const full = path.join(cacheRoot, entry, rel);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

function resolveChromeBinary(requested) {
  if (requested) {
    if (requested.includes(path.sep)) {
      if (!isExecutable(requested)) throw new Error(`Chrome binary is not executable: ${requested}`);
      return requested;
    }
    const found = spawnSync('which', [requested], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
    throw new Error(`Chrome binary not found on PATH: ${requested}`);
  }

  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const found = spawnSync('which', [name], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  }

  const cached = findPuppeteerCachedChrome();
  if (cached) return cached;

  throw new Error('Chrome/Chromium not found. Pass --chrome-bin <path> or set CHROME_BIN.');
}

async function waitFor(fn, timeoutMs = 8000, stepMs = 100) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

async function launchPageProfile(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(tmpdir(), 'ti-human-eval-chrome-'));
  const child = spawn(
    chromeBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-crash-reporter',
      `--crash-dumps-dir=${userDataDir}`,
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-sync',
      '--no-first-run',
      '--remote-debugging-pipe',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true },
  );

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-4000);
  });

  const transport = createPipeTransport(child.stdio[4], child.stdio[3], { timeoutMs: 15000 });
  const requestedUrls = [];
  const externalUrls = [];
  const runtimeErrors = [];
  const consoleErrors = [];
  let allowedOrigin = null;

  transport.onEvent((ev) => {
    if (ev.method === 'Network.requestWillBeSent') {
      const url = ev.params.request?.url || '';
      requestedUrls.push(url);
      if (
        allowedOrigin &&
        !url.startsWith(allowedOrigin) &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:') &&
        url !== 'about:blank'
      ) {
        externalUrls.push(url);
      }
    } else if (ev.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(ev.params.exceptionDetails?.text || 'exception');
    } else if (ev.method === 'Runtime.consoleAPICalled' && ev.params.type === 'error') {
      consoleErrors.push((ev.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  const { targetId } = await transport.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await transport.send('Target.attachToTarget', { targetId, flatten: true });
  await transport.send('Network.enable', {}, sessionId);
  await transport.send('Page.enable', {}, sessionId);
  await transport.send('Runtime.enable', {}, sessionId);
  await transport.send('DOM.enable', {}, sessionId);

  const evalJs = async (expression) => {
    const res = await transport.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  const setFile = async (selector, filePath) => {
    const doc = await transport.send('DOM.getDocument', {}, sessionId);
    const node = await transport.send(
      'DOM.querySelector',
      { nodeId: doc.root.nodeId, selector },
      sessionId,
    );
    assert.ok(node.nodeId > 0, `File input not found: ${selector}`);
    await transport.send(
      'DOM.setFileInputFiles',
      { nodeId: node.nodeId, files: [filePath] },
      sessionId,
    );
  };

  return {
    send: (method, params = {}) => transport.send(method, params, sessionId),
    setAllowedOrigin: (origin) => {
      allowedOrigin = origin;
    },
    eval: evalJs,
    setFile,
    requestedUrls,
    externalUrls,
    runtimeErrors,
    consoleErrors,
    cleanup: () => {
      transport.close(new Error('Verification profile closed.'));
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill('SIGTERM');
        }
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      void stderr;
    },
  };
}

async function startServer() {
  const proc = spawn(process.execPath, [SERVE_SCRIPT, '--port', '0', '--synthetic'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const match = buf.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match) resolve(match[0]);
    });
    proc.stderr.on('data', (c) => {
      buf += c.toString();
    });
    proc.once('exit', (code) => reject(new Error(`Server exited early (${code}): ${buf}`)));
  });
  return { proc, baseUrl };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node verify-browser.mjs [--chrome-bin <path>]');
    return;
  }

  const chromeBin = resolveChromeBinary(opts.chromeBin);
  const { proc: serverProc, baseUrl } = await startServer();
  const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'ti-human-eval-files-'));

  const synthRaw = JSON.parse(fs.readFileSync(SYNTHETIC_PATH, 'utf8'));
  const fileA = path.join(tmpDir, 'synthetic-a.json');
  const fileB = path.join(tmpDir, 'synthetic-b-reversed.json');
  const fileBad = path.join(tmpDir, 'invalid-progress.json');
  const fileProg = path.join(tmpDir, 'exported-progress.json');
  const fileCompleted = path.join(tmpDir, 'completed-progress.json');
  const fileLeaked = path.join(tmpDir, 'leaked-dataset.json');
  const cliOutDir = path.join(tmpDir, 'cli-out');

  fs.writeFileSync(fileA, JSON.stringify(synthRaw), 'utf8');
  fs.writeFileSync(
    fileB,
    JSON.stringify({ ...synthRaw, matchedPairs: [...synthRaw.matchedPairs].reverse() }),
    'utf8',
  );
  const leakedRaw = structuredClone(synthRaw);
  leakedRaw.matchedPairs[0].candidateNodeValues[0] = '[[TIINL2:1:OPEN]]leaked';
  fs.writeFileSync(fileLeaked, JSON.stringify(leakedRaw), 'utf8');

  // CLI marker-leak regression: rejected by default; explicit opt-in warns and flags
  const cliDefault = spawnSync(process.execPath, [PREPARE_SCRIPT, '--input', fileLeaked, '--output-dir', cliOutDir], {
    encoding: 'utf8',
  });
  assert.notEqual(cliDefault.status, 0, 'CLI must reject [[TIINL2:1:OPEN]] by default');
  const cliOptIn = spawnSync(
    process.execPath,
    [PREPARE_SCRIPT, '--input', fileLeaked, '--output-dir', cliOutDir, '--allow-marker-leak'],
    { encoding: 'utf8' },
  );
  assert.equal(cliOptIn.status, 0, 'CLI --allow-marker-leak must succeed explicitly');
  assert.ok(cliOptIn.stderr.includes('WARNING'), 'CLI --allow-marker-leak must emit warning');
  const cliValidation = JSON.parse(fs.readFileSync(path.join(cliOutDir, 'dataset-validation.json'), 'utf8'));
  assert.equal(cliValidation.anyMarkerLeak, true);

  const profMain = await launchPageProfile(chromeBin);
  const profA = await launchPageProfile(chromeBin);
  const profB = await launchPageProfile(chromeBin);

  try {
    // 1. Default synthetic load, blinding, RTL/LTR, formatting, responsive, XSS
    profMain.setAllowedOrigin(baseUrl);
    await profMain.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await profMain.send('Page.navigate', { url: baseUrl });
    await waitFor(() => profMain.eval(`document.querySelectorAll('.pair-option').length === 3`));
    assert.ok(!profMain.requestedUrls.some((u) => u.includes('answer-key.json')));

    await profMain.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
      true;
    `);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
    assert.ok(!profMain.requestedUrls.some((u) => u.includes('answer-key.json')));

    const blindCheck = await profMain.eval(`(() => {
      const txt = document.body.innerText.toLowerCase();
      const leaked = ['candidate', 'baseline', 'tiinl', 'googlev2', 'postbytes', 'unitcount'].filter(w => txt.includes(w));
      const cards = document.querySelectorAll('.alt-card');
      const sA = getComputedStyle(cards[0]);
      const sB = getComputedStyle(cards[1]);
      return {
        leaked,
        sameStyle: cards[0].className === cards[1].className && sA.backgroundColor === sB.backgroundColor && sA.borderColor === sB.borderColor,
        preselected: document.querySelectorAll('.vote-btn[aria-pressed="true"]').length,
        session: JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')),
      };
    })()`);
    assert.deepEqual(blindCheck.leaked, []);
    assert.ok(blindCheck.sameStyle);
    assert.equal(blindCheck.preselected, 0);
    assert.equal(blindCheck.session.order.length, 4);

    // Check RTL/LTR, nested formatting & inert links across all 4 synthetic cases
    const fmt = { faToEn: false, enToFa: false, nested: false, inertLink: false };
    for (let i = 0; i < 4; i += 1) {
      await profMain.eval(`document.querySelectorAll('.case-chip')[${i}].click(); true;`);
      await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد ${i + 1} از 4')`));
      const info = await profMain.eval(`(() => {
        const boxes = document.querySelectorAll('.text-render-box');
        return {
          srcDir: boxes[0].getAttribute('dir'),
          srcLang: boxes[0].getAttribute('lang'),
          aDir: boxes[1].getAttribute('dir'),
          aLang: boxes[1].getAttribute('lang'),
          hasNested: Boolean(boxes[0].querySelector('strong em')),
          hasInertLink: Boolean(boxes[0].querySelector('.fmt-link[aria-disabled="true"]')),
          activeHrefs: document.querySelectorAll('.text-render-box a[href]').length,
        };
      })()`);
      assert.equal(info.activeHrefs, 0);
      if (info.srcLang === 'fa' && info.aLang === 'en') {
        assert.equal(info.srcDir, 'rtl');
        assert.equal(info.aDir, 'ltr');
        fmt.faToEn = true;
      }
      if (info.srcLang === 'en' && info.aLang === 'fa') {
        assert.equal(info.srcDir, 'ltr');
        assert.equal(info.aDir, 'rtl');
        fmt.enToFa = true;
      }
      if (info.hasNested) fmt.nested = true;
      if (info.hasInertLink) fmt.inertLink = true;
    }
    assert.ok(fmt.faToEn && fmt.enToFa && fmt.nested && fmt.inertLink);

    // Narrow mobile stacked layout check
    await profMain.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    const stacked = await profMain.eval(`(() => {
      const cards = document.querySelectorAll('.alt-card');
      const rA = cards[0].getBoundingClientRect();
      const rB = cards[1].getBoundingClientRect();
      return { stacked: rB.top >= rA.bottom - 2, overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
    })()`);
    assert.ok(stacked.stacked && !stacked.overflowX);

    // Verify browser dataset import rejects [[TIINL2:1:OPEN]] strictly without altering active session
    const beforeLeakImport = await profMain.eval(`localStorage.getItem('ti_eval_active_dataset_id')`);
    await profMain.setFile('#import-dataset-input', fileLeaked);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.toast-error').length > 0`));
    const afterLeakImport = await profMain.eval(`localStorage.getItem('ti_eval_active_dataset_id')`);
    assert.equal(afterLeakImport, beforeLeakImport, 'Leaked browser import must not overwrite active dataset');

    // Vote, issue, note -> skip -> reload -> revisit -> verify visible retention -> click same vote to resume cleanly
    await profMain.eval(`document.querySelectorAll('.case-chip')[0].click(); true;`);
    await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد 1 از 4')`));
    await profMain.eval(`(() => {
      const groups = document.querySelectorAll('.vote-row');
      groups[0].querySelectorAll('.vote-btn')[0].click();
      groups[1].querySelectorAll('.vote-btn')[1].click();
      groups[2].querySelectorAll('.vote-btn')[2].click();
      groups[3].querySelectorAll('.vote-btn')[0].click();
      document.querySelectorAll('.issue-side-btn')[0].click();
      const ta = document.querySelector('.notes-input');
      ta.value = 'retained-across-skip';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'رد کردن فعلاً').click();
      return true;
    })()`);
    await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد 2 از 4')`));
    await profMain.send('Page.reload', { ignoreCache: true });
    await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد 2 از 4')`));
    await profMain.eval(`document.querySelectorAll('.case-chip')[0].click(); true;`);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 1`));

    const skippedRetained = await profMain.eval(`(() => {
      const groups = document.querySelectorAll('.vote-row');
      return {
        v0: groups[0].querySelectorAll('.vote-btn')[0].getAttribute('aria-pressed'),
        v1: groups[1].querySelectorAll('.vote-btn')[1].getAttribute('aria-pressed'),
        v2: groups[2].querySelectorAll('.vote-btn')[2].getAttribute('aria-pressed'),
        v3: groups[3].querySelectorAll('.vote-btn')[0].getAttribute('aria-pressed'),
        issue0: document.querySelectorAll('.issue-side-btn')[0].getAttribute('aria-pressed'),
        note: document.querySelector('.notes-input').value,
      };
    })()`);
    assert.deepEqual(skippedRetained, {
      v0: 'true',
      v1: 'true',
      v2: 'true',
      v3: 'true',
      issue0: 'true',
      note: 'retained-across-skip',
    });

    // Clicking the SAME vote option while skipped MUST resume AND keep it selected
    await profMain.eval(`document.querySelectorAll('.vote-row')[0].querySelectorAll('.vote-btn')[0].click(); true;`);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 0`));
    const afterSameClick = await profMain.eval(`(() => ({
      v0: document.querySelectorAll('.vote-row')[0].querySelectorAll('.vote-btn')[0].getAttribute('aria-pressed'),
      note: document.querySelector('.notes-input').value,
      issue0: document.querySelectorAll('.issue-side-btn')[0].getAttribute('aria-pressed'),
    }))()`);
    assert.deepEqual(afterSameClick, { v0: 'true', note: 'retained-across-skip', issue0: 'true' });

    // Re-skip and test explicit "ادامه ارزیابی این مورد" button
    await profMain.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'رد کردن فعلاً').click();
      true;
    `);
    await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد 2 از 4')`));
    await profMain.eval(`document.querySelectorAll('.case-chip')[0].click(); true;`);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 1`));
    await profMain.eval(`document.querySelector('.skipped-resume-banner button').click(); true;`);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 0`));

    // Completed progress import must NOT fetch answer-key.json before explicit confirmation
    fs.writeFileSync(
      fileCompleted,
      JSON.stringify({
        type: 'ti-inline-eval-progress',
        schemaVersion: 1,
        session: {
          ...blindCheck.session,
          completed: true,
          completedAt: '2026-01-01T00:00:00.000Z',
          responses: {
            [blindCheck.session.order[0]]: {
              votes: { semantic: 'A', fluency: 'A', formatting: 'A', overall: 'A' },
              issues: {},
              notes: '',
              skipped: false,
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          },
        },
      }),
      'utf8',
    );
    await profMain.setFile('#import-progress-input', fileCompleted);
    await waitFor(() => profMain.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
    assert.ok(!profMain.requestedUrls.some((u) => u.includes('answer-key.json')));

    await profMain.eval(`
      Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('ذخیره در حالت کور')).click();
      true;
    `);
    await waitFor(() => profMain.eval(`document.body.innerText.includes('مشاهده نتایج ذخیره‌شده')`));
    assert.ok(!profMain.requestedUrls.some((u) => u.includes('answer-key.json')));

    // Corrupt localStorage recovers cleanly after refresh
    await profMain.eval(`
      const dsId = localStorage.getItem('ti_eval_active_dataset_id');
      localStorage.setItem('ti_eval_session:' + dsId, JSON.stringify({ corrupt: true }));
      true;
    `);
    await profMain.send('Page.reload', { ignoreCache: true });
    await waitFor(() => profMain.eval(`document.querySelectorAll('.pair-option').length === 3`));

    // XSS payload renders strictly as literal text node
    await profMain.eval(`(async () => {
      const mod = await import('./schema.js');
      const { blindDataset, answerKey } = await mod.splitImportedMatchedPairsDataset({
        datasetId: 'xss-check',
        evidenceStatus: 'synthetic-example',
        matchedPairs: [{
          fixture: 'xss-text',
          pair: 'en-fa',
          sourceHtml: '<p>Say <strong>hi</strong></p>',
          baselineNodeValues: ['<img src=x onerror="window.__xss=1">', '<b>fake</b>'],
          candidateNodeValues: ['<script>window.__xss=2</script>', 'سلام'],
        }],
      });
      localStorage.setItem('ti_eval_dataset:' + blindDataset.datasetId, JSON.stringify(blindDataset));
      localStorage.setItem('ti_eval_key:' + blindDataset.datasetId, JSON.stringify(answerKey));
      localStorage.setItem('ti_eval_active_dataset_id', blindDataset.datasetId);
      return true;
    })()`);
    await profMain.send('Page.reload', { ignoreCache: true });
    await waitFor(() => profMain.eval(`document.body.innerText.includes('xss-check')`));
    await profMain.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
      true;
    `);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
    const xss = await profMain.eval(`(() => ({
      global: window.__xss ?? null,
      imgs: document.querySelectorAll('.text-render-box img').length,
      scripts: document.querySelectorAll('.text-render-box script').length,
      bs: document.querySelectorAll('.text-render-box b').length,
      literalImg: document.body.innerText.includes('<img src=x onerror="window.__xss=1">'),
      literalScript: document.body.innerText.includes('<script>window.__xss=2</script>'),
    }))()`);
    assert.equal(xss.global, null);
    assert.equal(xss.imgs, 0);
    assert.equal(xss.scripts, 0);
    assert.equal(xss.bs, 0);
    assert.ok(xss.literalImg && xss.literalScript);

    // 2. Cross-profile portability: Profile A -> export -> Profile B (reversed input order)
    profA.setAllowedOrigin(baseUrl);
    profB.setAllowedOrigin(baseUrl);
    await profA.send('Page.navigate', { url: baseUrl });
    await waitFor(() => profA.eval(`document.querySelectorAll('.pair-option').length === 3`));
    await profA.setFile('#import-dataset-input', fileA);
    await waitFor(() => profA.eval(`document.body.innerText.includes('synthetic-inline-eval-example')`));
    await profA.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
      true;
    `);
    await waitFor(() => profA.eval(`document.querySelectorAll('.alt-card').length === 2`));

    const snapA = await profA.eval(`(() => {
      const groups = document.querySelectorAll('.vote-row');
      groups[0].querySelectorAll('.vote-btn')[0].click();
      groups[1].querySelectorAll('.vote-btn')[1].click();
      groups[2].querySelectorAll('.vote-btn')[2].click();
      groups[3].querySelectorAll('.vote-btn')[0].click();
      const ta = document.querySelector('.notes-input');
      ta.value = 'cross-profile note';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const dsId = localStorage.getItem('ti_eval_active_dataset_id');
      const session = JSON.parse(localStorage.getItem('ti_eval_session:' + dsId));
      const boxes = document.querySelectorAll('.text-render-box');
      return { dsId, session, displayedA: boxes[1].textContent, displayedB: boxes[2].textContent };
    })()`);

    // Invalid progress import preserves active session
    fs.writeFileSync(
      fileBad,
      JSON.stringify({ type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...snapA.session, completed: 'bad' } }),
      'utf8',
    );
    await profA.setFile('#import-progress-input', fileBad);
    await waitFor(() => profA.eval(`document.querySelectorAll('.toast-error').length > 0`));
    const afterBad = await profA.eval(`JSON.parse(localStorage.getItem('ti_eval_session:' + localStorage.getItem('ti_eval_active_dataset_id')))`);
    assert.deepEqual(afterBad, snapA.session);

    fs.writeFileSync(
      fileProg,
      JSON.stringify({ type: 'ti-inline-eval-progress', schemaVersion: 1, session: snapA.session }),
      'utf8',
    );

    await profB.send('Page.navigate', { url: baseUrl });
    await waitFor(() => profB.eval(`document.querySelectorAll('.pair-option').length === 3`));
    await profB.setFile('#import-dataset-input', fileB);
    await waitFor(() => profB.eval(`document.body.innerText.includes('synthetic-inline-eval-example')`));
    await profB.setFile('#import-progress-input', fileProg);
    await waitFor(() => profB.eval(`document.querySelectorAll('.alt-card').length === 2`));

    const snapB = await profB.eval(`(() => {
      const dsId = localStorage.getItem('ti_eval_active_dataset_id');
      const session = JSON.parse(localStorage.getItem('ti_eval_session:' + dsId));
      const boxes = document.querySelectorAll('.text-render-box');
      return { dsId, session, displayedA: boxes[1].textContent, displayedB: boxes[2].textContent };
    })()`);
    assert.equal(snapB.dsId, snapA.dsId);
    assert.deepEqual(snapB.session.order, snapA.session.order);
    assert.deepEqual(snapB.session.abMap, snapA.session.abMap);
    assert.equal(snapB.displayedA, snapA.displayedA);
    assert.equal(snapB.displayedB, snapA.displayedB);

    const revealScores = async (prof) => {
      await prof.eval(`
        Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پایان و نمایش نتایج')).click();
        true;
      `);
      await waitFor(() => prof.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
      await prof.eval(`
        Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('تأیید و نمایش نتایج')).click();
        true;
      `);
      await waitFor(() => prof.eval(`document.body.innerText.includes('نتایج نهایی ارزیابی (آشکارشده)')`));
      return prof.eval(`Array.from(document.querySelectorAll('.stat-card')).map(c => c.innerText)`);
    };
    const scoresA = await revealScores(profA);
    const scoresB = await revealScores(profB);
    assert.deepEqual(scoresB, scoresA);

    for (const prof of [profMain, profA, profB]) {
      assert.deepEqual(prof.externalUrls, []);
      assert.deepEqual(prof.runtimeErrors, []);
      assert.deepEqual(prof.consoleErrors, []);
    }

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          chromeBin,
          externalNetworkRequests: 0,
          runtimeErrors: 0,
          consoleErrors: 0,
          blindingAndExplicitRevealVerified: true,
          rtlLtrFormattingAndResponsiveVerified: true,
          xssLiteralTextSafetyVerified: true,
          corruptLocalStorageRecoveryVerified: true,
          crossProfilePortabilityVerified: true,
          strictMarkerLeakCliAndBrowserVerified: true,
          skipResumeConsistencyVerified: true,
        },
        null,
        2,
      ),
    );
  } finally {
    profMain.cleanup();
    profA.cleanup();
    profB.cleanup();
    serverProc.kill('SIGTERM');
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('verify-browser FAILED:', err);
  process.exit(1);
});
