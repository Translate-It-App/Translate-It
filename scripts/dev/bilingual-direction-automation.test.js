import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBoundedRequests, createWallClockDeadline, triggerAndVerifyStart, waitForHarnessReady, waitForSocketOpen,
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
});
