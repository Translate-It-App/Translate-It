import { describe, expect, it } from 'vitest';
import { createRunLifecycle } from './bilingual-direction-benchmark/run-lifecycle.mjs';

function harness() {
  const button = { disabled: false };
  const status = { textContent: '' };
  const output = { textContent: '' };
  return { button, status, output, run: createRunLifecycle({ button, status, output }) };
}

describe('bilingual direction harness run lifecycle', () => {
  it('claims the run synchronously, blocks overlapping clicks through cleanup, and publishes only after cleanup', async () => {
    const h = harness();
    let finishCleanup;
    globalThis.bilingualDirectionCapture = { stale: true };

    const first = h.run(async () => {
      expect(h.button.disabled).toBe(true);
      expect(h.status.textContent).toBe('Running');
      expect(globalThis.bilingualDirectionCapture).toBeUndefined();
      await new Promise(resolve => { finishCleanup = resolve; });
      return { fresh: true };
    });

    expect(h.button.disabled).toBe(true);
    expect(h.status.textContent).toBe('Running');
    await h.run(async () => ({ overlapping: true }));
    expect(globalThis.bilingualDirectionCapture).toBeUndefined();

    finishCleanup();
    await first;
    expect(globalThis.bilingualDirectionCapture).toEqual({ fresh: true });
    expect(h.status.textContent).toBe('Complete');
    expect(h.button.disabled).toBe(false);
  });

  it.each(['snapshot', 'restoration'])('clears stale results and permits retry after %s failure', async failure => {
    const h = harness();
    globalThis.bilingualDirectionCapture = { stale: true };
    await h.run(async () => {
      if (failure === 'snapshot') throw new Error('snapshot failed');
      throw new Error('restoration failed');
    });

    expect(globalThis.bilingualDirectionCapture).toBeUndefined();
    expect(h.status.textContent).toMatch(/^Benchmark failed:/);
    expect(h.button.disabled).toBe(false);

    await h.run(async () => ({ retried: true }));
    expect(globalThis.bilingualDirectionCapture).toEqual({ retried: true });
    expect(h.status.textContent).toBe('Complete');
  });
});
