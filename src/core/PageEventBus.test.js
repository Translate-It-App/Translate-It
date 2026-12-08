import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pageEventBus, WINDOWS_MANAGER_EVENTS, WindowsManagerEvents } from './PageEventBus.js';

// Mock logger
vi.mock('../shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

describe('PageEventBus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Clear all listeners from the window to ensure test isolation
    // Since pageEventBus uses window as the bus
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('should subscribe to and emit events', () => {
    const callback = vi.fn();
    const eventName = 'test-event';
    const payload = { data: 'test-data' };

    pageEventBus.on(eventName, callback);
    pageEventBus.emit(eventName, payload);

    expect(callback).toHaveBeenCalledWith(payload);
  });

  it('should allow unsubscribing from events', () => {
    const callback = vi.fn();
    const eventName = 'test-event';

    const unsubscribe = pageEventBus.on(eventName, callback);
    unsubscribe();
    pageEventBus.emit(eventName, { data: 'test' });

    expect(callback).not.toHaveBeenCalled();
  });

  it('should allow unsubscribing using off()', () => {
    const callback = vi.fn();
    const eventName = 'test-event';

    pageEventBus.on(eventName, callback);
    pageEventBus.off(eventName, callback);
    pageEventBus.emit(eventName, { data: 'test' });

    expect(callback).not.toHaveBeenCalled();
  });

  it('should handle multiple listeners for the same event', () => {
    const callback1 = vi.fn();
    const callback2 = vi.fn();
    const eventName = 'test-event';

    pageEventBus.on(eventName, callback1);
    pageEventBus.on(eventName, callback2);
    pageEventBus.emit(eventName, { data: 'test' });

    expect(callback1).toHaveBeenCalled();
    expect(callback2).toHaveBeenCalled();
  });

  it('keeps iframe-first initialization local, then creates an independent top-frame bus', async () => {
    const topWindow = window;
    const topDocument = document;
    const originalBusDescriptor = Object.getOwnPropertyDescriptor(topWindow, 'pageEventBus');
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    delete topWindow.pageEventBus;
    try {
      const childWindow = iframe.contentWindow;
      vi.stubGlobal('window', childWindow);
      vi.stubGlobal('document', childWindow.document);
      vi.resetModules();

      const childBus = (await import('./PageEventBus.js')).pageEventBus;
      expect(childWindow.pageEventBus).toBe(childBus);
      expect(topWindow.pageEventBus).toBeUndefined();

      iframe.remove();
      vi.stubGlobal('window', topWindow);
      vi.stubGlobal('document', topDocument);
      vi.resetModules();
      const topBus = (await import('./PageEventBus.js')).pageEventBus;

      expect(topBus).not.toBe(childBus);
      expect(topBus.bus).toBe(topWindow);
      expect(topWindow.pageEventBus).toBe(topBus);
    } finally {
      iframe.remove();
      if (originalBusDescriptor) {
        Object.defineProperty(topWindow, 'pageEventBus', originalBusDescriptor);
      } else {
        delete topWindow.pageEventBus;
      }
      vi.stubGlobal('window', topWindow);
      vi.stubGlobal('document', topDocument);
    }
  });

  it('rejects a singleton owned by a replaced document after child navigation', async () => {
    const originalWindow = window;
    const originalDocument = document;
    const topWindow = {};
    const oldDocument = {};
    const navigatedDocument = {};
    const staleBus = {
      bus: topWindow,
      ownerDocument: oldDocument,
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    };
    topWindow.pageEventBus = staleBus;
    vi.stubGlobal('window', topWindow);
    vi.stubGlobal('document', navigatedDocument);

    try {
      vi.resetModules();
      const { pageEventBus: currentBus } = await import('./PageEventBus.js');

      expect(staleBus.bus).toBe(topWindow);
      expect(staleBus.ownerDocument).not.toBe(navigatedDocument);
      expect(currentBus).not.toBe(staleBus);
      expect(currentBus.bus).toBe(topWindow);
      expect(currentBus.ownerDocument).toBe(navigatedDocument);
      expect(topWindow.pageEventBus).toBe(currentBus);
    } finally {
      vi.stubGlobal('window', originalWindow);
      vi.stubGlobal('document', originalDocument);
    }
  });

  it('reuses a valid same-frame singleton across duplicate module bundles', async () => {
    vi.resetModules();
    const firstBus = (await import('./PageEventBus.js')).pageEventBus;
    vi.resetModules();
    const duplicateBundleBus = (await import('./PageEventBus.js')).pageEventBus;

    expect(duplicateBundleBus).toBe(firstBus);
  });
});

describe('WindowsManagerEvents', () => {
  it('should emit SHOW_WINDOW event with correct payload', () => {
    const callback = vi.fn();
    pageEventBus.on(WINDOWS_MANAGER_EVENTS.SHOW_WINDOW, callback);

    const payload = { id: 'test-id', text: 'hello' };
    WindowsManagerEvents.showWindow(payload);

    expect(callback).toHaveBeenCalledWith(payload);
  });

  it('should emit UPDATE_WINDOW event with id in payload', () => {
    const callback = vi.fn();
    pageEventBus.on(WINDOWS_MANAGER_EVENTS.UPDATE_WINDOW, callback);

    const id = 'test-id';
    const detail = { translatedText: 'salam' };
    WindowsManagerEvents.updateWindow(id, detail);

    expect(callback).toHaveBeenCalledWith({ id, ...detail });
  });

  it('should emit DISMISS_WINDOW event', () => {
    const callback = vi.fn();
    pageEventBus.on(WINDOWS_MANAGER_EVENTS.DISMISS_WINDOW, callback);

    const id = 'test-id';
    WindowsManagerEvents.dismissWindow(id, false);

    expect(callback).toHaveBeenCalledWith({ id, withAnimation: false });
  });

  it('should emit DISMISS_ICON event', () => {
    const callback = vi.fn();
    pageEventBus.on(WINDOWS_MANAGER_EVENTS.DISMISS_ICON, callback);

    const id = 'test-id';
    WindowsManagerEvents.dismissIcon(id);

    expect(callback).toHaveBeenCalledWith({ id });
  });

  it('should emit ICON_CLICKED event', () => {
    const callback = vi.fn();
    pageEventBus.on(WINDOWS_MANAGER_EVENTS.ICON_CLICKED, callback);

    const payload = { id: 'test-id', x: 10, y: 20 };
    WindowsManagerEvents.iconClicked(payload);

    expect(callback).toHaveBeenCalledWith(payload);
  });
});
