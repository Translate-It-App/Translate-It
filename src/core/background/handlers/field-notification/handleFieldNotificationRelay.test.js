import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const { forward, probe, getAllFrames, onCommitted } = vi.hoisted(() => ({
  forward: vi.fn(), probe: vi.fn(), getAllFrames: vi.fn(),
  onCommitted: { addListener: vi.fn() },
}));
vi.mock('webextension-polyfill', () => ({
  default: {
    webNavigation: {
      onCommitted, onErrorOccurred: { addListener: vi.fn() },
      getAllFrames: (...args) => getAllFrames(...args),
    },
    tabs: {
      sendMessage: (...args) => [
        MessageActions.FIELD_NOTIFICATION_SOURCE_PROBE,
        MessageActions.DOCUMENT_IDENTITY_PROBE,
      ].includes(args[1].action) ? probe(...args) : forward(...args),
      onRemoved: { addListener: vi.fn() },
    },
  },
}));

let handleFieldNotificationRelay;
let clearFieldNotificationFrame;
let commit;

describe('Field notification trusted relay', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.resetAllMocks();
    forward.mockResolvedValue({ success: true });
    getAllFrames.mockResolvedValue(Array.from({ length: 100 }, (_, frameId) => ({ frameId })));
    probe.mockImplementation(async (_tabId, _message, { frameId }) => ({
      documentToken: { 10: 'doc-b', 56: 'nested-doc', 62: 'other-doc' }[frameId] ?? 'doc-a',
    }));
    ({ handleFieldNotificationRelay, clearFieldNotificationFrame } =
      await import('./handleFieldNotificationRelay.js'));
    commit = onCommitted.addListener.mock.calls[0][0];
  });

  afterEach(() => vi.useRealTimers());
  const sender = (tab, frameId, documentId) => ({
    tab: { id: tab }, frameId,
    ...(documentId === null ? {} : { documentId: documentId ?? `document-${tab}-${frameId}` }),
  });
  const event = (kind, revision, extra = {}) => ({
    kind, documentToken: 'doc-a', operationId: 'op-a', id: 'field-op-a',
    revision, message: 'Translating', type: 'status', persistent: true, ...extra,
  });

  it('reconciles missed frame removal on its bounded timer without affecting other documents', async () => {
    {
      const tabId = 840;
      probe.mockImplementation(async (_id, _message, { frameId }) => ({
        documentToken: { 76: 'doc-a', 77: 'doc-b', 78: 'replacement' }[frameId],
      }));
      await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 76));
      await handleFieldNotificationRelay({ data: event('show', 1, {
        documentToken: 'doc-b', operationId: 'sibling', id: 'sibling-toast',
      }) }, sender(tabId, 77));
      await handleFieldNotificationRelay({ data: event('show', 1, {
        documentToken: 'replacement', operationId: 'new-doc', id: 'replacement-toast',
      }) }, sender(tabId, 78));
      probe.mockImplementation(async (_id, _message, { frameId }) => frameId === 76
        ? {} : { documentToken: frameId === 77 ? 'doc-b' : 'replacement' });
      getAllFrames.mockResolvedValueOnce([{ frameId: 0 }, { frameId: 77 }, { frameId: 78 }]);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(forward.mock.calls.map(([, { data }]) => [data.kind, data.id])).toEqual([
        ['show', 'field-op-a'], ['show', 'sibling-toast'], ['show', 'replacement-toast'],
        ['dismiss', 'field-op-a'],
      ]);
    }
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
    {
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

    expect(forward.mock.calls.slice(2).map(([, { data }]) => data)).toEqual([
      ...(change === 'replaced' ? [{
        kind: 'dismiss', documentToken: 'doc-a', operationId: 'op-a', id: 'field-op-a',
        revision: 2, sourceFrameId: 67, expiresAt: expect.any(Number),
      }] : []),
      live,
    ]);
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
    expect(routed().slice(beforeReady)).toEqual(frameId === 0
      ? [['dismiss', 65], ['dismiss', 66]]
      : [['dismiss', 65], ['show', 66]]);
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
    {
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
    }
  });

  it('keeps notifications alive on transient inventory and probe failures', async () => {
    {
      const tabId = 841;
      await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 73));
      getAllFrames.mockRejectedValueOnce(new Error('temporary inventory failure'));
      getAllFrames.mockResolvedValueOnce([]);
      getAllFrames.mockResolvedValueOnce([{ frameId: 0 }, { frameId: 73 }]);
      getAllFrames.mockResolvedValueOnce([{ frameId: 0 }, { frameId: 73 }]);
      probe.mockRejectedValueOnce(new Error('temporary probe failure'));
      probe.mockResolvedValueOnce({});
      await vi.advanceTimersByTimeAsync(20_000);
      expect(forward).toHaveBeenCalledTimes(1);
    }
  });

  it('bounds a stalled frame inventory and continues reconciliation on the next interval', async () => {
    const tabId = 8440;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 76));
    probe.mockImplementation(async () => ({}));
    getAllFrames.mockImplementationOnce(() => new Promise(() => {}));

    await vi.advanceTimersByTimeAsync(10_000);
    expect(forward.mock.calls).toHaveLength(1);

    getAllFrames.mockResolvedValueOnce([{ frameId: 0 }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'dismiss', sourceFrameId: 76 });
  });

  it('reconciles responsive frames while another frame probe remains unresolved', async () => {
    const tabId = 8441;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 76));
    await handleFieldNotificationRelay({ data: event('show', 1, {
      documentToken: 'nested-doc', operationId: 'sibling', id: 'sibling-toast',
    }) }, sender(tabId, 77));
    probe.mockImplementation((_id, _message, { frameId }) => frameId === 76
      ? new Promise(() => {})
      : Promise.resolve({ documentToken: 'nested-doc' }));

    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.resolve();

    expect(probe.mock.calls.map(([, , options]) => options.frameId)).toContain(77);
    expect(forward.mock.calls.map(([, { data }]) => [data.kind, data.sourceFrameId]))
      .not.toContainEqual(['dismiss', 76]);
  });

  it('shares overlapping readiness retries while replaying responsive sources concurrently', async () => {
    const tabId = 8443;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 76));
    await handleFieldNotificationRelay({ data: event('show', 1, {
      documentToken: 'doc-a', operationId: 'sibling', id: 'sibling-toast',
    }) }, sender(tabId, 77));
    probe.mockImplementation((_id, _message, { frameId }) => frameId === 76
      ? new Promise(() => {})
      : Promise.resolve({ documentToken: 'doc-a' }));

    const first = handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));
    const second = handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(probe.mock.calls.filter(([, , options]) => options.frameId === 76)).toHaveLength(2);
    expect(probe.mock.calls.filter(([, , options]) => options.frameId === 77)).toHaveLength(2);
    expect(forward.mock.calls.filter(([, { data }]) => data.sourceFrameId === 77)).toHaveLength(2);
    expect(forward.mock.calls.filter(([, { data }]) => data.sourceFrameId === 76)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(Promise.all([first, second])).resolves.toEqual([
      { success: false, retryable: true }, { success: false, retryable: true },
    ]);
    expect(forward.mock.calls.map(([, { data }]) => [data.kind, data.sourceFrameId]))
      .toContainEqual(['show', 77]);
    expect(forward.mock.calls.filter(([, { data }]) => data.sourceFrameId === 76)).toHaveLength(1);

    probe.mockImplementation(async () => ({ documentToken: 'doc-a' }));
    const probesBeforeRetry = probe.mock.calls.filter(([, , options]) => options.frameId === 76).length;
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: true });
    expect(probe.mock.calls.filter(([, , options]) => options.frameId === 76))
      .toHaveLength(probesBeforeRetry + 1);
  });

  it('starts a fresh replay for a remounted host and fences the older snapshot', async () => {
    const tabId = 8444;
    const route = sender(tabId, 76);
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'unsafe host id' },
    }, sender(tabId, 0))).resolves.toEqual({ success: false });
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    let finishOldProbe;
    probe.mockImplementationOnce(() => new Promise(resolve => { finishOldProbe = resolve; }));

    const oldReady = handleFieldNotificationRelay({ data: { kind: 'ready', hostId: 'mount-old' } }, sender(tabId, 0));
    await Promise.resolve();
    await handleFieldNotificationRelay({ data: event('update', 2, { message: 'Queued between mounts' }) }, route);
    const newReady = handleFieldNotificationRelay({ data: { kind: 'ready', hostId: 'mount-new' } }, sender(tabId, 0));
    await expect(newReady).resolves.toEqual({ success: true });
    const countAfterNewHost = forward.mock.calls.length;
    finishOldProbe({ documentToken: 'doc-a' });
    await expect(oldReady).resolves.toEqual({ success: true });
    expect(forward).toHaveBeenCalledTimes(countAfterNewHost);

    const replayed = forward.mock.calls
      .map(([, { data }]) => data)
      .filter(data => data.sourceFrameId === 76 && data.kind === 'update');
    expect(replayed).toHaveLength(2); // Direct update plus the new host's snapshot replay.
    expect(replayed[0]).toMatchObject({ message: 'Queued between mounts', revision: 2 });
  });

  it('rejects a delayed older-generation ready and coalesces retries for the current host', async () => {
    const tabId = 8446;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 76));
    forward.mockRejectedValueOnce(new Error('host listener not registered'));
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'same-host', hostDocumentToken: 'top-doc', hostGeneration: 2 },
    }, sender(tabId, 0))).resolves.toEqual({ success: false, retryable: true });
    const attemptsAfterNewHost = forward.mock.calls.length;
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'same-host', hostDocumentToken: 'top-doc', hostGeneration: 1 },
    }, sender(tabId, 0))).resolves.toEqual({ success: true, stale: true });
    expect(forward).toHaveBeenCalledTimes(attemptsAfterNewHost);
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'same-host', hostDocumentToken: 'top-doc', hostGeneration: 2 },
    }, sender(tabId, 0))).resolves.toEqual({ success: true });
    expect(forward).toHaveBeenCalledTimes(attemptsAfterNewHost + 1);
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'different-host', hostDocumentToken: 'other-doc', hostGeneration: 1 },
    }, sender(tabId, 0))).resolves.toEqual({ success: true, stale: true });
  });

  it('fences no-documentId readiness across top navigation before claiming host ownership', async () => {
    const tabId = 8447;
    let releaseOldProbe;
    let topProbeCount = 0;
    probe.mockImplementation((_id, message, { frameId }) => {
      if (frameId !== 0 || message.action !== MessageActions.DOCUMENT_IDENTITY_PROBE) {
        return Promise.resolve({ documentToken: 'doc-a' });
      }
      topProbeCount += 1;
      if (topProbeCount === 1) {
        return new Promise(resolve => { releaseOldProbe = resolve; });
      }
      return Promise.resolve({ documentToken: 'top-token-new' });
    });
    const oldReady = handleFieldNotificationRelay({
      data: {
        kind: 'ready', hostId: 'old-host', hostDocumentToken: 'top-token-old', hostGeneration: 1,
      },
    }, sender(tabId, 0, null));
    await vi.waitFor(() => expect(releaseOldProbe).toBeTypeOf('function'));

    commit({ tabId, frameId: 0, url: 'https://example.test/next' });
    releaseOldProbe({ documentToken: 'top-token-old' });
    await expect(oldReady).resolves.toEqual({ success: true, stale: true });

    await expect(handleFieldNotificationRelay({
      data: {
        kind: 'ready', hostId: 'new-host', hostDocumentToken: 'top-token-new', hostGeneration: 1,
      },
    }, sender(tabId, 0, null))).resolves.toEqual({ success: true });
  });

  it('keeps no-documentId readiness retryable when the top identity probe is inconclusive', async () => {
    probe.mockResolvedValueOnce({});
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'host', hostDocumentToken: 'top-token', hostGeneration: 1 },
    }, sender(8448, 0, null))).resolves.toEqual({ success: false, retryable: true });
  });

  it('rejects an old documentId after main-frame commit before accepting the new ready', async () => {
    const tabId = 8447;
    commit({ tabId, frameId: 0, documentId: 'top-doc-new' });

    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'old-host', hostDocumentToken: 'top-token-old', hostGeneration: 9 },
    }, sender(tabId, 0, 'top-doc-old'))).resolves.toEqual({ success: true, stale: true });
    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'new-host', hostDocumentToken: 'top-token-new', hostGeneration: 1 },
    }, sender(tabId, 0, 'top-doc-new'))).resolves.toEqual({ success: true });
  });

  it('delivers a finite-duration notice without waiting for slow frame inventory', async () => {
    const tabId = 8445;
    const expiresAt = Date.now() + 800;
    await handleFieldNotificationRelay({
      data: event('show', 1, { persistent: false, duration: 800, expiresAt }),
    }, sender(tabId, 76));
    getAllFrames.mockImplementation(() => new Promise(() => {}));

    await expect(handleFieldNotificationRelay({
      data: { kind: 'ready', hostId: 'finite-notice-host' },
    }, sender(tabId, 0))).resolves.toEqual({ success: true });

    expect(getAllFrames).not.toHaveBeenCalled();
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({
      kind: 'show', sourceFrameId: 76, expiresAt,
    });
  });

  it('bounds readiness delivery and ignores its late acknowledgement after a newer revision', async () => {
    const tabId = 8442;
    const route = sender(tabId, 78);
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    let acknowledge;
    forward.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
    const ready = handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(ready).resolves.toEqual({ success: false, retryable: true });
    await handleFieldNotificationRelay({ data: event('update', 2, { message: 'Newest' }) }, route);
    acknowledge({ success: true });
    await Promise.resolve();

    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'update', revision: 2 });
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'update', revision: 2 });
  });

  it('retries failed readiness replay without restarting the source expiry', async () => {
    const tabId = 8842;
    const route = sender(tabId, 74);
    const expiresAt = Date.now() + 20_000;
    const message = { data: event('show', 1, { expiresAt, persistent: false, duration: 20_000 }) };
    await handleFieldNotificationRelay(message, route);
    forward.mockRejectedValueOnce(new Error('host unavailable'));
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: false, retryable: true });
    forward.mockResolvedValueOnce({ success: true, queued: true });
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: false, retryable: true });
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({
      kind: 'show', id: 'field-op-a', expiresAt,
    });
    expect(forward.mock.calls.at(-1)[1].data.expiresAt).toBe(expiresAt);
  });

  it('replays a positively validated source when frame inventory is unavailable', async () => {
    const tabId = 843;
    await handleFieldNotificationRelay({ data: event('show', 1) }, sender(tabId, 75));
    getAllFrames.mockRejectedValueOnce(new Error('inventory unavailable'));
    await expect(handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0)))
      .resolves.toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data).toMatchObject({ kind: 'show', sourceFrameId: 75 });
  });

  it('preserves a BFCache source across suspend and resume during readiness replay', async () => {
    const tabId = 844;
    const route = sender(tabId, 76);
    await handleFieldNotificationRelay({ data: event('show', 1) }, route);
    const ready = handleFieldNotificationRelay({ data: { kind: 'ready' } }, sender(tabId, 0));
    await handleFieldNotificationRelay({ data: { kind: 'suspend', documentToken: 'doc-a' } }, route);
    await handleFieldNotificationRelay({ data: { kind: 'resume', documentToken: 'doc-a' } }, route);
    await expect(ready).resolves.toEqual({ success: true });
    expect(forward.mock.calls.at(-1)[1].data.kind).toBe('show');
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
