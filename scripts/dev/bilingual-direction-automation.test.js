import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execPath } from 'node:process';
import {
  createBoundedRequests, createCancellation, createWallClockDeadline, reserveOutput, runBoundedProcess, triggerAndVerifyStart, waitForHarnessReady, waitForSocketOpen,
} from './bilingual-direction-benchmark/lifecycle.mjs';

const fakeTimers = () => {
  let id = 0;
  const jobs = new Map();
  return {
    timers: {
      setTimeout(callback) { const key = ++id; jobs.set(key, callback); return key; },
      clearTimeout(key) { jobs.delete(key); },
    },
    fire(key = jobs.keys().next().value) { const callback = jobs.get(key); jobs.delete(key); callback?.(); },
    first() { return jobs.keys().next().value; },
    callback(key) { return jobs.get(key); },
    get size() { return jobs.size; },
  };
};

afterEach(() => vi.useRealTimers());

describe('bilingual automation lifecycle', () => {
  it('waits for readiness marker then verifies click changed status to Running', async () => {
    let checks = 0;
    const evaluate = async expression => {
      if (expression.includes('bilingualDirectionReady') && !expression.includes('.click()')) return ++checks === 2;
      return 'Running';
    };
    vi.useFakeTimers();
    const ready = waitForHarnessReady(evaluate, 'Chrome');
    await vi.advanceTimersByTimeAsync(250);
    await ready;
    await expect(triggerAndVerifyStart(evaluate, 'Chrome')).resolves.toBeUndefined();
  });

  it('rejects when click did not start execution', async () => {
    await expect(triggerAndVerifyStart(async () => 'Idle', 'Firefox'))
      .rejects.toThrow('Firefox benchmark did not start after click (status: Idle).');
  });

  it('does not start a deadline operation after the wall clock has expired', async () => {
    vi.useFakeTimers();
    const deadline = createWallClockDeadline(50, 'capture');
    const operation = vi.fn(() => Promise.resolve());
    vi.setSystemTime(Date.now() + 51);
    await expect(deadline.run(operation, 'target discovery'))
      .rejects.toThrow('capture deadline expired during target discovery.');
    expect(operation).not.toHaveBeenCalled();
  });

  it('bounds commands, removes timed-out entries, and ignores late responses', async () => {
    const clock = fakeTimers();
    let sent;
    const requests = createBoundedRequests({ send: message => { sent = message; }, timeoutMs: 50, timers: clock.timers });
    const command = requests.request('Runtime.evaluate');
    clock.fire();
    await expect(command).rejects.toThrow('Runtime.evaluate timed out after 50 ms.');
    expect(requests.pendingCount).toBe(0);
    requests.receive({ id: sent.id, result: 'too late' });
    expect(requests.pendingCount).toBe(0);
    expect(clock.size).toBe(0);
  });

  it('cleans up on reply and rejects pending commands on disconnect', async () => {
    const clock = fakeTimers();
    const requests = createBoundedRequests({ send() {}, timers: clock.timers });
    const reply = requests.request('one');
    requests.receive({ id: 1, result: 42 });
    await expect(reply).resolves.toBe(42);
    expect(clock.size).toBe(0);
    const pending = requests.request('two');
    requests.fail(new Error('socket closed'));
    await expect(pending).rejects.toThrow('socket closed');
    expect(requests.pendingCount).toBe(0);
    expect(clock.size).toBe(0);
  });

  it('bounds connection establishment and removes socket listeners on timeout', async () => {
    vi.useFakeTimers();
    const listeners = new Map();
    const socket = {
      readyState: 0,
      addEventListener(name, callback) { listeners.set(name, callback); },
      removeEventListener(name) { listeners.delete(name); },
    };
    const connecting = waitForSocketOpen(socket, 100);
    const rejected = expect(connecting).rejects.toThrow('Automation socket connection timed out after 100 ms.');
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(listeners.size).toBe(0);
  });

  it('cancels an isolated active child and removes signal listeners', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    const running = runBoundedProcess(execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore', timeoutMs: 5000, signal: cancellation.signal,
    });
    signals.emit('SIGINT');
    await expect(running).rejects.toThrow('Benchmark interrupted (SIGINT).');
    expect(cancellation.signal.aborted).toBe(true);
    cancellation.dispose();
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('cancels active report work on SIGTERM and prevents a later stage', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    const report = runBoundedProcess(execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore', timeoutMs: 5000, signal: cancellation.signal,
    });
    signals.emit('SIGTERM');
    await expect(report).rejects.toThrow('Benchmark interrupted (SIGTERM).');
    expect(() => cancellation.throwIfCancelled()).toThrow('Benchmark interrupted (SIGTERM).');
    cancellation.dispose();
  });

  it('interrupts a pending browser-startup wait before starting capture', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    let captureStarted = false;
    const startup = cancellation.race(new Promise(() => {}));
    signals.emit('SIGINT');
    await expect(startup).rejects.toThrow('Benchmark interrupted (SIGINT).');
    try { cancellation.throwIfCancelled(); captureStarted = true; } catch { /* expected cancellation */ }
    expect(captureStarted).toBe(false);
    cancellation.dispose();
  });

  it('does not start an async startup operation after cancellation and observes prestarted rejection', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    const operation = vi.fn(() => Promise.reject(new Error('late failure')));
    signals.emit('SIGINT');
    await expect(cancellation.race(operation)).rejects.toThrow('Benchmark interrupted (SIGINT).');
    expect(operation).not.toHaveBeenCalled();
    await expect(cancellation.race(Promise.reject(new Error('already started'))))
      .rejects.toThrow('Benchmark interrupted (SIGINT).');
    cancellation.dispose();
  });

  it('propagates cancellation from worker-discovery retry instead of retrying', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    let requests = 0;
    const discover = async () => {
      requests++;
      try {
        await cancellation.race(() => new Promise(() => {}));
      } catch {
        cancellation.throwIfCancelled();
      }
    };
    const retry = discover();
    signals.emit('SIGTERM');
    await expect(retry).rejects.toThrow('Benchmark interrupted (SIGTERM).');
    expect(requests).toBe(1);
    cancellation.dispose();
  });

  it('reserves concurrent output names exclusively without touching existing artifacts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'benchmark-reservation-'));
    const lock = join(directory, 'capture.json.lock');
    const artifact = join(directory, 'capture.json');
    try {
      await writeFile(artifact, 'keep');
      const release = await reserveOutput(lock);
      await expect(reserveOutput(lock)).rejects.toMatchObject({ code: 'EEXIST' });
      await release();
      await release();
      await expect(access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(artifact, 'utf8')).toBe('keep');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('creates missing reservation parents and releases exclusive output names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'benchmark-reservation-'));
    const lock = join(root, 'nested', 'captures', 'capture.json.lock');
    try {
      await expect(access(join(root, 'nested'))).rejects.toMatchObject({ code: 'ENOENT' });
      const release = await reserveOutput(lock);
      await expect(reserveOutput(lock)).rejects.toMatchObject({ code: 'EEXIST' });
      await release();
      await expect(access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['timeout-first', 'cancellation-first'])('uses one process termination sequence (%s)', async order => {
    const clock = fakeTimers();
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    const child = new EventEmitter();
    child.pid = 1234;
    const sent = [];
    const running = runBoundedProcess('fake', [], {
      signal: cancellation.signal, timeoutMs: 10, timers: clock.timers,
      spawnProcess: () => child, killProcess: (_pid, signal) => sent.push(signal),
    });
    const timeout = clock.first();
    const timeoutCallback = clock.callback(timeout);
    if (order === 'timeout-first') {
      clock.fire(timeout);
      signals.emit('SIGINT');
    } else {
      signals.emit('SIGINT');
      timeoutCallback();
    }
    expect(sent).toEqual(['SIGTERM']);
    const escalation = clock.first();
    clock.fire(escalation);
    await expect(running).rejects.toThrow(order === 'timeout-first' ? 'exceeded its 10 ms deadline' : 'Benchmark interrupted (SIGINT).');
    expect(sent).toEqual(['SIGTERM', 'SIGKILL']);
    expect(clock.size).toBe(0);
    cancellation.dispose();
  });

  it('escalates the process group after the leader closes during cancellation grace', async () => {
    const clock = fakeTimers();
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    const child = new EventEmitter();
    child.pid = 1234;
    const sent = [];
    const running = runBoundedProcess('fake', [], {
      signal: cancellation.signal, timeoutMs: 10, timers: clock.timers,
      spawnProcess: () => child, killProcess: (_pid, signal) => sent.push(signal),
    });
    let settled = false;
    running.catch(() => { settled = true; });
    signals.emit('SIGINT');
    child.emit('close', null);
    expect(settled).toBe(false);
    expect(sent).toEqual(['SIGTERM']);
    clock.fire(clock.first());
    await expect(running).rejects.toThrow('Benchmark interrupted (SIGINT).');
    expect(sent).toEqual(['SIGTERM', 'SIGKILL']);
    cancellation.dispose();
  });

  it('does not report success when cancellation arrives during final cleanup', async () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    let finishCleanup;
    const cleanup = new Promise(resolve => { finishCleanup = resolve; });
    const ending = cleanup.then(() => cancellation.throwIfCancelled());
    signals.emit('SIGINT');
    finishCleanup();
    await expect(ending).rejects.toThrow('Benchmark interrupted (SIGINT).');
    cancellation.dispose();
  });

  it('preserves successful completion and timeout behavior', async () => {
    await expect(runBoundedProcess(execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', timeoutMs: 1000 }))
      .resolves.toBe(0);
    await expect(runBoundedProcess(execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', timeoutMs: 20 }))
      .rejects.toThrow('exceeded its 20 ms deadline');
  });

  it('ignores repeated cancellation and disposes listeners idempotently', () => {
    const signals = new EventEmitter();
    const cancellation = createCancellation(signals);
    signals.emit('SIGTERM');
    signals.emit('SIGINT');
    expect(cancellation.signal.reason.message).toBe('Benchmark interrupted (SIGTERM).');
    cancellation.dispose();
    cancellation.dispose();
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });
});
