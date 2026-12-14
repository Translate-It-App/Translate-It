import { spawn } from 'node:child_process';
import { mkdir, open, rm, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import process from 'node:process';

export function withDeadline(promise, timeoutMs, message, timers = globalThis) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = timers.setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

export function createWallClockDeadline(timeoutMs, stage) {
  const end = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, end - Date.now());
  return {
    run(operationCallback, operation) {
      const ms = remaining();
      if (!ms) return Promise.reject(new Error(`${stage} deadline expired during ${operation}.`));
      return withDeadline(Promise.resolve().then(operationCallback), ms, `${stage} deadline expired during ${operation}.`);
    },
    sleep(ms, operation) {
      const left = remaining();
      if (!left) return Promise.reject(new Error(`${stage} deadline expired during ${operation}.`));
      return withDeadline(new Promise(resolve => setTimeout(resolve, Math.min(ms, left))), left,
        `${stage} deadline expired during ${operation}.`);
    },
  };
}

export function createBoundedRequests({ send, timeoutMs = 10000, timers = globalThis }) {
  let nextId = 0;
  let closed;
  const pending = new Map();
  const rejectAll = error => {
    closed ??= error;
    for (const entry of pending.values()) {
      timers.clearTimeout(entry.timer);
      entry.reject(closed);
    }
    pending.clear();
  };
  return {
    request(method, params = {}) {
      if (closed) return Promise.reject(closed);
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = timers.setTimeout(() => {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          reject(new Error(`${method} timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try { send({ id, method, params }); }
        catch (error) {
          timers.clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    },
    receive(message) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      timers.clearTimeout(entry.timer);
      message.error ? entry.reject(new Error(message.error.message ?? String(message.error)))
        : entry.resolve(message.result);
    },
    fail(error = new Error('Automation connection closed.')) { rejectAll(error); },
    get pendingCount() { return pending.size; },
  };
}

export function waitForSocketOpen(socket, timeoutMs = 10000) {
  if (socket.readyState === 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeEventListener('open', open);
      socket.removeEventListener('error', error);
      socket.removeEventListener('close', close);
    };
    const open = () => { cleanup(); resolve(); };
    const error = () => { cleanup(); reject(new Error('Automation socket connection failed.')); };
    const close = () => { cleanup(); reject(new Error('Automation socket closed before connecting.')); };
    timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Automation socket connection timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
    socket.addEventListener('open', open);
    socket.addEventListener('error', error);
    socket.addEventListener('close', close);
  });
}

export async function waitForHarnessReady(evaluate, browser, { timeoutMs = 30000, intervalMs = 250 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evaluate('window.bilingualDirectionReady === true') === true) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, Math.max(0, end - Date.now()))));
  }
  throw new Error(`${browser} benchmark harness did not become ready within ${timeoutMs} ms.`);
}

export async function triggerAndVerifyStart(evaluate, browser) {
  const status = await evaluate("window.bilingualDirectionReady === true ? (document.querySelector('#run')?.click(), document.querySelector('#status')?.textContent) : null");
  if (status !== 'Running') {
    throw new Error(`${browser} benchmark did not start after click (status: ${status ?? 'missing or harness not ready'}).`);
  }
}

export async function fetchJson(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await (async () => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
      return response.json();
    })();
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`HTTP request timed out after ${timeoutMs} ms (fetch/decode stage): ${url}`);
    throw error;
  }
  finally { clearTimeout(timer); }
}

export async function fetchBounded(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await withDeadline(fetch(url, { signal: controller.signal }), timeoutMs,
      `HTTP request timed out after ${timeoutMs} ms: ${url}`);
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`HTTP request timed out after ${timeoutMs} ms: ${url}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function createCancellation(source = process) {
  const controller = new AbortController();
  const cancel = signal => {
    if (!controller.signal.aborted) controller.abort(new Error(`Benchmark interrupted (${signal}).`));
  };
  const onInterrupt = () => cancel('SIGINT');
  const onTerminate = () => cancel('SIGTERM');
  source.on('SIGINT', onInterrupt);
  source.on('SIGTERM', onTerminate);
  return {
    signal: controller.signal,
    throwIfCancelled() {
      if (controller.signal.aborted) throw controller.signal.reason;
    },
    race(operation) {
      if (controller.signal.aborted) {
        if (typeof operation !== 'function') Promise.resolve(operation).catch(() => {});
        return Promise.reject(controller.signal.reason);
      }
      const promise = typeof operation === 'function' ? Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return operation();
      }) : Promise.resolve(operation);
      let listener;
      return Promise.race([promise, new Promise((_, reject) => {
        listener = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', listener, { once: true });
      })]).finally(() => controller.signal.removeEventListener('abort', listener));
    },
    dispose() {
      source.removeListener('SIGINT', onInterrupt);
      source.removeListener('SIGTERM', onTerminate);
    },
  };
}

export async function reserveOutput(lockPath) {
  await mkdir(dirname(lockPath), { recursive: true });
  const handle = await open(lockPath, 'wx');
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try { await handle.close(); }
    finally { await unlink(lockPath); }
  };
}

export async function acquireRunResources({ cancellation, reserve, checkArtifacts, createProfile }) {
  let releaseReservation;
  let profile;
  try {
    cancellation.throwIfCancelled();
    releaseReservation = await reserve();
    cancellation.throwIfCancelled();
    await checkArtifacts();
    cancellation.throwIfCancelled();
    profile = await createProfile();
    cancellation.throwIfCancelled();
    return { releaseReservation, profile };
  } catch (error) {
    try { await rm(profile, { recursive: true, force: true }); } catch { /* preserve setup error */ }
    try { await releaseReservation?.(); } catch { /* preserve setup error */ }
    throw error;
  }
}

export function runBoundedProcess(command, args, {
  cwd, stdio = 'inherit', timeoutMs = 10 * 60 * 1000, signal,
  spawnProcess = spawn, killProcess = process.kill, timers = globalThis,
} = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const detached = process.platform !== 'win32';
  const child = spawnProcess(command, args, { cwd, stdio, detached });
  let timeout;
  let killTimer;
  return new Promise((resolve, reject) => {
    let settled = false;
    let terminalReason;
    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timeout);
      timers.clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      error ? reject(error) : resolve(code);
    };
    const killGroup = signalName => {
      try { killProcess(detached ? -child.pid : child.pid, signalName); } catch { /* process group already exited */ }
    };
    const terminate = reason => {
      if (terminalReason || settled) return;
      terminalReason = reason;
      timers.clearTimeout(timeout);
      killGroup('SIGTERM');
      killTimer = timers.setTimeout(() => {
        killGroup('SIGKILL');
        finish(terminalReason);
      }, 1500);
    };
    const onAbort = () => {
      terminate(signal.reason ?? new Error('Benchmark interrupted.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.once('error', error => { if (!terminalReason) finish(error); });
    child.once('close', code => { if (!terminalReason) finish(null, code); });
    if (!terminalReason) timeout = timers.setTimeout(() => {
      terminate(new Error(`${command} exceeded its ${timeoutMs} ms deadline during process execution.`));
    }, timeoutMs);
  });
}
