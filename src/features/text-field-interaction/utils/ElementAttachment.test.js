import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class {
    addEventListener(target, type, handler, options) {
      target.addEventListener(type, handler, options);
    }
    trackResource() {}
    cleanup() {}
  },
}));
vi.mock('./PositionCalculator.js', () => ({
  PositionCalculator: {
    calculateOptimalPosition: () => ({ top: 0, left: 0, placement: 'top-right' }),
    getViewportInfo: () => ({}),
  },
}));

import { ElementAttachment } from './ElementAttachment.js';

describe('ElementAttachment shadow-root scroll dismissal', () => {
  const attachments = [];
  afterEach(() => {
    attachments.splice(0).forEach((attachment) => attachment.detach());
    document.body.replaceChildren();
  });

  it('dismisses on a nested shadow-internal scroll and removes listeners on detach', () => {
    const outerHost = document.createElement('div');
    document.body.append(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outerRoot.append(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const target = document.createElement('textarea');
    innerRoot.append(target);

    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('nested', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    target.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledWith({
      iconId: 'nested',
      dismiss: true,
      reason: 'scroll-started',
    });
    expect(attachment._scrollHandler).toBeNull();

    const updateCount = onUpdate.mock.calls.length;
    attachment.detach();
    outerRoot.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledTimes(updateCount);
  });

  it('registers only discovered roots and dismisses once for repeated scroll events', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const target = document.createElement('input');
    root.append(target);
    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('once', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    target.dispatchEvent(new Event('scroll'));
    target.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    attachment.detach();
    expect(attachment._shadowScrollRoots).toEqual([]);
  });

  it('removes listeners from every nested root when detached before any scroll', () => {
    const outerHost = document.createElement('div');
    document.body.append(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outerRoot.append(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const target = document.createElement('textarea');
    innerRoot.append(target);
    const removeOuter = vi.spyOn(outerRoot, 'removeEventListener');
    const removeInner = vi.spyOn(innerRoot, 'removeEventListener');
    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('detach', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    const scrollHandler = attachment._scrollHandler;
    attachment.detach();

    expect(removeOuter).toHaveBeenCalledWith('scroll', scrollHandler, { capture: true });
    expect(removeInner).toHaveBeenCalledWith('scroll', scrollHandler, { capture: true });
    outerRoot.dispatchEvent(new Event('scroll'));
    innerRoot.dispatchEvent(new Event('scroll'));
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
