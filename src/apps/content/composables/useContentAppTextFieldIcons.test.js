/* eslint-disable vue/one-component-per-file -- mount small test harness components */
import { createApp, defineComponent } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageEventBus } from '@/core/PageEventBus.js';
import { useContentAppTextFieldIcons } from './useContentAppTextFieldIcons.js';

describe('iframe text field icon event readiness', () => {
  let app;
  const listeners = [];
  afterEach(() => {
    app?.unmount();
    app = null;
    for (const [bus, event, callback] of listeners.splice(0)) bus.off(event, callback);
    document.body.replaceChildren();
  });

  it('acknowledges readiness after listeners register and captures the first event for this document only', () => {
    let icons;
    const onReady = vi.fn();
    const tracker = { addEventListener: (bus, event, callback) => {
      bus.on(event, callback);
      listeners.push([bus, event, callback]);
    } };
    app = createApp(defineComponent({
      setup() {
        icons = useContentAppTextFieldIcons(tracker, { onReady });
        return () => null;
      },
    }));
    app.mount(document.body.appendChild(document.createElement('div')));

    expect(onReady).toHaveBeenCalledExactlyOnceWith(true);
    const target = document.body.appendChild(document.createElement('textarea'));
    pageEventBus.emit('add-field-icon', { id: 'first', targetElement: target, position: { top: 1, left: 2 } });
    const nestedDocument = document.implementation.createHTMLDocument('nested same-origin frame');
    const nestedTarget = nestedDocument.createElement('textarea');
    nestedDocument.body.append(nestedTarget);
    pageEventBus.emit('add-field-icon', { id: 'nested', targetElement: nestedTarget, position: { top: 3, left: 4 } });

    expect(icons.activeIcons.value.map(icon => icon.id)).toEqual(['first']);
  });

  it('rolls back partial listener registration and reports failure', () => {
    const onReady = vi.fn();
    let attempts = 0;
    const tracker = {
      addEventListener: (bus, event, callback) => {
        attempts += 1;
        if (attempts === 2) throw new Error('listener registration failed');
        bus.on(event, callback);
        listeners.push([bus, event, callback]);
      },
    };
    app = createApp(defineComponent({
      setup() {
        useContentAppTextFieldIcons(tracker, { onReady });
        return () => null;
      },
    }));
    expect(() => app.mount(document.body.appendChild(document.createElement('div')))).toThrow('listener registration failed');
    expect(onReady).toHaveBeenCalledExactlyOnceWith(false);
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')).toBeUndefined();
  });

});
