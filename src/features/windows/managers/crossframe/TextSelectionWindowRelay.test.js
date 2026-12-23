import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

import { TextSelectionWindowRelay, getTextSelectionWindowRelay, installTextSelectionWindowRelay } from './TextSelectionWindowRelay.js';
import { adjustForDirectChild } from './coordinateUtils.js';
import { WindowsConfig } from '../core/WindowsConfig.js';

const REQUEST = WindowsConfig.CROSS_FRAME.TEXT_SELECTION_WINDOW_REQUEST;

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const requestMessage = (overrides = {}, source = { parent: window }) => ({
  data: {
    type: REQUEST,
    selectedText: 'hello',
    position: { x: 100, y: 200 },
    ...overrides
  },
  source
});

const stubIframes = (frames) => {
  const mock = vi.spyOn(document, 'querySelectorAll').mockImplementation((selector) => {
    if (selector === 'iframe') return frames;
    return [];
  });
  return mock;
};

describe('TextSelectionWindowRelay', () => {
  let parentPostMessage;

  beforeEach(() => {
    parentPostMessage = vi.fn();
    vi.stubGlobal('parent', { postMessage: parentPostMessage });
  });

  afterEach(() => {
    getTextSelectionWindowRelay().destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('routing', () => {
    it('delivers the request to the sink in the top frame with the original source', () => {
      const sink = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setSink(sink);

      const data = requestMessage().data;
      const source = { parent: window };
      relay._handleMessage({ data, source });

      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink).toHaveBeenCalledWith(data, source);
      expect(parentPostMessage).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('drops a guarded request if its source port is missing', () => {
      const relay = new TextSelectionWindowRelay();
      const sink = vi.fn();
      try {
        relay.setSink(sink);
        relay._handleMessage(requestMessage({ requiresSourceGuard: true }));
        expect(sink).not.toHaveBeenCalled();
      } finally {
        relay.destroy();
      }
    });

    it('releases a guarded request when the sink rejects ownership', () => {
      const relay = new TextSelectionWindowRelay();
      const channel = new MessageChannel();
      let release;
      relay.setSink((_data, _source, guard) => {
        release = vi.spyOn(guard, 'release');
        return false;
      });

      relay._handleMessage({
        ...requestMessage({ requiresSourceGuard: true }),
        ports: [channel.port2],
      });

      expect(release).toHaveBeenCalledOnce();
      channel.port1.close();
      relay.destroy();
    });

    it('takes a request only from a direct child frame, whatever its origin', () => {
      const relay = new TextSelectionWindowRelay();
      const sink = vi.fn();
      relay.setSink(sink);
      const origin = 'https://example.com';
      const nested = { parent: { parent: window } };
      const popup = {};
      popup.parent = popup;

      for (const source of [window, popup, nested, { parent: null }, null]) {
        relay._handleMessage({ ...requestMessage({}, source), origin });
      }
      expect(sink).not.toHaveBeenCalled();

      for (const childOrigin of [origin, 'https://embedded.example', 'null']) {
        relay._handleMessage({ ...requestMessage(), origin: childOrigin });
      }
      expect(sink).toHaveBeenCalledTimes(3);
      relay.destroy();
    });

    it('buffers a request that arrives before any sink is registered', async () => {
      const relay = new TextSelectionWindowRelay();
      const ensureActive = vi.fn();
      relay.setEnsureActive(ensureActive);

      relay._handleMessage(requestMessage());

      expect(relay._pendingRequest).not.toBeNull();
      expect(parentPostMessage).not.toHaveBeenCalled();

      await flushPromises();
      expect(ensureActive).toHaveBeenCalledTimes(1);
      expect(relay._pendingRequest).toBeNull();
      relay.destroy();
    });

    it('delivers a pre-activation request once the sink is registered (not silently lost)', async () => {
      const sink = vi.fn();
      const relay = new TextSelectionWindowRelay();
      const ensureActive = vi.fn();
      relay.setEnsureActive(ensureActive);

      const data = requestMessage().data;
      const source = { parent: window };
      relay._handleMessage({ data, source });

      expect(sink).not.toHaveBeenCalled();

      relay.setSink(sink);

      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink).toHaveBeenCalledWith(data, source);
      expect(relay._pendingRequest).toBeNull();

      await flushPromises();
      expect(ensureActive).toHaveBeenCalledTimes(1);
      relay.destroy();
    });

    it('keeps only the latest request while activation is pending', () => {
      const sink = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(vi.fn());

      relay._handleMessage(requestMessage({ selectedText: 'first' }));
      relay._handleMessage(requestMessage({ selectedText: 'second' }));

      relay.setSink(sink);

      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink.mock.calls[0][0].selectedText).toBe('second');
      relay.destroy();
    });

    it('forwards a request upward with the child iframe offset added once', () => {
      const relay = new TextSelectionWindowRelay();
      relay._isTopFrame = false;

      const sourceWindow = { parent: window };
      const continuationToken = { originFrameId: 'leaf-click-frame', sequence: 3 };
      stubIframes([{
        contentWindow: sourceWindow,
        getBoundingClientRect: () => ({ left: 150, top: 300 })
      }]);

      relay._handleMessage(requestMessage({
        frameId: 'leaf',
        toolbarPosition: { x: 25, y: 35, _isViewportRelative: true },
        options: { selectionContinuationToken: continuationToken }
      }, sourceWindow));

      expect(parentPostMessage).toHaveBeenCalledTimes(1);
      const [forwarded, target] = parentPostMessage.mock.calls[0];
      expect(target).toBe('*');
      expect(forwarded.type).toBe(REQUEST);
      expect(forwarded.selectedText).toBe('hello');
      expect(forwarded.position).toEqual({
        x: 250,
        y: 500,
        _isViewportRelative: true,
        _isAbsolute: false
      });
      expect(forwarded.toolbarPosition).toEqual({
        x: 175,
        y: 335,
        _isViewportRelative: true,
        _isAbsolute: false
      });
      expect(forwarded.options).toEqual({ selectionContinuationToken: continuationToken });
      relay.destroy();
    });

    it('keeps null selection geometry while translating only fragment coordinates', () => {
      const relay = new TextSelectionWindowRelay();
      relay._isTopFrame = false;
      const sourceWindow = { parent: window };
      stubIframes([{
        contentWindow: sourceWindow,
        getBoundingClientRect: () => ({ left: 50, top: 80 })
      }]);

      relay._handleMessage(requestMessage({
        position: null,
        toolbarPosition: { x: 15, y: 25, _isViewportRelative: true },
        options: { displayInteraction: 'multi-click' }
      }, sourceWindow));

      const [forwarded] = parentPostMessage.mock.calls[0];
      expect(forwarded.position).toBeNull();
      expect(forwarded.toolbarPosition).toEqual({
        x: 65, y: 105, _isViewportRelative: true, _isAbsolute: false
      });
      relay.destroy();
    });

    it('rejects fragment-only requests from an unmatched child source', () => {
      const relay = new TextSelectionWindowRelay();
      relay._isTopFrame = false;
      stubIframes([]);

      relay._handleMessage(requestMessage({
        position: null,
        toolbarPosition: { x: 15, y: 25 }
      }, { parent: window }));

      expect(parentPostMessage).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('drops the request when the sender is not a direct child iframe', () => {
      const relay = new TextSelectionWindowRelay();
      relay._isTopFrame = false;
      stubIframes([{
        contentWindow: { other: true },
        getBoundingClientRect: () => ({ left: 150, top: 300 })
      }]);

      relay._handleMessage(requestMessage());

      expect(parentPostMessage).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('ignores unrelated messages and invalid payloads', () => {
      const relay = new TextSelectionWindowRelay();
      relay._isTopFrame = false;
      stubIframes([]);

      relay._handleMessage({ data: { type: 'OTHER' } });
      relay._handleMessage(requestMessage({ selectedText: '' }));
      relay._handleMessage({ data: null });
      relay._handleMessage({ data: { type: 'translateit-invalidate-pending-display', timestamp: Date.now() } });

      expect(parentPostMessage).not.toHaveBeenCalled();
      relay.destroy();

      const top = new TextSelectionWindowRelay();
      const sink = vi.fn();
      top.setSink(sink);
      top._handleMessage({
        data: { type: 'translateit-invalidate-pending-display', timestamp: Date.now() },
        source: { forgedChild: true },
      });
      expect(sink).not.toHaveBeenCalled();
      top.destroy();
    });

    it('accumulates offsets across a two-hop chain into the top frame', () => {
      const intermediate = new TextSelectionWindowRelay();
      intermediate._isTopFrame = false;

      const childB = { parent: window };
      stubIframes([{
        contentWindow: childB,
        getBoundingClientRect: () => ({ left: 50, top: 80 })
      }]);
      intermediate._handleMessage(requestMessage({
        frameId: 'leaf',
        position: { x: 10, y: 20 },
        toolbarPosition: { x: 15, y: 25, _isViewportRelative: true }
      }, childB));

      const [forwarded] = parentPostMessage.mock.calls[0];

      const top = new TextSelectionWindowRelay();
      const deliveries = [];
      top.setSink((data, source) => {
        deliveries.push({
          data,
          source,
          position: adjustForDirectChild(source, data.position) ?? { ...data.position },
          toolbarPosition: adjustForDirectChild(source, data.toolbarPosition) ?? { ...data.toolbarPosition }
        });
      });

      const childA = { parent: window };
      document.querySelectorAll.mockImplementation((s) => (
        s === 'iframe' ? [{ contentWindow: childA, getBoundingClientRect: () => ({ left: 200, top: 300 }) }] : []
      ));
      top._handleMessage({ data: forwarded, source: childA });

      expect(deliveries).toHaveLength(1);
      expect(deliveries[0].position).toEqual({
        x: 10 + 50 + 200,
        y: 20 + 80 + 300,
        _isViewportRelative: true,
        _isAbsolute: false
      });
      expect(deliveries[0].toolbarPosition).toEqual({
        x: 15 + 50 + 200,
        y: 25 + 80 + 300,
        _isViewportRelative: true,
        _isAbsolute: false
      });
      intermediate.destroy();
      top.destroy();
    });

    it('revalidates the original field through a guarded two-hop request', async () => {
      const leaf = new TextSelectionWindowRelay();
      const intermediate = new TextSelectionWindowRelay();
      const top = new TextSelectionWindowRelay();
      const field = document.createElement('textarea');
      intermediate._isTopFrame = false;
      const child = { parent: window };
      stubIframes([{ contentWindow: child, getBoundingClientRect: () => ({ left: 0, top: 0 }) }]);
      const sink = vi.fn();
      top.setSink(sink);
      let port;
      try {
        leaf.postSelectionRequest(requestMessage().data, () => !field.hasAttribute('autocomplete'));
        const [message, , ports] = parentPostMessage.mock.calls[0];
        [port] = ports;
        intermediate._handleMessage({ data: message, ports, source: child });
        const [forwarded, , forwardedPorts] = parentPostMessage.mock.calls[1];
        expect(forwardedPorts).toEqual([port]);
        top._handleMessage({ data: forwarded, ports: forwardedPorts, source: child });

        const canSubmitSelection = sink.mock.calls[0][2];
        await expect(canSubmitSelection()).resolves.toBe(true);
        field.setAttribute('autocomplete', 'one-time-code');
        await expect(canSubmitSelection()).resolves.toBe(false);
      } finally {
        port?.close();
        leaf.destroy();
        intermediate.destroy();
        top.destroy();
      }
    });

    it('keeps an earlier source guard usable until its owner releases it', async () => {
      const leaf = new TextSelectionWindowRelay();
      const top = new TextSelectionWindowRelay();
      const guards = [];
      top.setSink((_data, _source, guard) => guards.push(guard));
      const source = { parent: window };
      let allowed = true;

      leaf.postSelectionRequest(requestMessage({ selectedText: 'A' }).data, () => allowed);
      const [messageA, , [portA]] = parentPostMessage.mock.calls[0];
      top._handleMessage({ data: messageA, source, ports: [portA] });
      const sourcePortA = [...leaf._sourcePorts][0];
      leaf.postSelectionRequest(requestMessage({ selectedText: 'B' }).data, () => true);
      const sourcePortB = [...leaf._sourcePorts].find((port) => port !== sourcePortA);
      const sourcePortBClose = vi.spyOn(sourcePortB, 'close');

      await expect(guards[0]()).resolves.toBe(true);
      allowed = false;
      await expect(guards[0]()).resolves.toBe(false);

      const close = vi.spyOn(portA, 'close');
      const pendingCheck = guards[0]();
      guards[0].release();
      guards[0].release();
      await expect(pendingCheck).resolves.toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
      await flushPromises();
      expect(leaf._sourcePorts).toEqual(new Set([sourcePortB]));
      leaf.destroy();
      expect(sourcePortBClose).toHaveBeenCalledTimes(1);
      top.destroy();
    });

    it('releases a buffered source guard when a newer request supersedes it', async () => {
      const leaf = new TextSelectionWindowRelay();
      const top = new TextSelectionWindowRelay();
      const activation = deferred();
      top.setEnsureActive(() => activation.promise);
      const source = { parent: window };

      leaf.postSelectionRequest(requestMessage({ selectedText: 'buffered A' }).data, () => true);
      const [messageA, , [portA]] = parentPostMessage.mock.calls[0];
      top._handleMessage({ data: messageA, source, ports: [portA] });
      const sourcePortA = [...leaf._sourcePorts][0];

      leaf.postSelectionRequest(requestMessage({ selectedText: 'buffered B' }).data, () => true);
      const [messageB, , [portB]] = parentPostMessage.mock.calls[1];
      top._handleMessage({ data: messageB, source, ports: [portB] });
      await flushPromises();

      expect(top._pendingRequest.data.selectedText).toBe('buffered B');
      expect(leaf._sourcePorts.has(sourcePortA)).toBe(false);

      activation.resolve();
      top.destroy();
      leaf.destroy();
    });

    it('accumulates nested fragment offsets without inventing selection geometry', () => {
      const intermediate = new TextSelectionWindowRelay();
      intermediate._isTopFrame = false;
      const child = { parent: window };
      stubIframes([{
        contentWindow: child,
        getBoundingClientRect: () => ({ left: 50, top: 80 })
      }]);
      intermediate._handleMessage(requestMessage({
        position: null,
        toolbarPosition: { x: 15, y: 25 }
      }, child));
      const [forwarded] = parentPostMessage.mock.calls[0];

      const top = new TextSelectionWindowRelay();
      top.setSink(vi.fn());
      const parentChild = { parent: window };
      document.querySelectorAll.mockImplementation((selector) => selector === 'iframe' ? [{
        contentWindow: parentChild,
        getBoundingClientRect: () => ({ left: 200, top: 300 })
      }] : []);
      top._handleMessage({ data: forwarded, source: parentChild });

      expect(top._sink.mock.calls[0][0].position).toBeNull();
      expect(top._sink.mock.calls[0][0].toolbarPosition).toEqual({
        // The top relay delivers child-relative coordinates; its EventCoordinator adds the final iframe offset.
        x: 65, y: 105, _isViewportRelative: true, _isAbsolute: false
      });
      intermediate.destroy();
      top.destroy();
    });
  });

  describe('sink ownership', () => {
    it('clears the sink on owner cleanup so no stale delivery reaches the owner', () => {
      const sinkA = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setSink(sinkA);

      relay.clearSink(sinkA);
      expect(relay._sink).toBeNull();

      relay._handleMessage(requestMessage());
      expect(sinkA).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('a replacement sink survives stale previous-owner cleanup', () => {
      const sinkA = vi.fn();
      const sinkB = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setSink(sinkA);
      relay.setSink(sinkB);

      relay.clearSink(sinkA);

      const data = requestMessage().data;
      const source = { parent: window };
      relay._handleMessage({ data, source });
      expect(sinkB).toHaveBeenCalledTimes(1);
      expect(sinkA).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('clearSink only succeeds for the exact registered sink', () => {
      const sinkA = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setSink(sinkA);

      relay.clearSink();
      relay.clearSink(vi.fn());

      expect(relay._sink).toBe(sinkA);
      relay.destroy();
    });
  });

  describe('single ownership', () => {
    it('installs a single message listener across repeated getInstance calls', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      getTextSelectionWindowRelay();
      getTextSelectionWindowRelay();
      getTextSelectionWindowRelay();

      const messageAdds = addSpy.mock.calls.filter(([type]) => type === 'message');
      expect(messageAdds).toHaveLength(1);
    });

    it('does not add a listener when (re)registering the sink', () => {
      const relay = getTextSelectionWindowRelay();
      const addSpy = vi.spyOn(window, 'addEventListener');

      relay.setSink(vi.fn());
      relay.clearSink();
      relay.setSink(vi.fn());

      const messageAdds = addSpy.mock.calls.filter(([type]) => type === 'message');
      expect(messageAdds).toHaveLength(0);
    });

    it('removes the listener on destroy and re-installs exactly one on re-acquire', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      getTextSelectionWindowRelay().destroy();
      getTextSelectionWindowRelay();

      const messageAdds = addSpy.mock.calls.filter(([type]) => type === 'message');
      const messageRemoves = removeSpy.mock.calls.filter(([type]) => type === 'message');
      expect(messageAdds.length - messageRemoves.length).toBe(1);
      expect(messageRemoves).toHaveLength(1);
    });
  });

  describe('activation lifecycle', () => {
    it('keeps pending and in-flight state while the activation promise is unresolved', async () => {
      const activation = deferred();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(() => activation.promise);

      relay._handleMessage(requestMessage({ selectedText: 'deferred' }));

      expect(relay._activationPromise).not.toBeNull();
      expect(relay._pendingRequest).not.toBeNull();
      expect(relay._pendingRequest.data.selectedText).toBe('deferred');

      await flushPromises();
      expect(relay._activationPromise).not.toBeNull();
      expect(relay._pendingRequest).not.toBeNull();

      activation.resolve();
      relay.destroy();
    });

    it('delivers pending exactly once when the sink registers before a deferred activation resolves', async () => {
      const sink = vi.fn();
      const activation = deferred();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(() => activation.promise);

      relay._handleMessage(requestMessage({ selectedText: 'deferred' }));
      relay.setSink(sink);

      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink.mock.calls[0][0].selectedText).toBe('deferred');

      activation.resolve();
      await flushPromises();

      expect(sink).toHaveBeenCalledTimes(1);
      expect(relay._pendingRequest).toBeNull();
      relay.destroy();
    });

    it('drops pending only after a deferred activation resolves without a sink', async () => {
      const activation = deferred();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(() => activation.promise);

      relay._handleMessage(requestMessage({ selectedText: 'deferred' }));

      await flushPromises();
      expect(relay._pendingRequest).not.toBeNull();

      activation.resolve();
      await flushPromises();

      expect(relay._pendingRequest).toBeNull();
      expect(relay._activationPromise).toBeNull();
      relay.destroy();
    });

    it('does not drop a request that arrives while an activation is in flight', async () => {
      const sink = vi.fn();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(() => new Promise(() => {}));
      relay._handleMessage(requestMessage({ selectedText: 'during-activation' }));

      relay.setSink(sink);
      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink.mock.calls[0][0].selectedText).toBe('during-activation');
      relay.destroy();
    });

    it('retries activation after the callback rejects and delivers a later request', async () => {
      const sink = vi.fn();
      const ensureActive = vi.fn()
        .mockRejectedValueOnce(new Error('first attempt failed'))
        .mockResolvedValueOnce();
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(ensureActive);

      relay._handleMessage(requestMessage({ selectedText: 'first' }));
      await flushPromises();

      relay._handleMessage(requestMessage({ selectedText: 'second' }));
      relay.setSink(sink);
      await flushPromises();

      expect(ensureActive).toHaveBeenCalledTimes(2);
      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink.mock.calls[0][0].selectedText).toBe('second');
      relay.destroy();
    });

    it('starts fresh activation on the next request after a failed attempt', async () => {
      const ensureActive = vi.fn().mockRejectedValue(new Error('boom'));
      const relay = new TextSelectionWindowRelay();
      relay.setEnsureActive(ensureActive);

      relay._handleMessage(requestMessage({ selectedText: 'A' }));
      await flushPromises();
      relay._handleMessage(requestMessage({ selectedText: 'B' }));
      await flushPromises();

      expect(ensureActive).toHaveBeenCalledTimes(2);
      expect(relay._pendingRequest).toBeNull();
      relay.destroy();
    });
  });

  describe('installTextSelectionWindowRelay', () => {
    it('activates the windows feature on the content core, not via loadFeatureFromMain', async () => {
      const loadFeature = vi.fn().mockReturnValue(Promise.resolve());
      const loadFeatureFromMain = vi.fn();
      const relay = installTextSelectionWindowRelay({ loadFeature, loadFeatureFromMain });

      relay._handleMessage(requestMessage());
      await flushPromises();

      expect(loadFeature).toHaveBeenCalledWith('windowsManager');
      expect(loadFeatureFromMain).not.toHaveBeenCalled();
      relay.destroy();
    });

    it('governs the relay lifecycle by the returned loadFeature promise', async () => {
      const activation = deferred();
      const loadFeature = vi.fn().mockReturnValue(activation.promise);
      const relay = installTextSelectionWindowRelay({ loadFeature });

      relay._handleMessage(requestMessage({ selectedText: 'deferred' }));
      await flushPromises();

      // Feature still loading: activation stays in-flight, pending retained.
      expect(relay._activationPromise).not.toBeNull();
      expect(relay._pendingRequest).not.toBeNull();

      activation.resolve();
      await flushPromises();

      // Only after the returned promise resolves does the settle-drop run.
      expect(relay._activationPromise).toBeNull();
      expect(relay._pendingRequest).toBeNull();
      relay.destroy();
    });

    it('tolerates a core without loadFeature support', async () => {
      const relay = installTextSelectionWindowRelay({});
      relay._handleMessage(requestMessage());
      await flushPromises();
      expect(relay._pendingRequest).toBeNull();
      relay.destroy();
    });
  });
});
