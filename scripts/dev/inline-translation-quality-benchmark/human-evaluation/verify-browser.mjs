#!/usr/bin/env node
/**
 * Portable headless Chrome verification for the offline blinded human
 * evaluation tool.
 *
 * - Establishes cleanup ownership before acquiring any server, temp directory,
 *   or browser profile so partial failures always clean up acquired resources.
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

async function waitFor(fn, timeoutMs = 8000, stepMs = 50) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

function createCleanupStack() {
  const tasks = [];
  let ran = false;
  return {
    add(task) {
      tasks.push(task);
    },
    async runAll() {
      if (ran) return;
      ran = true;
      const errors = [];
      for (let i = tasks.length - 1; i >= 0; i -= 1) {
        try {
          await tasks[i]();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, 'Multiple verification cleanup errors occurred.');
      }
    },
  };
}

function terminateChild(child) {
  if (!child || child.pid === undefined) return;
  if (child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
    }
  }
}

function makeTabController(transport, sessionId) {
  const requestedUrls = [];
  const externalUrls = [];
  const runtimeErrors = [];
  const consoleErrors = [];
  let allowedOrigin = null;

  transport.onEvent((ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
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
  };
}

/**
 * Launches an isolated Chrome profile with ownership-safe cleanup: if any
 * initialization step fails, the temp directory, transport, and spawned child
 * process are immediately cleaned up before rethrowing.
 */
async function launchPageProfile(chromeBin, { onBeforeAttach = null, onProfileDirCreated = null } = {}) {
  const localCleanup = createCleanupStack();
  let cleaned = false;
  const runCleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await localCleanup.runAll();
  };

  try {
    const userDataDir = fs.mkdtempSync(path.join(tmpdir(), 'ti-human-eval-chrome-'));
    if (onProfileDirCreated) onProfileDirCreated(userDataDir);
    localCleanup.add(() => {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    });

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
    localCleanup.add(() => terminateChild(child));

    let rejectStartup;
    const startupFailure = new Promise((_, reject) => {
      rejectStartup = reject;
    });
    // Attach a noop rejection handler immediately so cleanup-triggered SIGTERM
    // never surfaces as an unhandled rejection if an earlier step threw.
    startupFailure.catch(() => {});
    child.once('error', (err) => {
      rejectStartup(new Error(`Chrome failed to spawn (${chromeBin}): ${err.message}`));
    });
    child.once('exit', (code, signal) => {
      rejectStartup(new Error(`Chrome exited during startup (${code ?? signal ?? 'unknown'}).`));
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });

    const transport = createPipeTransport(child.stdio[4], child.stdio[3], { timeoutMs: 15000 });
    localCleanup.add(() => transport.close(new Error('Verification profile closed.')));

    const openTab = async () => {
      const { targetId } = await transport.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await transport.send('Target.attachToTarget', { targetId, flatten: true });
      const tab = makeTabController(transport, sessionId);
      await tab.send('Network.enable');
      await tab.send('Page.enable');
      await tab.send('Runtime.enable');
      await tab.send('DOM.enable');
      return tab;
    };

    if (onBeforeAttach) await onBeforeAttach();
    const tab = await Promise.race([openTab(), startupFailure]);
    // Avoid unhandled rejections if child exits after startup completed
    startupFailure.catch(() => {});

    return {
      ...tab,
      openTab,
      userDataDir,
      pid: child.pid,
      cleanup: runCleanup,
      getStderr: () => stderr,
    };
  } catch (err) {
    await runCleanup();
    throw err;
  }
}

async function startServer(cleanup) {
  const proc = spawn(process.execPath, [SERVE_SCRIPT, '--port', '0', '--synthetic'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  cleanup.add(() => terminateChild(proc));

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
    proc.once('error', reject);
    proc.once('exit', (code) => reject(new Error(`Server exited early (${code}): ${buf}`)));
  });
  return { proc, baseUrl };
}

async function runVerification(opts, cleanup) {
  const chromeBin = resolveChromeBinary(opts.chromeBin);

  // Verify cleanup behavior on simulated partial profile initialization failure
  let capturedPartialDir = null;
  let partialFailed = false;
  try {
    await launchPageProfile(chromeBin, {
      onProfileDirCreated: (dir) => {
        capturedPartialDir = dir;
      },
      onBeforeAttach: () => {
        throw new Error('simulated partial init failure');
      },
    });
  } catch (err) {
    partialFailed = err.message.includes('simulated partial init failure');
  }
  assert.ok(partialFailed, 'Partial profile initialization error must propagate');
  assert.ok(capturedPartialDir && !fs.existsSync(capturedPartialDir), 'Partial init temp profile dir must be removed');

  // Verify cleanup behavior on invalid Chrome binary startup failure
  let capturedStartupDir = null;
  let startupFailed = false;
  try {
    await launchPageProfile(path.join(tmpdir(), 'nonexistent-chrome-bin-ti-eval'), {
      onProfileDirCreated: (dir) => {
        capturedStartupDir = dir;
      },
    });
  } catch {
    startupFailed = true;
  }
  assert.ok(startupFailed, 'Invalid Chrome startup failure must propagate cleanly');
  assert.ok(capturedStartupDir && !fs.existsSync(capturedStartupDir), 'Startup failure temp profile dir must be removed');

  const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'ti-human-eval-files-'));
  cleanup.add(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const { baseUrl } = await startServer(cleanup);

  const synthRaw = JSON.parse(fs.readFileSync(SYNTHETIC_PATH, 'utf8'));
  const fileA = path.join(tmpDir, 'synthetic-a.json');
  const fileB = path.join(tmpDir, 'synthetic-b-reversed.json');
  const fileBad = path.join(tmpDir, 'invalid-progress.json');
  const fileProg = path.join(tmpDir, 'exported-progress.json');
  const fileCompleted = path.join(tmpDir, 'completed-progress.json');
  const fileLeaked = path.join(tmpDir, 'leaked-dataset.json');
  const fileQuoted = path.join(tmpDir, 'quoted-attr-dataset.json');
  const fileSameIdV1 = path.join(tmpDir, 'same-id-v1.json');
  const fileSameIdV2 = path.join(tmpDir, 'same-id-v2.json');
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

  const quotedRaw = {
    datasetId: 'quoted-attr-check',
    evidenceStatus: 'synthetic-example',
    matchedPairs: [
      {
        fixture: 'quoted-gt',
        pair: 'en-fa',
        sourcePlainText: 'hello',
        sourceHtml: '<p hidden dir="ltr"><a title="x > y">hello</a></p>',
        baselineNodeValues: ['سلام'],
        candidateNodeValues: ['درود'],
      },
    ],
  };
  fs.writeFileSync(fileQuoted, JSON.stringify(quotedRaw), 'utf8');

  const metaV1Raw = {
    datasetId: 'meta-reimport-check',
    datasetLabel: 'Old Label',
    evidenceStatus: 'synthetic-example',
    evidenceNote: 'old-note',
    matchedPairs: [
      {
        fixture: 'meta-case',
        pair: 'en-fa',
        category: 'old-cat',
        sourcePlainText: 'Hello',
        sourceHtml: '<p>Hello</p>',
        baselineNodeValues: ['سلام'],
        candidateNodeValues: ['درود'],
      },
    ],
  };
  const metaV2Raw = {
    ...metaV1Raw,
    datasetLabel: 'New Label',
    evidenceStatus: 'unseen',
    evidenceNote: 'new-note',
    matchedPairs: [{ ...metaV1Raw.matchedPairs[0], category: 'new-cat' }],
  };
  const fileMetaV1 = path.join(tmpDir, 'meta-v1.json');
  const fileMetaV2 = path.join(tmpDir, 'meta-v2.json');
  fs.writeFileSync(fileMetaV1, JSON.stringify(metaV1Raw), 'utf8');
  fs.writeFileSync(fileMetaV2, JSON.stringify(metaV2Raw), 'utf8');

  const sameIdV1 = { ...structuredClone(synthRaw), datasetId: 'shared-explicit-id' };
  const sameIdV2 = structuredClone(sameIdV1);
  sameIdV2.matchedPairs[0].candidateNodeValues[0] = 'تغییریافته ';
  fs.writeFileSync(fileSameIdV1, JSON.stringify(sameIdV1), 'utf8');
  fs.writeFileSync(fileSameIdV2, JSON.stringify(sameIdV2), 'utf8');

  // CLI marker-leak regression: rejected by default; explicit opt-in warns and flags
  const cliDefault = spawnSync(
    process.execPath,
    [PREPARE_SCRIPT, '--input', fileLeaked, '--output-dir', cliOutDir],
    { encoding: 'utf8' },
  );
  assert.notEqual(cliDefault.status, 0, 'CLI must reject [[TIINL2:1:OPEN]] by default');
  const cliOptIn = spawnSync(
    process.execPath,
    [PREPARE_SCRIPT, '--input', fileLeaked, '--output-dir', cliOutDir, '--allow-marker-leak'],
    { encoding: 'utf8' },
  );
  assert.equal(cliOptIn.status, 0, 'CLI --allow-marker-leak must succeed explicitly');
  assert.ok(cliOptIn.stderr.includes('WARNING'), 'CLI --allow-marker-leak must emit warning');
  const cliValidation = JSON.parse(
    fs.readFileSync(path.join(cliOutDir, 'dataset-validation.json'), 'utf8'),
  );
  assert.equal(cliValidation.anyMarkerLeak, true);

  const profMain = await launchPageProfile(chromeBin);
  cleanup.add(profMain.cleanup);
  const profA = await launchPageProfile(chromeBin);
  cleanup.add(profA.cleanup);
  const profB = await launchPageProfile(chromeBin);
  cleanup.add(profB.cleanup);
  const profTabs = await launchPageProfile(chromeBin);
  cleanup.add(profTabs.cleanup);

  // 1. Default synthetic load, language-pair clear selection, blinding, RTL/LTR, formatting, responsive, XSS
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

  // Finding 5: Clear selection leaves all pairs deselected and Start disabled
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پاک‌کردن انتخاب‌ها')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.pair-option input:checked').length === 0`));
  const clearState = await profMain.eval(`(() => ({
    checked: document.querySelectorAll('.pair-option input:checked').length,
    startDisabled: Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).disabled,
  }))()`);
  assert.equal(clearState.checked, 0, 'Clear must leave every language pair deselected');
  assert.equal(clearState.startDisabled, true, 'Start must be disabled when no pair is selected');

  // Selecting one pair enables Start; Select All checks every pair
  await profMain.eval(`document.querySelector('.pair-option input').click(); true;`);
  const oneSelectedDisabled = await profMain.eval(
    `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).disabled`,
  );
  assert.equal(oneSelectedDisabled, false, 'Selecting a pair must enable Start');
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('انتخاب همه')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.pair-option input:checked').length === 3`));

  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
  await waitFor(() =>
    profMain.eval(`Boolean(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`),
  );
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

  // Finding 6: Keyboard focus preserved on vote, unvote, issue toggle, and skipped resume
  // Wait for aria-pressed to reflect committed re-render before asserting focus!
  await profMain.eval(`(() => {
    const btn = document.querySelector('[data-focus-id="vote:semantic:A"]');
    btn.focus();
    btn.click();
    return true;
  })()`);
  await waitFor(() => profMain.eval(`document.querySelector('[data-focus-id="vote:semantic:A"]').getAttribute('aria-pressed') === 'true'`));
  const focusAfterVote = await profMain.eval(`document.activeElement?.getAttribute('data-focus-id')`);
  assert.equal(focusAfterVote, 'vote:semantic:A', 'Focus must remain on vote button after voting');

  await profMain.eval(`(() => {
    const btn = document.querySelector('[data-focus-id="vote:semantic:A"]');
    btn.focus();
    btn.click();
    return true;
  })()`);
  await waitFor(() => profMain.eval(`document.querySelector('[data-focus-id="vote:semantic:A"]').getAttribute('aria-pressed') === 'false'`));
  const focusAfterUnvote = await profMain.eval(`document.activeElement?.getAttribute('data-focus-id')`);
  assert.equal(focusAfterUnvote, 'vote:semantic:A', 'Focus must remain on vote button after unvoting');

  await profMain.eval(`(() => {
    const btn = document.querySelector('[data-focus-id="issue:awkward_phrasing:B"]');
    btn.focus();
    btn.click();
    return true;
  })()`);
  await waitFor(() => profMain.eval(`document.querySelector('[data-focus-id="issue:awkward_phrasing:B"]').getAttribute('aria-pressed') === 'true'`));
  const focusAfterIssue = await profMain.eval(`document.activeElement?.getAttribute('data-focus-id')`);
  assert.equal(focusAfterIssue, 'issue:awkward_phrasing:B', 'Focus must remain on issue button after toggling');

  // Finding 7: Modal accessibility — background inert, Tab trap, Escape closes & restores focus
  await profMain.eval(`(() => {
    const finishBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پایان و نمایش نتایج'));
    finishBtn.focus();
    finishBtn.click();
    return true;
  })()`);
  await waitFor(() => profMain.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  const modalState = await profMain.eval(`(() => {
    const appInert = document.getElementById('app-root').inert;
    const headerInert = document.querySelector('.app-header').inert;
    const insideInitial = document.getElementById('modal-root').contains(document.activeElement);
    // Simulate Shift+Tab from first modal button -> wraps to last inside modal
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const insideAfterShiftTab = document.getElementById('modal-root').contains(document.activeElement);
    // Simulate Tab from last modal button -> wraps to first inside modal
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const insideAfterTab = document.getElementById('modal-root').contains(document.activeElement);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return {
      appInert,
      headerInert,
      insideInitial,
      insideAfterShiftTab,
      insideAfterTab,
      modalHiddenAfterEsc: document.getElementById('modal-root').classList.contains('hidden'),
      appInertAfterEsc: document.getElementById('app-root').inert,
      restoredText: document.activeElement?.textContent?.trim(),
    };
  })()`);
  assert.equal(modalState.appInert, true);
  assert.equal(modalState.headerInert, true);
  assert.equal(modalState.insideInitial, true);
  assert.equal(modalState.insideAfterShiftTab, true);
  assert.equal(modalState.insideAfterTab, true);
  assert.equal(modalState.modalHiddenAfterEsc, true);
  assert.equal(modalState.appInertAfterEsc, false);
  assert.ok(modalState.restoredText.includes('پایان و نمایش نتایج'), 'Focus must return to invoking control');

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

  // Re-skip and test explicit "ادامه ارزیابی این مورد" button moves focus to first vote button
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'رد کردن فعلاً').click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('مورد 2 از 4')`));
  await profMain.eval(`document.querySelectorAll('.case-chip')[0].click(); true;`);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 1`));
  await profMain.eval(`document.querySelector('.skipped-resume-banner button').click(); true;`);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.skipped-resume-banner').length === 0`));
  const focusAfterResume = await profMain.eval(`document.activeElement?.getAttribute('data-focus-id')`);
  assert.equal(focusAfterResume, 'vote:semantic:A', 'Explicit resume must focus first vote button');

  // Completed progress import must NOT fetch answer-key.json before explicit confirmation
  const currentDefaultSession = await profMain.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  fs.writeFileSync(
    fileCompleted,
    JSON.stringify({
      type: 'ti-inline-eval-progress',
      schemaVersion: 1,
      session: {
        ...currentDefaultSession,
        completed: true,
        completedAt: '2026-01-01T00:00:00.000Z',
        responses: {
          [currentDefaultSession.order[0]]: {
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
    localStorage.setItem('ti_eval_session:synthetic-inline-eval-example', JSON.stringify({ corrupt: true }));
    true;
  `);
  await profMain.send('Page.reload', { ignoreCache: true });
  await waitFor(() => profMain.eval(`document.querySelectorAll('.pair-option').length === 3`));

  // Finding 4: Quoted attribute '>' and valueless attribute before valued attribute render inertly as "hello"
  await profMain.setFile('#import-dataset-input', fileQuoted);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('quoted-attr-check')`));
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
  const quotedCheck = await profMain.eval(`(() => ({
    text: document.querySelectorAll('.text-render-box')[0].textContent,
    activeHrefs: document.querySelectorAll('.text-render-box a[href]').length,
    hasInertLink: Boolean(document.querySelector('.text-render-box .fmt-link[aria-disabled="true"]')),
  }))()`);
  assert.deepEqual(quotedCheck, { text: 'hello', activeHrefs: 0, hasInertLink: true });

  // Metadata-only reimport regression: preserves canonical identity & progress, restores overwritten keys on failure
  await profMain.setFile('#import-dataset-input', fileMetaV1);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('Old Label')`));
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
  await profMain.eval(`document.querySelector('[data-focus-id="vote:overall:A"]').click(); true;`);
  await waitFor(() =>
    profMain.eval(`(() => {
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      const sess = ref && JSON.parse(localStorage.getItem('ti_eval_session:' + ref.storageId));
      return Boolean(sess && sess.responses[sess.order[0]]?.votes?.overall === 'A');
    })()`),
  );
  const beforeMeta = await profMain.eval(`(() => {
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    return {
      ref,
      activeId: localStorage.getItem('ti_eval_active_dataset_id'),
      ds: localStorage.getItem('ti_eval_dataset:' + ref.storageId),
      key: localStorage.getItem('ti_eval_key:' + ref.storageId),
      sess: localStorage.getItem('ti_eval_session:' + ref.storageId),
    };
  })()`);

  for (const failAtWrite of [1, 2]) {
    await profMain.eval(`(() => {
      window.__origSetItem = Storage.prototype.setItem;
      let count = 0;
      Storage.prototype.setItem = function(k, v) {
        count += 1;
        if (count === ${failAtWrite}) {
          throw new DOMException('Quota exceeded during metadata update', 'QuotaExceededError');
        }
        return window.__origSetItem.call(this, k, v);
      };
      return true;
    })()`);
    await profMain.setFile('#import-dataset-input', fileMetaV2);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.toast-error').length > 0`));
    const afterMetaFault = await profMain.eval(`(() => {
      Storage.prototype.setItem = window.__origSetItem;
      document.querySelectorAll('.toast').forEach(t => t.remove());
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      return {
        ref,
        activeId: localStorage.getItem('ti_eval_active_dataset_id'),
        ds: localStorage.getItem('ti_eval_dataset:' + ref.storageId),
        key: localStorage.getItem('ti_eval_key:' + ref.storageId),
        sess: localStorage.getItem('ti_eval_session:' + ref.storageId),
      };
    })()`);
    assert.deepEqual(afterMetaFault, beforeMeta, `Metadata write ${failAtWrite} failure must restore exact previous values`);
  }

  // Successful metadata-only reimport updates blind dataset & answer key while preserving hash, session, and blinding
  await profMain.setFile('#import-dataset-input', fileMetaV2);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('New Label')`));
  const afterMetaUpdate = await profMain.eval(`(() => {
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    return {
      ref,
      ds: localStorage.getItem('ti_eval_dataset:' + ref.storageId),
      sess: localStorage.getItem('ti_eval_session:' + ref.storageId),
      setupText: document.body.innerText,
    };
  })()`);
  assert.equal(afterMetaUpdate.ref.datasetHash, beforeMeta.ref.datasetHash);
  assert.equal(afterMetaUpdate.sess, beforeMeta.sess);
  assert.ok(afterMetaUpdate.setupText.includes('new-note'));
  assert.ok(afterMetaUpdate.setupText.includes('دیده‌نشده'));
  assert.ok(!afterMetaUpdate.setupText.includes('new-cat'), 'Category must remain hidden before reveal');
  assert.ok(!afterMetaUpdate.ds.includes('new-cat'), 'Blind dataset must not store category metadata');

  await profMain.send('Page.reload', { ignoreCache: true });
  await waitFor(() =>
    profMain.eval(`document.querySelector('[data-focus-id="vote:overall:A"]')?.getAttribute('aria-pressed') === 'true'`),
  );
  const metaStorageAfterReload = await profMain.eval(`(() => {
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    return {
      ds: JSON.parse(localStorage.getItem('ti_eval_dataset:' + ref.storageId)),
      key: JSON.parse(localStorage.getItem('ti_eval_key:' + ref.storageId)),
      evalText: document.body.innerText,
    };
  })()`);
  assert.equal(metaStorageAfterReload.ds.datasetLabel, 'New Label');
  assert.equal(metaStorageAfterReload.ds.evidenceStatus, 'unseen');
  assert.equal(metaStorageAfterReload.ds.evidenceNote, 'new-note');
  assert.ok(!JSON.stringify(metaStorageAfterReload.ds).includes('new-cat'));
  assert.ok(!metaStorageAfterReload.evalText.includes('new-cat'));
  assert.equal(Object.values(metaStorageAfterReload.key.entries)[0].category, 'new-cat');

  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پایان و نمایش نتایج')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  await profMain.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('تأیید و نمایش نتایج')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('نتایج نهایی ارزیابی (آشکارشده)')`));
  const revealedMetaText = await profMain.eval(`document.body.innerText`);
  assert.ok(revealedMetaText.includes('New Label'));
  assert.ok(revealedMetaText.includes('new-note'));
  assert.ok(revealedMetaText.includes('دیده‌نشده'));
  assert.ok(revealedMetaText.includes('new-cat'));
  assert.ok(!revealedMetaText.includes('old-cat'));
  assert.ok(!revealedMetaText.includes('Old Label'));
  assert.ok(!revealedMetaText.includes('old-note'));

  // Reloading after completion lands on Setup showing updated metadata and preserved revealed report
  await profMain.send('Page.reload', { ignoreCache: true });
  await waitFor(() => profMain.eval(`document.body.innerText.includes('مشاهده نتایج ذخیره‌شده')`));
  const completedSetupText = await profMain.eval(`document.body.innerText`);
  assert.ok(completedSetupText.includes('New Label'));
  assert.ok(completedSetupText.includes('new-note'));
  assert.ok(completedSetupText.includes('دیده‌نشده'));
  assert.ok(!completedSetupText.includes('Old Label'));
  assert.ok(!completedSetupText.includes('old-note'));
  assert.ok(!completedSetupText.includes('new-cat'));
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('مشاهده نتایج ذخیره‌شده')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('نتایج نهایی ارزیابی (آشکارشده)')`));
  const reRevealedMetaText = await profMain.eval(`document.body.innerText`);
  assert.ok(reRevealedMetaText.includes('New Label'));
  assert.ok(reRevealedMetaText.includes('new-note'));
  assert.ok(reRevealedMetaText.includes('new-cat'));
  assert.ok(!reRevealedMetaText.includes('old-cat'));

  // Finding 2: Simulated localStorage failure at EACH write boundary preserves previous dataset, key, ref & progress
  await profMain.setFile('#import-dataset-input', fileSameIdV1);
  await waitFor(() => profMain.eval(`document.body.innerText.includes('shared-explicit-id')`));
  await profMain.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.alt-card').length === 2`));
  await waitFor(() =>
    profMain.eval(`(() => {
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      return Boolean(ref && localStorage.getItem('ti_eval_session:' + ref.storageId));
    })()`),
  );
  await profMain.eval(`document.querySelector('[data-focus-id="vote:overall:A"]').click(); true;`);
  await waitFor(() =>
    profMain.eval(`(() => {
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      const sess = JSON.parse(localStorage.getItem('ti_eval_session:' + ref.storageId));
      return sess && sess.revision >= 2 && Boolean(sess.responses[sess.order[0]]?.votes?.overall === 'A');
    })()`),
  );
  const beforeFault = await profMain.eval(`(() => {
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    const sessKey = 'ti_eval_session:' + ref.storageId;
    return {
      ref,
      ds: localStorage.getItem('ti_eval_dataset:' + ref.storageId),
      key: localStorage.getItem('ti_eval_key:' + ref.storageId),
      sess: localStorage.getItem(sessKey),
      keys: Object.keys(localStorage).sort(),
    };
  })()`);
  assert.ok(beforeFault.sess && JSON.parse(beforeFault.sess).responses);

  // Write boundaries for same-datasetId import with changed hash:
  // 1: datasetKey, 2: keyKey, 3: activeDatasetRef (activeDatasetId is unchanged so skipped).
  for (const failAtWrite of [1, 2, 3]) {
    await profMain.eval(`(() => {
      window.__origSetItem = Storage.prototype.setItem;
      let count = 0;
      Storage.prototype.setItem = function(k, v) {
        count += 1;
        if (count === ${failAtWrite}) {
          const err = new DOMException('Quota exceeded (simulated)', 'QuotaExceededError');
          throw err;
        }
        return window.__origSetItem.call(this, k, v);
      };
      return true;
    })()`);
    await profMain.setFile('#import-dataset-input', fileSameIdV2);
    await waitFor(() => profMain.eval(`document.querySelectorAll('.toast-error').length > 0`));
    const afterFault = await profMain.eval(`(() => {
      Storage.prototype.setItem = window.__origSetItem;
      document.querySelectorAll('.toast').forEach(t => t.remove());
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      return {
        ref,
        ds: localStorage.getItem('ti_eval_dataset:' + ref.storageId),
        key: localStorage.getItem('ti_eval_key:' + ref.storageId),
        sess: localStorage.getItem('ti_eval_session:' + ref.storageId),
        keys: Object.keys(localStorage).sort(),
      };
    })()`);
    assert.deepEqual(afterFault.ref, beforeFault.ref, `Write boundary ${failAtWrite}: active ref must stay intact`);
    assert.equal(afterFault.ds, beforeFault.ds, `Write boundary ${failAtWrite}: dataset must stay intact`);
    assert.equal(afterFault.key, beforeFault.key, `Write boundary ${failAtWrite}: answer key must stay intact`);
    assert.equal(afterFault.sess, beforeFault.sess, `Write boundary ${failAtWrite}: session must stay intact`);
    assert.deepEqual(afterFault.keys, beforeFault.keys, `Write boundary ${failAtWrite}: partial keys must be rolled back`);
  }

  // Now allow v2 import with SAME explicit datasetId -> v1 dataset/key/session MUST still remain preserved!
  await profMain.setFile('#import-dataset-input', fileSameIdV2);
  await waitFor(() =>
    profMain.eval(
      `JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref')).datasetHash !== ${JSON.stringify(beforeFault.ref.datasetHash)}`,
    ),
  );
  const v1Preserved = await profMain.eval(`(() => {
    const oldId = ${JSON.stringify(beforeFault.ref.storageId)};
    return {
      ds: localStorage.getItem('ti_eval_dataset:' + oldId),
      key: localStorage.getItem('ti_eval_key:' + oldId),
      sess: localStorage.getItem('ti_eval_session:' + oldId),
    };
  })()`);
  assert.equal(v1Preserved.ds, beforeFault.ds);
  assert.equal(v1Preserved.key, beforeFault.key);
  assert.equal(v1Preserved.sess, beforeFault.sess);

  // XSS payload renders strictly as literal text node via real import path
  const fileXss = path.join(tmpDir, 'xss-dataset.json');
  fs.writeFileSync(
    fileXss,
    JSON.stringify({
      datasetId: 'xss-check',
      evidenceStatus: 'synthetic-example',
      matchedPairs: [
        {
          fixture: 'xss-text',
          pair: 'en-fa',
          sourceHtml: '<p>Say <strong>hi</strong></p>',
          baselineNodeValues: ['<img src=x onerror="window.__xss=1">', '<b>fake</b>'],
          candidateNodeValues: ['<script>window.__xss=2</script>', 'سلام'],
        },
      ],
    }),
    'utf8',
  );
  // Also verify write #4 rollback (activeDatasetId) when switching to a new datasetId.
  const beforeSwitchFault = await profMain.eval(`(() => ({
    ref: localStorage.getItem('ti_eval_active_dataset_ref'),
    activeId: localStorage.getItem('ti_eval_active_dataset_id'),
    keys: Object.keys(localStorage).sort(),
  }))()`);
  await profMain.eval(`(() => {
    window.__origSetItem = Storage.prototype.setItem;
    let count = 0;
    Storage.prototype.setItem = function(k, v) {
      count += 1;
      if (count === 4) {
        throw new DOMException('Quota exceeded on activeDatasetId write', 'QuotaExceededError');
      }
      return window.__origSetItem.call(this, k, v);
    };
    return true;
  })()`);
  await profMain.setFile('#import-dataset-input', fileXss);
  await waitFor(() => profMain.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterSwitchFault = await profMain.eval(`(() => {
    Storage.prototype.setItem = window.__origSetItem;
    document.querySelectorAll('.toast').forEach(t => t.remove());
    return {
      ref: localStorage.getItem('ti_eval_active_dataset_ref'),
      activeId: localStorage.getItem('ti_eval_active_dataset_id'),
      keys: Object.keys(localStorage).sort(),
    };
  })()`);
  assert.deepEqual(afterSwitchFault, beforeSwitchFault, 'Write boundary 4 failure must restore prior dataset pointers and remove new keys');

  await profMain.setFile('#import-dataset-input', fileXss);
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

  // Finding 1: Real two-tab concurrent editing & stale-session protection
  profTabs.setAllowedOrigin(baseUrl);
  const tab2 = await profTabs.openTab();
  tab2.setAllowedOrigin(baseUrl);

  // Scenario 1A: Both tabs open Setup BEFORE any session exists.
  // Tab 1 starts a session and votes; Tab 2 clicks Start from stale Setup -> must NOT overwrite Tab 1!
  await profTabs.send('Page.navigate', { url: baseUrl });
  await tab2.send('Page.navigate', { url: baseUrl });
  await waitFor(() => profTabs.eval(`document.querySelectorAll('.pair-option').length === 3`));
  await waitFor(() => tab2.eval(`document.querySelectorAll('.pair-option').length === 3`));

  await profTabs.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profTabs.eval(`document.querySelectorAll('.alt-card').length === 2`));
  await profTabs.eval(`document.querySelector('[data-focus-id="vote:semantic:A"]').click(); true;`);
  await waitFor(() => profTabs.eval(`document.querySelector('[data-focus-id="vote:semantic:A"]').getAttribute('aria-pressed') === 'true'`));
  const tab1Initial = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );

  // Tab 2 clicks Start from its stale Setup view -> MUST open conflict modal and preserve Tab 1
  await tab2.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => tab2.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  const afterStaleCreate = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  assert.equal(afterStaleCreate.sessionId, tab1Initial.sessionId, 'Stale Setup Start must NOT replace Tab 1 session');
  assert.equal(afterStaleCreate.revision, tab1Initial.revision);

  // Choosing "بارگذاری جلسه موجود" loads Tab 1's session cleanly in Tab 2
  await tab2.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('بارگذاری جلسه موجود')).click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.querySelectorAll('.alt-card').length === 2`));

  // Scenario 1B: Concurrent vote vs stale navigation
  const revBefore = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).revision`,
  );
  await profTabs.eval(`document.querySelector('[data-focus-id="vote:overall:A"]').click(); true;`);
  await waitFor(() =>
    profTabs.eval(
      `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).revision > ${revBefore}`,
    ),
  );
  const savedAfterTab1 = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  const firstCaseId = savedAfterTab1.order[0];
  assert.equal(savedAfterTab1.responses[firstCaseId].votes.overall, 'A');

  // Tab 2 (stale!) clicks Next -> MUST detect conflict and preserve Tab 1's vote!
  await tab2.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'مورد بعدی').click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.querySelectorAll('.conflict-banner').length === 1`));
  const savedAfterStaleTab2 = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  assert.equal(savedAfterStaleTab2.responses[firstCaseId].votes.overall, 'A', 'Stale tab must NOT overwrite Tab 1 vote');
  assert.equal(savedAfterStaleTab2.revision, savedAfterTab1.revision, 'Stale tab must NOT advance revision');

  // Reloading latest in Tab 2 resolves conflict and loads Tab 1's vote
  await tab2.eval(`
    Array.from(document.querySelectorAll('.conflict-banner button')).find(b => b.textContent.includes('بارگذاری آخرین نسخه')).click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.querySelectorAll('.conflict-banner').length === 0`));
  const tab2LoadedVote = await tab2.eval(
    `document.querySelector('[data-focus-id="vote:overall:A"]').getAttribute('aria-pressed')`,
  );
  assert.equal(tab2LoadedVote, 'true');

  // Scenario 1C: Tab 2 opens Reset confirmation; Tab 1 advances session BEFORE Tab 2 confirms!
  await tab2.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'بازنشانی').click();
    true;
  `);
  await waitFor(() => tab2.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  await profTabs.eval(`document.querySelector('[data-focus-id="vote:fluency:B"]').click(); true;`);
  await waitFor(() => profTabs.eval(`document.querySelector('[data-focus-id="vote:fluency:B"]').getAttribute('aria-pressed') === 'true'`));
  const revBeforeResetConfirm = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).revision`,
  );
  await tab2.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('بله، پاک شود')).click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.getElementById('modal-root').innerText.includes('تعارض در حذف جلسه')`));
  const stillSavedAfterStaleReset = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  assert.ok(stillSavedAfterStaleReset, 'Stale reset confirmation must NOT delete Tab 1 newer session');
  assert.equal(stillSavedAfterStaleReset.revision, revBeforeResetConfirm);
  await tab2.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('بارگذاری آخرین نسخه')).click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.getElementById('modal-root').classList.contains('hidden')`));

  // Scenario 1D: Stale tab imports progress after another tab updates storage -> conflict modal, no silent overwrite
  const staleImportFile = path.join(tmpDir, 'stale-tab-import.json');
  fs.writeFileSync(
    staleImportFile,
    JSON.stringify({
      type: 'ti-inline-eval-progress',
      schemaVersion: 1,
      session: { ...stillSavedAfterStaleReset, currentIndex: 2 },
    }),
    'utf8',
  );
  await profTabs.eval(`document.querySelector('[data-focus-id="vote:formatting:A"]').click(); true;`);
  await waitFor(() => profTabs.eval(`document.querySelector('[data-focus-id="vote:formatting:A"]').getAttribute('aria-pressed') === 'true'`));
  const revBeforeStaleImport = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).revision`,
  );
  await tab2.setFile('#import-progress-input', staleImportFile);
  await waitFor(() => tab2.eval(`document.getElementById('modal-root').innerText.includes('تعارض هنگام واردکردن پیشرفت')`));
  const afterStaleImportAttempt = await profTabs.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'))`,
  );
  assert.equal(afterStaleImportAttempt.revision, revBeforeStaleImport, 'Stale progress import must NOT silently overwrite');
  assert.equal(afterStaleImportAttempt.currentIndex, 0);
  await tab2.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.trim() === 'انصراف').click();
    true;
  `);
  await waitFor(() => tab2.eval(`document.getElementById('modal-root').classList.contains('hidden')`));

  // Scenario 2: Persistence failures (quota error & second-write rollback) on reveal, import, create, reset
  const profFail = await launchPageProfile(chromeBin);
  cleanup.add(profFail.cleanup);
  profFail.setAllowedOrigin(baseUrl);
  await profFail.send('Page.navigate', { url: baseUrl });
  await waitFor(() => profFail.eval(`document.querySelectorAll('.pair-option').length === 3`));

  // 2A: Create session fails on 2nd write (activeDatasetId) -> stays on Setup, rolls back session, no success toast
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let n = 0;
    Storage.prototype.setItem = function(k, v) {
      n += 1;
      if (n === 2) throw new DOMException('Quota on 2nd write', 'QuotaExceededError');
      return window.__origSet.call(this, k, v);
    };
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterFailCreate = await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    const toasts = Array.from(document.querySelectorAll('.toast')).map(t => t.className);
    document.querySelectorAll('.toast').forEach(t => t.remove());
    return {
      hasSession: Boolean(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')),
      stillOnSetup: document.querySelectorAll('.pair-option').length === 3,
      anySuccessToast: toasts.some(c => c.includes('toast-success')),
    };
  })()`);
  assert.equal(afterFailCreate.hasSession, false, '2nd-write failure must roll back created session');
  assert.equal(afterFailCreate.stillOnSetup, true);
  assert.equal(afterFailCreate.anySuccessToast, false);

  // Now create session cleanly
  await profFail.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('شروع جلسه ارزیابی جدید')).click();
    true;
  `);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.alt-card').length === 2`));
  const beforeFailReveal = await profFail.eval(
    `localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')`,
  );

  // 2B: Reveal completion fails on 2nd write -> MUST NOT reveal results or leave completed=true!
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let n = 0;
    Storage.prototype.setItem = function(k, v) {
      n += 1;
      if (n === 2) throw new DOMException('Quota on reveal 2nd write', 'QuotaExceededError');
      return window.__origSet.call(this, k, v);
    };
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پایان و نمایش نتایج')).click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  await profFail.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('تأیید و نمایش نتایج')).click();
    true;
  `);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterFailReveal = await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    const raw = localStorage.getItem('ti_eval_session:synthetic-inline-eval-example');
    document.querySelectorAll('.toast').forEach(t => t.remove());
    return {
      rawEqual: raw === ${JSON.stringify(beforeFailReveal)},
      completed: JSON.parse(raw).completed,
      revealedShown: document.body.innerText.includes('نتایج نهایی ارزیابی (آشکارشده)'),
      stillOnEval: document.querySelectorAll('.alt-card').length === 2,
    };
  })()`);
  assert.equal(afterFailReveal.rawEqual, true, '2nd-write failure on reveal must roll back session');
  assert.equal(afterFailReveal.completed, false);
  assert.equal(afterFailReveal.revealedShown, false);
  assert.equal(afterFailReveal.stillOnEval, true);

  // 2C: Progress import fails on 2nd write -> preserves previous valid session & UI, no success toast
  const validImportForFail = path.join(tmpDir, 'valid-import-for-fail.json');
  const prevObj = JSON.parse(beforeFailReveal);
  fs.writeFileSync(
    validImportForFail,
    JSON.stringify({
      type: 'ti-inline-eval-progress',
      schemaVersion: 1,
      session: { ...prevObj, currentIndex: 1 },
    }),
    'utf8',
  );
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let n = 0;
    Storage.prototype.setItem = function(k, v) {
      n += 1;
      if (n === 2) throw new DOMException('Quota on import 2nd write', 'QuotaExceededError');
      return window.__origSet.call(this, k, v);
    };
    return true;
  })()`);
  await profFail.setFile('#import-progress-input', validImportForFail);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterFailImport = await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    const toasts = Array.from(document.querySelectorAll('.toast')).map(t => t.className);
    document.querySelectorAll('.toast').forEach(t => t.remove());
    return {
      rawEqual: localStorage.getItem('ti_eval_session:synthetic-inline-eval-example') === ${JSON.stringify(beforeFailReveal)},
      stillCase1: document.body.innerText.includes('مورد 1 از 4'),
      anySuccessToast: toasts.some(c => c.includes('toast-success')),
    };
  })()`);
  assert.equal(afterFailImport.rawEqual, true);
  assert.equal(afterFailImport.stillCase1, true);
  assert.equal(afterFailImport.anySuccessToast, false);

  // 2D: Reset fails on removeItem -> preserves session & never reports reset success
  await profFail.eval(`(() => {
    window.__origRm = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function() {
      throw new DOMException('Remove blocked', 'SecurityError');
    };
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'بازنشانی').click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`!document.getElementById('modal-root').classList.contains('hidden')`));
  await profFail.eval(`
    Array.from(document.querySelectorAll('#modal-root button')).find(b => b.textContent.includes('بله، پاک شود')).click();
    true;
  `);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterFailReset = await profFail.eval(`(() => {
    Storage.prototype.removeItem = window.__origRm;
    return {
      stillSaved: localStorage.getItem('ti_eval_session:synthetic-inline-eval-example') === ${JSON.stringify(beforeFailReveal)},
      stillOnEval: document.querySelectorAll('.alt-card').length === 2,
    };
  })()`);
  assert.equal(afterFailReset.stillSaved, true);
  assert.equal(afterFailReset.stillOnEval, true);

  // Regression: unsaved draft note after one-shot QuotaExceededError MUST stay visible AND reconcile on next vote
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let thrown = false;
    Storage.prototype.setItem = function(k, v) {
      if (!thrown && k.startsWith('ti_eval_session:')) {
        thrown = true;
        throw new DOMException('One-shot note quota error', 'QuotaExceededError');
      }
      return window.__origSet.call(this, k, v);
    };
    const ta = document.querySelector('.notes-input');
    ta.value = 'retained-draft-note';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelector('[data-focus-id="vote:semantic:A"]').click();
    return true;
  })()`);
  await waitFor(() =>
    profFail.eval(`document.querySelector('[data-focus-id="vote:semantic:A"]').getAttribute('aria-pressed') === 'true'`),
  );
  const noteAfterVote = await profFail.eval(`(() => {
    const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
    const cid = sess.order[sess.currentIndex];
    return {
      textareaVal: document.querySelector('.notes-input').value,
      persistedNote: sess.responses[cid]?.notes ?? null,
      vote: sess.responses[cid]?.votes?.semantic ?? null,
    };
  })()`);
  assert.deepEqual(noteAfterVote, {
    textareaVal: 'retained-draft-note',
    persistedNote: 'retained-draft-note',
    vote: 'A',
  });

  // Regression: failed clear-case MUST preserve the draft note; successful clear-case removes it
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let thrown = false;
    Storage.prototype.setItem = function(k, v) {
      if (!thrown && k.startsWith('ti_eval_session:')) {
        thrown = true;
        throw new DOMException('One-shot clear quota error', 'QuotaExceededError');
      }
      return window.__origSet.call(this, k, v);
    };
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پاک‌کردن پاسخ این مورد')).click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterFailedClear = await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    document.querySelectorAll('.toast').forEach(t => t.remove());
    return document.querySelector('.notes-input').value;
  })()`);
  assert.equal(afterFailedClear, 'retained-draft-note');

  // Regression: double-clicking Skip, Next, and Previous synchronously MUST advance only ONE case!
  await profFail.eval(`(() => {
    const skipBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'رد کردن فعلاً');
    skipBtn.click();
    skipBtn.click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.body.innerText.includes('مورد 2 از 4')`));
  const afterDoubleSkip = await profFail.eval(`(() => {
    const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
    return {
      currentIndex: sess.currentIndex,
      skippedCount: Object.values(sess.responses).filter(r => r.skipped).length,
      firstSkipped: Boolean(sess.responses[sess.order[0]]?.skipped),
      secondSkipped: Boolean(sess.responses[sess.order[1]]?.skipped),
    };
  })()`);
  assert.deepEqual(afterDoubleSkip, {
    currentIndex: 1,
    skippedCount: 1,
    firstSkipped: true,
    secondSkipped: false,
  });

  // Double-click Next synchronously from case 2 -> advances to case 3 (index 2) ONLY
  await profFail.eval(`(() => {
    const nextBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'مورد بعدی');
    nextBtn.click();
    nextBtn.click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.body.innerText.includes('مورد 3 از 4')`));
  const afterDoubleNext = await profFail.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).currentIndex`,
  );
  assert.equal(afterDoubleNext, 2, 'Double-click Next must advance only one case');

  // Double-click Previous synchronously from case 3 -> moves to case 2 (index 1) ONLY
  await profFail.eval(`(() => {
    const prevBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'مورد قبلی');
    prevBtn.click();
    prevBtn.click();
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.body.innerText.includes('مورد 2 از 4')`));
  const afterDoublePrev = await profFail.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example')).currentIndex`,
  );
  assert.equal(afterDoublePrev, 1, 'Double-click Previous must move back only one case');

  // Regression: rapid "A" -> "AB" input events with QuotaExceededError on latest-draft write
  // followed by a vote and reload MUST preserve "AB" (never regressing to "A").
  await profFail.eval(`(() => {
    window.__origSet = Storage.prototype.setItem;
    let thrown = false;
    Storage.prototype.setItem = function(k, v) {
      if (!thrown && k.startsWith('ti_eval_session:')) {
        thrown = true;
        throw new DOMException('Latest draft quota error', 'QuotaExceededError');
      }
      return window.__origSet.call(this, k, v);
    };
    const ta = document.querySelector('.notes-input');
    ta.value = 'A';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.value = 'AB';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => profFail.eval(`document.querySelectorAll('.toast-error').length > 0`));
  await profFail.eval(`(() => {
    Storage.prototype.setItem = window.__origSet;
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelector('[data-focus-id="vote:fluency:B"]').click();
    return true;
  })()`);
  await waitFor(() =>
    profFail.eval(`document.querySelector('[data-focus-id="vote:fluency:B"]').getAttribute('aria-pressed') === 'true'`),
  );
  const rapidNoteAfterVote = await profFail.eval(`(() => {
    const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
    const cid = sess.order[sess.currentIndex];
    return {
      textareaVal: document.querySelector('.notes-input').value,
      persistedNote: sess.responses[cid]?.notes ?? null,
      vote: sess.responses[cid]?.votes?.fluency ?? null,
    };
  })()`);
  assert.deepEqual(rapidNoteAfterVote, {
    textareaVal: 'AB',
    persistedNote: 'AB',
    vote: 'B',
  });
  await profFail.send('Page.reload', { ignoreCache: true });
  await waitFor(() =>
    profFail.eval(`document.querySelector('.notes-input')?.value === 'AB'`),
  );
  const rapidNoteAfterReload = await profFail.eval(`(() => {
    const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
    const cid = sess.order[sess.currentIndex];
    return {
      textareaVal: document.querySelector('.notes-input').value,
      persistedNote: sess.responses[cid]?.notes ?? null,
      vote: sess.responses[cid]?.votes?.fluency ?? null,
    };
  })()`);
  assert.deepEqual(rapidNoteAfterReload, {
    textareaVal: 'AB',
    persistedNote: 'AB',
    vote: 'B',
  });

  // Empty-string edit clears the persisted note cleanly
  await profFail.eval(`(() => {
    const ta = document.querySelector('.notes-input');
    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() =>
    profFail.eval(`(() => {
      const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
      return sess.responses[sess.order[sess.currentIndex]]?.notes === '';
    })()`),
  );

  // Check intentional clear-case on case 1 removes persisted & draft note cleanly
  await profFail.eval(`document.querySelectorAll('.case-chip')[0].click(); true;`);
  await waitFor(() => profFail.eval(`document.body.innerText.includes('مورد 1 از 4')`));
  await profFail.eval(`
    Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('پاک‌کردن پاسخ این مورد')).click();
    true;
  `);
  await waitFor(() => profFail.eval(`document.querySelector('.notes-input').value === ''`));
  const clearedPersisted = await profFail.eval(`(() => {
    const sess = JSON.parse(localStorage.getItem('ti_eval_session:synthetic-inline-eval-example'));
    return sess.responses[sess.order[0]]?.notes;
  })()`);
  assert.equal(clearedPersisted, '');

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

  await profA.eval(`(() => {
    const groups = document.querySelectorAll('.vote-row');
    groups[0].querySelectorAll('.vote-btn')[0].click();
    groups[1].querySelectorAll('.vote-btn')[1].click();
    groups[2].querySelectorAll('.vote-btn')[2].click();
    groups[3].querySelectorAll('.vote-btn')[0].click();
    const ta = document.querySelector('.notes-input');
    ta.value = 'cross-profile note';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() =>
    profA.eval(`(() => {
      const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
      const sess = ref && JSON.parse(localStorage.getItem('ti_eval_session:' + ref.storageId));
      const resp = sess && sess.responses[sess.order[0]];
      return Boolean(resp && resp.votes.overall === 'A' && resp.notes === 'cross-profile note');
    })()`),
  );
  const snapA = await profA.eval(`(() => {
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    const session = JSON.parse(localStorage.getItem('ti_eval_session:' + ref.storageId));
    const boxes = document.querySelectorAll('.text-render-box');
    return { dsId: ref.datasetId, storageId: ref.storageId, session, displayedA: boxes[1].textContent, displayedB: boxes[2].textContent };
  })()`);

  // Invalid progress import preserves active session
  fs.writeFileSync(
    fileBad,
    JSON.stringify({
      type: 'ti-inline-eval-progress',
      schemaVersion: 1,
      session: { ...snapA.session, completed: 'bad' },
    }),
    'utf8',
  );
  await profA.setFile('#import-progress-input', fileBad);
  await waitFor(() => profA.eval(`document.querySelectorAll('.toast-error').length > 0`));
  const afterBad = await profA.eval(
    `JSON.parse(localStorage.getItem('ti_eval_session:' + ${JSON.stringify(snapA.storageId)}))`,
  );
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
    const ref = JSON.parse(localStorage.getItem('ti_eval_active_dataset_ref'));
    const session = JSON.parse(localStorage.getItem('ti_eval_session:' + ref.storageId));
    const boxes = document.querySelectorAll('.text-render-box');
    return { dsId: ref.datasetId, session, displayedA: boxes[1].textContent, displayedB: boxes[2].textContent };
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

  for (const prof of [profMain, profA, profB, profTabs, tab2]) {
    assert.deepEqual(prof.externalUrls, []);
    assert.deepEqual(prof.runtimeErrors, []);
    assert.deepEqual(prof.consoleErrors, []);
  }

  return {
    status: 'PASS',
    chromeBin,
    externalNetworkRequests: 0,
    runtimeErrors: 0,
    consoleErrors: 0,
    blindingAndExplicitRevealVerified: true,
    crossTabConcurrencyProtectionVerified: true,
    failureSafeDatasetImportVerified: true,
    quotedAttributeRenderingVerified: true,
    emptyPairSelectionVerified: true,
    keyboardFocusPreservationVerified: true,
    modalFocusTrapAndRestoreVerified: true,
    rtlLtrFormattingAndResponsiveVerified: true,
    xssLiteralTextSafetyVerified: true,
    corruptLocalStorageRecoveryVerified: true,
    crossProfilePortabilityVerified: true,
    strictMarkerLeakCliAndBrowserVerified: true,
    skipResumeConsistencyVerified: true,
    partialInitCleanupVerified: true,
    unsavedNoteReconciliationVerified: true,
    staleRelativeNavigationGuardVerified: true,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node verify-browser.mjs [--chrome-bin <path>]');
    return;
  }

  const cleanup = createCleanupStack();
  try {
    const result = await runVerification(opts, cleanup);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await cleanup.runAll();
  }
}

main().catch((err) => {
  console.error('verify-browser FAILED:', err);
  process.exit(1);
});
