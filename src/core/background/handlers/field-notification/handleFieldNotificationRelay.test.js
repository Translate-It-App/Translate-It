import { beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { clearFieldNotificationFrame, handleFieldNotificationRelay } from './handleFieldNotificationRelay.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const { forward, probe } = vi.hoisted(() => ({ forward: vi.fn(), probe: vi.fn() }));
vi.mock('webextension-polyfill', () => ({
  default: {
    webNavigation: { onCommitted: { addListener: vi.fn() }, onErrorOccurred: { addListener: vi.fn() } },
    tabs: {
      sendMessage: (...args) => args[1].action === 'page-translate-frame-probe' ? probe(...args) : forward(...args),
      onRemoved: { addListener: vi.fn() },
    },
  },
}));

const commit = browser.webNavigation.onCommitted.addListener.mock.calls[0][0];

describe('Field notification trusted relay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forward.mockResolvedValue({ success: true });
    probe.mockImplementation(async (_tabId, _message, { frameId }) => ({
      documentToken: { 10: 'doc-b', 56: 'nested-doc', 62: 'other-doc' }[frameId] ?? 'doc-a',
    }));
  });

  const sender = (tab, frameId) => ({ tab: { id: tab }, frameId });
  const event = (kind, revision, extra = {}) => ({
    kind, documentToken: 'doc-a', operationId: 'op-a', id: 'field-op-a',
    revision, message: 'Translating', type: 'status', persistent: true, ...extra,
  });

  it('forwards create, update, and dismiss with browser-derived frame identity and revisions', async () => {
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(810, 7));
    await handleFieldNotificationRelay({ data: event('update', 2, { message: 'Done', type: 'success', persistent: false }) }, sender(810, 7));
    expect(forward).toHaveBeenCalledTimes(2);
    expect(forward.mock.calls[0][1].data).toMatchObject({ kind: 'show', sourceFrameId: 7, revision: 1 });
    expect(forward.mock.calls[1][1].data).toMatchObject({ kind: 'update', sourceFrameId: 7, revision: 2 });
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(810, 0));
    expect(forward).toHaveBeenCalledTimes(3);
    expect(forward.mock.calls[2][1]).toMatchObject({
      action: MessageActions.FIELD_NOTIFICATION_RELAY,
      data: { kind: 'update', message: 'Done', type: 'success', id: 'field-op-a', sourceFrameId: 7, revision: 2 },
    });
    await handleFieldNotificationRelay({ data: event('dismiss', 3) }, sender(810, 7));
    expect(forward.mock.calls.at(-1)[1].data.kind).toBe('dismiss');
  });

  it('keeps frame identities and operation ownership isolated for dismissals', async () => {
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(811, 0));
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(811, 9));
    await handleFieldNotificationRelay({ data: event('show', 1, { documentToken: 'doc-b', operationId: 'op-b', id: 'field-op-b' }) }, sender(811, 10));
    await handleFieldNotificationRelay({ data: event('dismiss', 2) }, sender(811, 9));
    expect(forward.mock.calls.map(call => call[1].data.kind)).toEqual(['show', 'show', 'dismiss']);
    expect(forward.mock.calls[2][1].data.id).toBe('field-op-a');
  });

  it('allows nested inherited frames and preserves independent identical operations', async () => {
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(814, 0));
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(814, 55));
    await handleFieldNotificationRelay({
      data: event('show', 1, { documentToken: 'nested-doc', operationId: 'nested-op', id: 'nested-toast' }),
    }, sender(814, 56));
    expect(forward).toHaveBeenCalledTimes(2);
    expect(forward.mock.calls.map(call => call[1].data.sourceFrameId)).toEqual([55, 56]);
    expect(forward.mock.calls.map(call => call[1].data.message)).toEqual(['Translating', 'Translating']);
  });

  it('cleans only the removed frame and never replays state after the host expiry', async () => {
    vi.useFakeTimers();
    try {
      await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(815, 0));
      await handleFieldNotificationRelay({ data: event('show', 1) }, sender(815, 61));
      await handleFieldNotificationRelay({
        data: event('show', 1, { documentToken: 'other-doc', operationId: 'other-op', id: 'other-id' }),
      }, sender(815, 62));
      clearFieldNotificationFrame(815, 61);
      expect(forward.mock.calls.at(-1)[1].data).toMatchObject({
        kind: 'dismiss', sourceFrameId: 61, id: 'field-op-a', revision: 2,
      });

      await vi.advanceTimersByTimeAsync(211_000);
      const beforeReady = forward.mock.calls.length;
      await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(815, 0));
      expect(forward).toHaveBeenCalledTimes(beforeReady);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['removed', 'replaced'])('only replays live notifications when a source frame was %s without cleanup', async (change) => {
    const tabId = change === 'removed' ? 822 : 823;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 67));
    await handleFieldNotificationRelay({ data: event('show', 1, {
      id: 'live-toast', type: 'info', persistent: false, duration: 4000,
    }) }, sender(tabId, 68));
    const live = forward.mock.calls[1][1].data;
    probe.mockImplementation(async (_tabId, _message, { frameId }) => {
      if (frameId === 67 && change === 'removed') throw new Error('No receiving frame');
      return { documentToken: frameId === 67 ? 'replacement' : 'doc-a' };
    });

    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));

    expect(forward.mock.calls.slice(2).map(([, { data }]) => data)).toEqual([live]);
  });

  it('keeps BFCache documents usable across frame cleanup and resumes their lifecycle', async () => {
    const route = sender(816, 63);
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    await handleFieldNotificationRelay({
      data: { kind: 'suspend', documentToken: 'doc-a' },
    }, route);
    commit({ tabId: 816, frameId: 0 });
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(816, 0));
    expect(await handleFieldNotificationRelay({ data: event('update', 99) }, route))
      .toEqual({ success: true, stale: true });
    expect(forward).toHaveBeenCalledTimes(1);

    expect(await handleFieldNotificationRelay({
      data: { kind: 'resume', documentToken: 'doc-a' },
    }, route)).toEqual({ success: true });
    expect(await handleFieldNotificationRelay({
      data: event('update', 2, { message: 'Restored' }),
    }, route)).toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data.message).toBe('Restored');
  });

  it.each([0, 65])('cleans up on commit in frame %i even when pagehide was missed', async (frameId) => {
    const tabId = 830 + frameId;
    const source = sender(tabId, 65);
    await handleFieldNotificationRelay({ data: event('show', 1) }, source);
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 66));
    commit({ tabId, frameId });
    const routed = () => forward.mock.calls.map(([, { data }]) => [data.kind, data.sourceFrameId]);
    expect(routed()).toEqual([
      ['show', 65], ['show', 66], ['dismiss', 65], ...(frameId === 0 ? [['dismiss', 66]] : []),
    ]);

    probe.mockImplementation(async (_tabId, _message, { frameId: sourceFrameId }) => ({
      documentToken: sourceFrameId === 65 ? 'replacement' : 'doc-a',
    }));
    await expect(handleFieldNotificationRelay({ data: event('update', 2) }, source))
      .resolves.toEqual({ success: true, stale: true });
    await expect(handleFieldNotificationRelay({
      data: event('show', 1, { operationId: 'unseen-old-operation' }),
    }, source)).resolves.toEqual({ success: true, stale: true });
    const beforeReady = forward.mock.calls.length;
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));
    expect(routed().slice(beforeReady)).toEqual([
      ['dismiss', 65], [frameId === 0 ? 'dismiss' : 'show', 66],
    ]);
    expect(forward.mock.calls[beforeReady][1].data).toEqual(forward.mock.calls[2][1].data);
    await handleFieldNotificationRelay({
      data: event('show', 1, { documentToken: 'replacement', id: 'replacement-toast' }),
    }, source);
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'show', id: 'replacement-toast', revision: 1 });

    // Restoration works even if the suspend message did not arrive: the next
    // source revision must order after the synthetic navigation dismissal.
    probe.mockResolvedValue({ documentToken: 'doc-a' });
    await handleFieldNotificationRelay({ data: { kind: 'resume', documentToken: 'doc-a' } }, source);
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({
      kind: 'show', revision: 3, expiresAt: forward.mock.calls[0][1].data.expiresAt,
    });
    await handleFieldNotificationRelay({ data: event('update', 2, { message: 'Restored' }) }, source);
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'update', message: 'Restored', revision: 4 });
  });

  it('invalidates a document probe that was still in flight when navigation committed', async () => {
    let answer;
    probe.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    const delivery = handleFieldNotificationRelay({ data: event('show', 1) }, sender(831, 65));
    commit({ tabId: 831, frameId: 65 });
    answer({ documentToken: 'doc-a' });
    await expect(delivery).resolves.toMatchObject({ retryable: true });
    expect(forward).not.toHaveBeenCalled();
  });

  it('retires a document only for non-BFCache teardown and cleans its owned toast', async () => {
    const route = sender(817, 64);
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    expect(await handleFieldNotificationRelay({
      data: { kind: 'teardown', documentToken: 'doc-a' },
    }, route)).toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data.kind).toBe('dismiss');
    expect(await handleFieldNotificationRelay({ data: event('show', 2) }, route))
      .toMatchObject({ success: true, stale: true });
  });

  it('rejects stale revisions after a newer update and retries an unacknowledged top listener', async () => {
    const route = sender(813, 4);
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    await handleFieldNotificationRelay({ data: event('update', 3, { message: 'Newest' }) }, route);
    const count = forward.mock.calls.length;
    expect(await handleFieldNotificationRelay({ data: event('update', 2, { message: 'Stale' }) }, route))
      .toMatchObject({ success: true, stale: true });
    expect(forward).toHaveBeenCalledTimes(count);

    forward.mockRejectedValueOnce(new Error('top core not registered'));
    expect(await handleFieldNotificationRelay({ data: event('show', 4, { message: 'Retry me' }) }, route))
      .toMatchObject({ success: false, retryable: true });
    expect(await handleFieldNotificationRelay({ data: event('show', 4, { message: 'Retry me' }) }, route))
      .toEqual({ success: true });
  });

  it('does not treat an explicit negative top-frame acknowledgement as delivery', async () => {
    forward.mockResolvedValueOnce({ success: false });
    expect(await handleFieldNotificationRelay({ data: event('show', 1) }, sender(820, 4)))
      .toEqual({ success: false, retryable: true });
    forward.mockResolvedValueOnce({ success: true });
    expect(await handleFieldNotificationRelay({ data: event('show', 1) }, sender(820, 4)))
      .toEqual({ success: true });
  });

  it('keeps one finite deadline across failed delivery, retry, and readiness replay', async () => {
    vi.useFakeTimers();
    try {
      const route = sender(821, 5);
      const expiresAt = Date.now() + 800;
      const message = { data: event('show', 1, { persistent: false, duration: 800, expiresAt }) };
      await vi.advanceTimersByTimeAsync(100);
      forward.mockResolvedValueOnce({ success: false });
      await expect(handleFieldNotificationRelay(message, route)).resolves.toMatchObject({ retryable: true });
      await vi.advanceTimersByTimeAsync(400);
      await handleFieldNotificationRelay(message, route);
      await handleFieldNotificationRelay(message, route);
      await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(821, 0));
      expect(forward.mock.calls.map(([, { data }]) => data.expiresAt))
        .toEqual([expiresAt, expiresAt, expiresAt]);

      await vi.advanceTimersByTimeAsync(400);
      await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(821, 0));
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(handleFieldNotificationRelay(message, route)).resolves.toMatchObject({ stale: true });
      expect(forward).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('allowlists display fields and excludes source, result, provider errors, and callbacks', async () => {
    await handleFieldNotificationRelay({ data: {
      ...event('show', 1), source: 'secret-source', result: 'secret-result',
      providerError: 'secret-error', onClick: () => {},
    } }, sender(812, 3));
    await handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(812, 0));
    const serialized = JSON.stringify(forward.mock.calls[0][1]);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('onClick');
    expect(forward.mock.calls[0][1].data).not.toHaveProperty('source');
  });
});
