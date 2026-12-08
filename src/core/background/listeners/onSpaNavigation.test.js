import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  historyStateAddListener: vi.fn(),
  referenceFragmentAddListener: vi.fn(),
  getAllFrames: vi.fn(async () => []),
  debug: vi.fn(),
  saved: {},
  set: vi.fn(),
  committedAddListener: vi.fn(),
  removedAddListener: vi.fn(),
  autoRules: [{ pattern: 'example.com/*' }],
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: { session: {
      get: vi.fn(async () => structuredClone(mocks.saved)), set: mocks.set,
    } },
    tabs: { sendMessage: mocks.sendMessage, onRemoved: { addListener: mocks.removedAddListener } },
    webNavigation: {
      onCommitted: { addListener: mocks.committedAddListener },
      onHistoryStateUpdated: { addListener: mocks.historyStateAddListener },
      onReferenceFragmentUpdated: { addListener: mocks.referenceFragmentAddListener },
      getAllFrames: mocks.getAllFrames,
    },
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: mocks.debug }),
}));

vi.mock('@/shared/logging/logConstants.js', () => ({
  LOG_COMPONENTS: { BACKGROUND: 'background' },
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  default: {
    get: vi.fn((key, fallback) => key === 'WHOLE_PAGE_AUTO_TRANSLATE_RULES' ? mocks.autoRules : fallback),
    getAsync: vi.fn(async (key, fallback) => key === 'WHOLE_PAGE_AUTO_TRANSLATE_RULES' ? mocks.autoRules : fallback),
  },
}));

import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { handleSpaNavigation } from './onSpaNavigation.js';
import { pageNavigationTracker } from '../PageNavigationTracker.js';

describe('SPA navigation listener', () => {
  beforeEach(async () => {
    mocks.autoRules = [{ pattern: 'example.com/*' }];
    mocks.saved = {};
    mocks.set.mockReset().mockImplementation(async value => { mocks.saved = structuredClone(value); });
    pageNavigationTracker.state = null;
    pageNavigationTracker.dirty = false;
    pageNavigationTracker.restartFences.clear();
    pageNavigationTracker.pending = Promise.resolve();
    await pageNavigationTracker.seed(42, [0, 3, 27].map(frameId => ({ frameId, url: 'https://example.com/route-a' })));
    mocks.sendMessage.mockClear();
    mocks.getAllFrames.mockReset().mockResolvedValue([]);
    mocks.debug.mockClear();
    mocks.sendMessage.mockResolvedValue(undefined);
  });

  it('registers once with webNavigation history updates', () => {
    expect(mocks.historyStateAddListener).toHaveBeenCalledTimes(1);
    expect(mocks.historyStateAddListener).toHaveBeenCalledWith(handleSpaNavigation);
  });

  it('registers the same handler for reference fragment updates', () => {
    expect(mocks.referenceFragmentAddListener).toHaveBeenCalledTimes(1);
    expect(mocks.referenceFragmentAddListener).toHaveBeenCalledWith(handleSpaNavigation);
  });

  it('forwards top-frame browser navigation evidence', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/route-b', timeStamp: 123.5 });

    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.SPA_NAVIGATION,
      data: {
        navigationCursor: { documentEpoch: 1, routeRevision: 1, url: 'https://example.com/route-b' },
        restartFence: expect.any(String),
      },
    }, {
      frameId: 0,
    });
  });

  it('bootstraps an initially untracked top route when auto rules are configured', async () => {
    delete pageNavigationTracker.state.frames['42:0'];
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/first-rule-route' });

    expect(mocks.sendMessage).toHaveBeenCalledWith(42, expect.objectContaining({
      action: MessageActions.SPA_NAVIGATION,
      data: expect.objectContaining({
        navigationCursor: expect.objectContaining({
          documentEpoch: expect.any(Number),
          routeRevision: 0,
          url: 'https://example.com/first-rule-route',
        }),
        restartFence: expect.any(String),
      }),
    }), { frameId: 0 });
  });

  it('does not enroll an untracked top route when automatic rules are absent', async () => {
    mocks.autoRules = [];
    delete pageNavigationTracker.state.frames['42:0'];
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/untracked' });

    expect(await pageNavigationTracker.getCursor(42, 0)).toBeNull();
    expect(mocks.sendMessage.mock.calls[0][1].data).not.toHaveProperty('restartFence');
    expect(mocks.sendMessage.mock.calls[0][1].data).not.toHaveProperty('navigationCursor');
  });

  it('forwards child-frame navigation to the exact frame', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 3, url: 'https://frame.example/child' });

    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.SPA_NAVIGATION,
      data: expect.objectContaining({
        navigationCursor: { documentEpoch: 2, routeRevision: 1, url: 'https://frame.example/child' },
        restartFence: expect.any(String),
      }),
    }, {
      frameId: 3,
    });
  });

  it('forwards nested-frame navigation without changing frame identity', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 27, url: 'https://frame.example/nested' });

    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.SPA_NAVIGATION,
      data: expect.objectContaining({
        navigationCursor: { documentEpoch: 3, routeRevision: 1, url: 'https://frame.example/nested' },
        restartFence: expect.any(String),
      }),
    }, {
      frameId: 27,
    });
  });

  it('wakes supported inherited about descendants without forwarding navigation evidence', async () => {
    mocks.getAllFrames.mockResolvedValue([
      { frameId: 0, parentFrameId: -1, url: 'https://example.com/excluded' },
      { frameId: 3, parentFrameId: 0, url: 'about:blank' },
      { frameId: 4, parentFrameId: 3, url: 'about:srcdoc' },
      { frameId: 5, parentFrameId: 3, url: 'https://other.example/' },
    ]);

    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/excluded' });

    const sent = mocks.sendMessage.mock.calls.map(([, message, options]) => [message, options.frameId]);
    expect(sent).toHaveLength(3);
    expect(sent).toEqual(expect.arrayContaining([
      [{ action: MessageActions.SPA_NAVIGATION, data: expect.any(Object) }, 0],
      [{ action: MessageActions.INHERITED_FRAME_POLICY_CHANGED }, 3],
      [{ action: MessageActions.INHERITED_FRAME_POLICY_CHANGED }, 4],
    ]));
    expect(sent.filter(([message]) => message.action === MessageActions.INHERITED_FRAME_POLICY_CHANGED)
      .every(([message]) => !Object.hasOwn(message, 'data'))).toBe(true);
  });

  it('delivers inherited policy wakeups before a slow primary frame receiver settles', async () => {
    mocks.getAllFrames.mockResolvedValue([
      { frameId: 0, parentFrameId: -1, url: 'https://example.com/excluded' },
      { frameId: 3, parentFrameId: 0, url: 'about:blank' },
    ]);
    let releasePrimary;
    mocks.sendMessage.mockImplementation((tabId, message) => {
      if (message.action === MessageActions.SPA_NAVIGATION) {
        return new Promise(resolve => { releasePrimary = resolve; });
      }
      return Promise.resolve(undefined);
    });

    const navigation = handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/excluded' });
    await vi.waitFor(() => expect(mocks.sendMessage.mock.calls.some(
      ([, message]) => message.action === MessageActions.INHERITED_FRAME_POLICY_CHANGED
    )).toBe(true));

    expect(mocks.sendMessage.mock.calls.some(
      ([, message, options]) => message.action === MessageActions.INHERITED_FRAME_POLICY_CHANGED && options.frameId === 3
    )).toBe(true);
    expect(releasePrimary).toBeTypeOf('function');
    releasePrimary();
    await navigation;
  });

  it('continues waking inherited descendants after one frame receiver rejects', async () => {
    mocks.getAllFrames.mockResolvedValue([
      { frameId: 0, parentFrameId: -1, url: 'https://example.com/excluded' },
      { frameId: 3, parentFrameId: 0, url: 'about:blank' },
      { frameId: 4, parentFrameId: 3, url: 'about:srcdoc' },
    ]);
    mocks.sendMessage.mockImplementation((tabId, message, options) => {
      if (message.action === MessageActions.INHERITED_FRAME_POLICY_CHANGED && options.frameId === 3) {
        return Promise.reject(new Error('frame receiver unavailable'));
      }
      return Promise.resolve(undefined);
    });

    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/excluded' });

    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.INHERITED_FRAME_POLICY_CHANGED,
    }, { frameId: 3 });
    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.INHERITED_FRAME_POLICY_CHANGED,
    }, { frameId: 4 });
  });

  it.each([
    {},
    { tabId: '42', frameId: 0 },
    { tabId: -1, frameId: 0 },
    { tabId: 42, frameId: undefined },
    { tabId: 42, frameId: '3' },
    { tabId: 42, frameId: -1 },
    { tabId: 42, frameId: 1.5 },
  ])('ignores invalid navigation details: %o', async (details) => {
    await handleSpaNavigation(details);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('does not forward non-primitive or non-finite navigation evidence', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: {}, timeStamp: NaN });
    expect(mocks.sendMessage).toHaveBeenCalledWith(42, {
      action: MessageActions.SPA_NAVIGATION,
      data: { navigationUnavailable: true },
    }, { frameId: 0 });
  });

  it('contains tab message failures', async () => {
    mocks.sendMessage.mockRejectedValue(new Error('tab closed'));

    await expect(handleSpaNavigation({ tabId: 42, frameId: 0 })).resolves.toBeUndefined();
    expect(mocks.debug).toHaveBeenCalled();
  });

  it('captures later transitions without waiting for an earlier receiver acknowledgement', async () => {
    let release;
    mocks.sendMessage.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const first = handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/b', timeStamp: 10 });
    await vi.waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/route-a', timeStamp: 10 });
    expect(mocks.sendMessage.mock.calls.map(([, message]) => message.data.navigationCursor.routeRevision)).toEqual([1, 2]);
    release();
    await first;
  });

  it('keeps same-URL state updates at the same captured cursor', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/b', timeStamp: 10 });
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/b', timeStamp: 30 });
    expect(mocks.sendMessage.mock.calls[0][1].data.navigationCursor).toEqual(
      mocks.sendMessage.mock.calls[1][1].data.navigationCursor
    );
    expect(mocks.sendMessage.mock.calls[0][1].data.restartFence).toBe(
      mocks.sendMessage.mock.calls[1][1].data.restartFence
    );
  });

  it('reports persistence failure instead of forwarding an undurable cursor', async () => {
    mocks.set.mockRejectedValue(new Error('session unavailable'));
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/b' });
    await handleSpaNavigation({ tabId: 42, frameId: 0, url: 'https://example.com/b' });
    expect(mocks.sendMessage.mock.calls.every(([, message]) => message.data.navigationUnavailable === true)).toBe(true);
  });

  it('uses actual URL detection only for unregistered frame notifications', async () => {
    await handleSpaNavigation({ tabId: 42, frameId: 999, url: 'https://frame.example/untracked' });
    expect(mocks.sendMessage.mock.calls[0][1].data).toEqual({});
    expect(await pageNavigationTracker.getCursor(42, 999)).toBeNull();
  });

  it('registers document and tab cleanup on the existing browser lifecycle', async () => {
    expect(mocks.committedAddListener).toHaveBeenCalledOnce();
    expect(mocks.removedAddListener).toHaveBeenCalledOnce();
    mocks.committedAddListener.mock.calls[0][0]({ tabId: 42, frameId: 0, url: 'https://example.com/new-document' });
    await pageNavigationTracker.pending;
    expect((await pageNavigationTracker.getCursor(42, 0)).documentEpoch).toBe(4);
    expect(await pageNavigationTracker.getCursor(42, 3)).toBeNull();
    mocks.removedAddListener.mock.calls[0][0](42);
    await pageNavigationTracker.pending;
    expect(await pageNavigationTracker.getCursor(42, 0)).toBeNull();
  });
});
