import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PositionCalculator } from './PositionCalculator.js';

// Mock logger
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

describe('PositionCalculator', () => {
  const mockIconSize = { width: 28, height: 28 };
  
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Mock viewport
    vi.stubGlobal('innerWidth', 1024);
    vi.stubGlobal('innerHeight', 768);
    vi.stubGlobal('pageXOffset', 0);
    vi.stubGlobal('pageYOffset', 0);
  });

  describe('calculateOptimalPosition', () => {
    it('centers a single-line icon at the inline end', () => {
      const el = document.createElement('input');
      document.body.append(el);
      // Mock getBoundingClientRect
      el.getBoundingClientRect = vi.fn(() => ({
        top: 300,
        left: 400,
        bottom: 330,
        right: 600,
        width: 200,
        height: 30,
        x: 400,
        y: 300
      }));

      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize);

      expect(result.top).toBe(301);
      expect(result.left).toBe(568);
      expect(result.placement).toBe('inside-right');
    });

    it('should calculate inside-bottom-right for a textarea (multiline)', () => {
      const el = document.createElement('textarea');
      document.body.append(el);
      el.getBoundingClientRect = vi.fn(() => ({
        top: 300,
        left: 400,
        bottom: 500,
        right: 600,
        width: 200,
        height: 200,
        x: 400,
        y: 300
      }));

      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize);

      expect(result.top).toBe(468);
      expect(result.left).toBe(568);
      expect(result.placement).toBe('inside-bottom-right');
    });

    it('centers a short textarea instead of bottom-aligning it', () => {
      const el = document.createElement('textarea');
      document.body.append(el);
      el.getBoundingClientRect = () => ({ left: 200, top: 200, right: 400, bottom: 232, width: 200, height: 32 });

      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: false });

      expect(result.top).toBe(202);
      expect(result.placement).toBe('inside-right');
    });

    it('should handle edge of viewport (bottom-right corner)', () => {
      const el = document.createElement('input');
      document.body.append(el);
      // Positioned near bottom-right of viewport (1024x768)
      el.getBoundingClientRect = vi.fn(() => ({
        top: 700,
        left: 900,
        bottom: 730,
        right: 1000,
        width: 100,
        height: 30,
        x: 900,
        y: 700
      }));

      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize);

      // Top-right would be: 700 - 28 - 4 = 668 (Valid)
      // Left: 1000 - 28 = 972. 972 + 28 = 1000 (Within 1024 - 8 margin = 1016)
      // So top-right is still valid.
      expect(result.placement).toBe('inside-right');
    });

    it('does not place an icon for a detached field', () => {
      const el = document.createElement('input');
      expect(PositionCalculator.calculateOptimalPosition(el, mockIconSize)).toBeNull();
    });

    it('uses logical inline-end for RTL and clips to the visible ancestor box', () => {
      const clip = document.createElement('div');
      const el = document.createElement('input');
      document.body.append(clip);
      clip.append(el);
      clip.style.overflowX = 'hidden';
      clip.style.overflowY = 'hidden';
      clip.getBoundingClientRect = () => ({ left: 100, top: 100, right: 260, bottom: 200, width: 160, height: 100 });
      Object.defineProperties(clip, { clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { value: 160 }, clientHeight: { value: 100 } });
      el.dir = 'rtl';
      el.getBoundingClientRect = () => ({ left: 80, top: 120, right: 300, bottom: 150, width: 220, height: 30 });
      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: false });
      expect(result.left).toBe(104);
      expect(result.placement).toBe('inside-left');
      document.body.removeChild(clip);
    });

    it('does not clip to an overflow-visible ancestor', () => {
      const wrapper = document.createElement('div');
      const target = document.createElement('textarea');
      document.body.append(wrapper);
      wrapper.append(target);
      wrapper.style.overflow = 'visible';
      wrapper.getBoundingClientRect = () => ({ left: 100, top: 100, right: 120, bottom: 145, width: 20, height: 45 });
      target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 });

      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize)).toMatchObject({ left: 268, top: 168 });
      wrapper.remove();
    });

    it('allows explicitly visible fields and frames inside visibility-hidden ancestors', () => {
      const ancestor = document.createElement('div');
      const target = document.createElement('input');
      ancestor.style.visibility = 'hidden';
      target.style.visibility = 'visible';
      document.body.append(ancestor);
      ancestor.append(target);
      target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 140, width: 200, height: 40 });
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false })).not.toBeNull();
      target.style.visibility = 'hidden';
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false })).toBeNull();
      ancestor.remove();

      const frameAncestor = document.createElement('div');
      const frame = document.createElement('iframe');
      frameAncestor.style.visibility = 'hidden';
      frame.style.visibility = 'visible';
      document.body.append(frameAncestor);
      frameAncestor.append(frame);
      frame.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400 });
      Object.defineProperties(frame, {
        clientWidth: { value: 600 }, clientHeight: { value: 400 },
        offsetWidth: { value: 600 }, offsetHeight: { value: 400 }
      });
      const field = frame.contentDocument.createElement('input');
      frame.contentDocument.body.append(field);
      Object.defineProperties(frame.contentWindow, {
        innerWidth: { configurable: true, value: 600 }, innerHeight: { configurable: true, value: 400 }
      });
      field.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 140, width: 200, height: 40 });
      expect(PositionCalculator.calculateOptimalPosition(field, mockIconSize, { checkCollisions: false })).not.toBeNull();
      frame.style.visibility = 'hidden';
      expect(PositionCalculator.calculateOptimalPosition(field, mockIconSize, { checkCollisions: false })).toBeNull();
      frameAncestor.remove();
    });

    it('continues rejecting opacity-zero and display-none ancestors', () => {
      const ancestor = document.createElement('div');
      const target = document.createElement('input');
      document.body.append(ancestor);
      ancestor.append(target);
      target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 140, width: 200, height: 40 });
      ancestor.style.opacity = '0';
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false })).toBeNull();
      ancestor.style.opacity = '';
      ancestor.style.display = 'none';
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false })).toBeNull();
      ancestor.remove();
    });

    it('follows open shadow roots when finding clipping ancestors', () => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      const clip = document.createElement('div');
      const target = document.createElement('textarea');
      root.append(clip);
      clip.append(target);
      clip.style.overflowX = 'hidden';
      clip.style.overflowY = 'hidden';
      clip.getBoundingClientRect = () => ({ left: 100, top: 100, right: 260, bottom: 240, width: 160, height: 140 });
      Object.defineProperties(clip, {
        clientLeft: { value: 0 }, clientTop: { value: 0 },
        clientWidth: { value: 160 }, clientHeight: { value: 140 }
      });
      target.getBoundingClientRect = () => ({ left: 80, top: 110, right: 300, bottom: 210, width: 220, height: 100 });

      const result = PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false });

      expect(result.left).toBe(228);
      expect(result.placement).toBe('inside-bottom-right');
      host.remove();
    });

    it('returns null when the visible field fragment cannot contain a safe icon', () => {
      const el = document.createElement('input');
      document.body.append(el);
      el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 12, bottom: 20, width: 12, height: 20 });
      expect(PositionCalculator.calculateOptimalPosition(el, mockIconSize)).toBeNull();
    });

    it('falls back to 24px on desktop only when the 28px icon cannot fit', () => {
      const el = document.createElement('input');
      document.body.append(el);
      el.getBoundingClientRect = () => ({ left: 10, top: 10, right: 35, bottom: 40, width: 25, height: 30 });
      expect(PositionCalculator.calculateOptimalPosition(el, null, { checkCollisions: false })).toMatchObject({
        width: 24, height: 24
      });
      vi.stubGlobal('innerWidth', 500);
      expect(PositionCalculator.calculateOptimalPosition(el, null, { checkCollisions: false })).toBeNull();
      el.remove();
    });

    it('uses the top-level viewport for narrow iframe presentation without changing local geometry', () => {
      const frame = document.createElement('iframe');
      document.body.append(frame);
      const localWin = frame.contentWindow;
      Object.defineProperties(localWin, {
        innerWidth: { configurable: true, value: 300 },
        innerHeight: { configurable: true, value: 200 }
      });
      Object.defineProperties(frame.contentDocument.documentElement, {
        clientWidth: { configurable: true, value: 300 },
        clientHeight: { configurable: true, value: 200 }
      });
      frame.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 });
      Object.defineProperties(frame, {
        clientWidth: { value: 300 }, clientHeight: { value: 200 },
        offsetWidth: { value: 300 }, offsetHeight: { value: 200 }
      });
      const field = frame.contentDocument.createElement('input');
      frame.contentDocument.body.append(field);
      field.getBoundingClientRect = () => ({ left: 20, top: 20, right: 280, bottom: 60, width: 260, height: 40 });

      expect(PositionCalculator.calculateOptimalPosition(field, null, { checkCollisions: false }))
        .toMatchObject({ width: 28, height: 28, left: 248 });

      field.getBoundingClientRect = () => ({ left: 10, top: 10, right: 35, bottom: 40, width: 25, height: 30 });
      expect(PositionCalculator.calculateOptimalPosition(field, null, { checkCollisions: false }))
        .toMatchObject({ width: 24, height: 24 });

      field.getBoundingClientRect = () => ({ left: 20, top: 20, right: 80, bottom: 60, width: 60, height: 40 });
      const topWindow = localWin.top;
      const topWidth = Object.getOwnPropertyDescriptor(topWindow, 'innerWidth');
      Object.defineProperty(topWindow, 'innerWidth', { configurable: true, value: 500 });
      expect(PositionCalculator.getPresentationViewportWidth(localWin)).toBe(500);
      expect(PositionCalculator.calculateOptimalPosition(field, null, { checkCollisions: false }))
        .toMatchObject({ width: 32, height: 32 });
      Object.defineProperty(topWindow, 'innerWidth', topWidth);
      frame.remove();
    });

    it('falls back to the field viewport when top-level access is restricted', () => {
      const restrictedWindow = {
        innerWidth: 900,
        get top() { throw new DOMException('Blocked', 'SecurityError'); }
      };
      expect(() => PositionCalculator.getPresentationViewportWidth(restrictedWindow)).not.toThrow();
      expect(PositionCalculator.getPresentationViewportWidth(restrictedWindow)).toBe(900);
    });

    it('uses desktop presentation in a narrow nested same-origin frame', () => {
      const outer = document.createElement('iframe');
      document.body.append(outer);
      const inner = outer.contentDocument.createElement('iframe');
      outer.contentDocument.body.append(inner);
      Object.defineProperties(outer.contentWindow, {
        innerWidth: { configurable: true, value: 500 },
        innerHeight: { configurable: true, value: 400 }
      });
      Object.defineProperties(outer.contentDocument.documentElement, {
        clientWidth: { configurable: true, value: 500 },
        clientHeight: { configurable: true, value: 400 }
      });
      Object.defineProperties(outer, {
        clientWidth: { value: 500 }, clientHeight: { value: 400 },
        offsetWidth: { value: 500 }, offsetHeight: { value: 400 }
      });
      outer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 400, width: 500, height: 400 });
      Object.defineProperties(inner.contentWindow, {
        innerWidth: { configurable: true, value: 400 },
        innerHeight: { configurable: true, value: 300 }
      });
      Object.defineProperties(inner.contentDocument.documentElement, {
        clientWidth: { configurable: true, value: 400 },
        clientHeight: { configurable: true, value: 300 }
      });
      Object.defineProperties(inner, {
        clientWidth: { value: 400 }, clientHeight: { value: 300 },
        offsetWidth: { value: 400 }, offsetHeight: { value: 300 }
      });
      inner.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 });
      const field = inner.contentDocument.createElement('input');
      inner.contentDocument.body.append(field);
      field.getBoundingClientRect = () => ({ left: 20, top: 20, right: 300, bottom: 60, width: 280, height: 40 });

      expect(PositionCalculator.getPresentationViewportWidth(inner.contentWindow)).toBe(inner.contentWindow.top.innerWidth);
      expect(inner.contentWindow.top.innerWidth).toBeGreaterThan(768);
      expect(inner.contentWindow.innerWidth).toBeLessThan(768);
      expect(outer.contentWindow.innerWidth).toBeLessThan(768);
      expect(PositionCalculator.calculateOptimalPosition(field, null, { checkCollisions: false }))
        .toMatchObject({ width: 28, height: 28 });
      inner.remove();
      outer.remove();
    });

    it('rechecks collisions using the compact dimensions after a 28px collision', () => {
      const el = document.createElement('input');
      document.body.append(el);
      el.getBoundingClientRect = () => ({ left: 10, top: 10, right: 40, bottom: 40, width: 30, height: 30 });
      const collision = vi.spyOn(PositionCalculator, 'hasCollision')
        .mockImplementation((_position, size) => size.width === 28);
      expect(PositionCalculator.calculateOptimalPosition(el, null, { checkCollisions: true }))
        .toMatchObject({ width: 24, height: 24 });
      expect(collision.mock.calls.map(([, size]) => size.width)).toContain(24);
      collision.mockRestore();
      el.remove();
    });

    it('keeps existing icon size and treats a tall input as single-line', () => {
      const el = document.createElement('input');
      document.body.append(el);
      el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 220, bottom: 180, width: 120, height: 80 });
      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: false });
      expect(result.height).toBe(28);
      expect(result.placement).toBe('inside-right');
    });

    it('tries inline-start when a visible control collides with inline-end', () => {
      const el = document.createElement('input');
      const button = document.createElement('button');
      document.body.append(el, button);
      el.getBoundingClientRect = () => ({ left: 300, top: 300, right: 500, bottom: 340, width: 200, height: 40 });
      button.getBoundingClientRect = () => ({ left: 470, top: 306, right: 498, bottom: 334, width: 28, height: 28 });
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: (x) => x > 450 ? [button] : [el]
      });
      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: true });
      expect(result.placement).toBe('inside-left');
      delete document.elementsFromPoint;
      document.body.replaceChildren();
    });

    it('keeps nested open-root hit order independent and queries every stack once', () => {
      const outerHost = document.createElement('div');
      document.body.append(outerHost);
      const outerRoot = outerHost.attachShadow({ mode: 'open' });
      const innerHost = document.createElement('div');
      const outerAncestor = document.createElement('section');
      const outerWrapper = document.createElement('div');
      outerWrapper.append(innerHost);
      outerAncestor.append(outerWrapper);
      outerRoot.append(outerAncestor);
      const innerRoot = innerHost.attachShadow({ mode: 'open' });
      const innerAncestor = document.createElement('section');
      const innerWrapper = document.createElement('div');
      const target = document.createElement('input');
      const innerBehind = document.createElement('div');
      const outerObstacle = document.createElement('button');
      const documentOverlay = document.createElement('div');
      innerAncestor.append(innerWrapper);
      innerWrapper.append(target);
      innerRoot.append(innerAncestor, innerBehind);
      outerRoot.append(outerObstacle);
      [innerBehind, outerObstacle, documentOverlay].forEach(el => {
        el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      });
      const outerQuery = vi.fn(() => [innerHost]);
      const innerQuery = vi.fn(() => [target, innerBehind]);
      const documentQuery = vi.fn(() => [outerHost]);
      Object.defineProperty(outerRoot, 'elementsFromPoint', { configurable: true, value: outerQuery });
      Object.defineProperty(innerRoot, 'elementsFromPoint', { configurable: true, value: innerQuery });
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: documentQuery });

      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      outerQuery.mockReturnValue([outerObstacle, innerHost]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      outerQuery.mockReturnValue([innerHost]);
      documentQuery.mockReturnValue([documentOverlay, outerHost]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      expect(documentQuery).toHaveBeenCalledTimes(3);
      expect(outerQuery).toHaveBeenCalledTimes(3);
      expect(innerQuery).toHaveBeenCalledTimes(3);
      delete document.elementsFromPoint;
      outerHost.remove();
    });

    it('ignores transparent structural siblings behind a ChatGPT-shaped editable', () => {
      const target = document.createElement('div');
      target.setAttribute('contenteditable', 'true');
      const descendant = document.createElement('span');
      const sibling = document.createElement('div');
      target.append(descendant);
      document.body.append(target, sibling);
      target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 664, bottom: 152, width: 564, height: 52 });
      descendant.getBoundingClientRect = () => ({ left: 100, top: 100, right: 664, bottom: 152, width: 564, height: 52 });
      sibling.getBoundingClientRect = () => ({ left: 100, top: 100, right: 664, bottom: 152, width: 564, height: 52 });
      sibling.style.background = 'transparent';
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [descendant, target, sibling]
      });
      expect(PositionCalculator.calculateOptimalPosition(target, null, { checkCollisions: true }))
        .toMatchObject({ width: 28, height: 28 });
      delete document.elementsFromPoint;
      document.body.replaceChildren();
    });

    it('uses a slotted document target as the document hit-stack anchor', () => {
      const host = document.createElement('div');
      const slot = document.createElement('slot');
      const target = document.createElement('div');
      const sibling = document.createElement('div');
      const overlay = document.createElement('button');
      host.append(target);
      document.body.append(host, sibling);
      const root = host.attachShadow({ mode: 'open' });
      root.append(slot);
      [target, sibling, overlay].forEach(el => {
        el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      });
      const rootQuery = vi.fn(() => [target, sibling]);
      const documentQuery = vi.fn(() => [target, sibling, host]);
      Object.defineProperty(root, 'elementsFromPoint', { configurable: true, value: rootQuery });
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: documentQuery });

      expect(target.assignedSlot).toBe(slot);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      rootQuery.mockReturnValue([overlay, target, sibling]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      rootQuery.mockReturnValue([target, sibling]);
      documentQuery.mockReturnValue([overlay, target, sibling, host]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      expect(rootQuery).toHaveBeenCalledTimes(3);
      expect(documentQuery).toHaveBeenCalledTimes(3);

      delete document.elementsFromPoint;
      host.remove();
    });

    it('keeps all document hits when a slotted target or its host is missing', () => {
      const host = document.createElement('div');
      const slot = document.createElement('slot');
      const target = document.createElement('div');
      const obstacle = document.createElement('button');
      host.append(target);
      document.body.append(host, obstacle);
      const root = host.attachShadow({ mode: 'open' });
      root.append(slot);
      obstacle.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      Object.defineProperty(root, 'elementsFromPoint', {
        configurable: true, value: () => [slot]
      });
      const query = vi.fn(() => [obstacle, host]);
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: query });

      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      query.mockReturnValue([obstacle]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);

      delete document.elementsFromPoint;
      host.remove();
    });

    it('keeps the document target anchor through nested slot assignments', () => {
      const outerHost = document.createElement('div');
      const innerHost = document.createElement('div');
      const target = document.createElement('div');
      const sibling = document.createElement('div');
      const overlay = document.createElement('button');
      const outerSlot = document.createElement('slot');
      const innerSlot = document.createElement('slot');
      outerHost.append(innerHost);
      innerHost.append(target);
      document.body.append(outerHost, sibling);
      const outerRoot = outerHost.attachShadow({ mode: 'open' });
      const innerRoot = innerHost.attachShadow({ mode: 'open' });
      outerRoot.append(outerSlot);
      innerRoot.append(innerSlot);
      [target, sibling, overlay].forEach(el => {
        el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      });
      const outerQuery = vi.fn(() => [target, innerHost, sibling]);
      const innerQuery = vi.fn(() => [target, sibling]);
      const documentQuery = vi.fn(() => [target, sibling, outerHost]);
      Object.defineProperty(outerRoot, 'elementsFromPoint', { configurable: true, value: outerQuery });
      Object.defineProperty(innerRoot, 'elementsFromPoint', { configurable: true, value: innerQuery });
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: documentQuery });

      expect(target.assignedSlot).toBe(innerSlot);
      expect(innerHost.assignedSlot).toBe(outerSlot);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      outerQuery.mockReturnValue([outerSlot, target, innerHost, sibling]);
      innerQuery.mockReturnValue([innerSlot, target, sibling]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      outerQuery.mockReturnValue([overlay, target, innerHost, sibling]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      expect(outerQuery).toHaveBeenCalledTimes(3);
      expect(innerQuery).toHaveBeenCalledTimes(3);
      expect(documentQuery).toHaveBeenCalledTimes(3);

      delete document.elementsFromPoint;
      outerHost.remove();
    });

    it('uses a slot or host representative when nested-slot stacks omit the target', () => {
      const outerHost = document.createElement('div');
      const innerHost = document.createElement('div');
      const target = document.createElement('div');
      const behind = document.createElement('div');
      const outerSlot = document.createElement('slot');
      const innerSlot = document.createElement('slot');
      outerHost.append(innerHost);
      innerHost.append(target);
      document.body.append(outerHost, behind);
      const outerRoot = outerHost.attachShadow({ mode: 'open' });
      const innerRoot = innerHost.attachShadow({ mode: 'open' });
      outerRoot.append(outerSlot);
      innerRoot.append(innerSlot);
      behind.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      const outerQuery = vi.fn(() => [outerHost, behind]);
      const innerQuery = vi.fn(() => [outerHost, behind]);
      const documentQuery = vi.fn(() => [outerHost, behind]);
      Object.defineProperty(outerRoot, 'elementsFromPoint', { configurable: true, value: outerQuery });
      Object.defineProperty(innerRoot, 'elementsFromPoint', { configurable: true, value: innerQuery });
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: documentQuery });

      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      expect(outerQuery).toHaveBeenCalledOnce();
      expect(innerQuery).toHaveBeenCalledOnce();
      expect(documentQuery).toHaveBeenCalledOnce();

      delete document.elementsFromPoint;
      outerHost.remove();
    });

    it('keeps the full hit stack when only an unreliable structural ancestor is present', () => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      const wrapper = document.createElement('section');
      const target = document.createElement('textarea');
      const behind = document.createElement('button');
      wrapper.append(target);
      root.append(wrapper, behind);
      behind.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      Object.defineProperty(root, 'elementsFromPoint', {
        configurable: true,
        value: () => [wrapper, behind],
      });
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: () => [host],
      });

      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);

      delete document.elementsFromPoint;
      host.remove();
    });

    it('ignores multiple behind hits but detects controls, positioned siblings, and transparent overlays above', () => {
      const target = document.createElement('div');
      const behind = document.createElement('div');
      const behind2 = document.createElement('div');
      const obstacle = document.createElement('button');
      const positioned = document.createElement('div');
      const overlay = document.createElement('div');
      document.body.append(target, behind, behind2, obstacle, positioned, overlay);
      target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      [behind, behind2, obstacle, positioned, overlay].forEach(el => {
        el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      });
      positioned.style.position = 'absolute';
      overlay.style.opacity = '0';
      overlay.style.pointerEvents = 'auto';
      const query = vi.fn(() => [target, behind, behind2]);
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: query });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      query.mockReturnValue([obstacle, target]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      query.mockReturnValue([positioned, target]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      query.mockReturnValue([overlay, target]);
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      delete document.elementsFromPoint;
      document.body.replaceChildren();
    });

    it('excludes ordinary target descendants but retains interactive descendants', () => {
      const target = document.createElement('div');
      const ordinary = document.createElement('span');
      const control = document.createElement('button');
      target.append(ordinary, control);
      document.body.append(target);
      [target, ordinary, control].forEach(el => {
        el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      });
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [ordinary, target]
      });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(false);
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [control, target]
      });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      delete document.elementsFromPoint;
      target.remove();
    });

    it('fails closed when a stack anchor is missing and evaluates document and shadow orders independently', () => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      const target = document.createElement('div');
      const obstacle = document.createElement('button');
      root.append(target, obstacle);
      target.getBoundingClientRect = obstacle.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128 });
      const shadowQuery = vi.fn(() => [obstacle, target]);
      Object.defineProperty(root, 'elementsFromPoint', { configurable: true, value: shadowQuery });
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [host]
      });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      shadowQuery.mockReturnValue([target, obstacle]);
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [obstacle, host]
      });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [obstacle]
      });
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true, value: () => [host]
      });
      shadowQuery.mockReturnValue([obstacle]); // Missing target anchor keeps every hit.
      expect(PositionCalculator.hasCollision({ left: 100, top: 100 }, mockIconSize, target)).toBe(true);
      delete document.elementsFromPoint;
      host.remove();
    });

    it('uses the target iframe document viewport and visible field rectangle', () => {
      const frame = document.createElement('iframe');
      document.body.append(frame);
      const frameDoc = frame.contentDocument;
      frame.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 768, width: 600, height: 768 });
      Object.defineProperties(frame, {
        clientWidth: { value: 600 }, clientHeight: { value: 768 },
        offsetWidth: { value: 600 }, offsetHeight: { value: 768 }
      });
      const el = frameDoc.createElement('input');
      frameDoc.body.append(el);
      Object.defineProperty(frame.contentWindow, 'innerWidth', { configurable: true, value: 600 });
      Object.defineProperty(frame.contentWindow, 'innerHeight', { configurable: true, value: 400 });
      Object.defineProperty(frameDoc.documentElement, 'clientWidth', { configurable: true, value: 600 });
      Object.defineProperty(frameDoc.documentElement, 'clientHeight', { configurable: true, value: 400 });
      el.getBoundingClientRect = () => ({ left: 200, top: 100, right: 400, bottom: 140, width: 200, height: 40 });
      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: false });
      expect(result.left).toBe(368);
      expect(result.placement).toBe('inside-right');
      frame.remove();
    });

    it('clips iframe-local placement to accessible same-origin parent overflow', () => {
      const clip = document.createElement('div');
      const frame = document.createElement('iframe');
      document.body.append(clip);
      clip.append(frame);
      clip.style.overflowX = 'hidden';
      clip.style.overflowY = 'hidden';
      clip.getBoundingClientRect = () => ({ left: 100, top: 50, right: 300, bottom: 250, width: 200, height: 200 });
      Object.defineProperties(clip, {
        clientLeft: { value: 0 }, clientTop: { value: 0 },
        clientWidth: { value: 200 }, clientHeight: { value: 200 }
      });
      frame.getBoundingClientRect = () => ({ left: 50, top: 50, right: 350, bottom: 250, width: 300, height: 200 });
      Object.defineProperties(frame, {
        clientLeft: { value: 0 }, clientTop: { value: 0 },
        clientWidth: { value: 300 }, clientHeight: { value: 200 },
        offsetWidth: { value: 300 }, offsetHeight: { value: 200 }
      });
      const frameDoc = frame.contentDocument;
      Object.defineProperties(frame.contentWindow, {
        innerWidth: { configurable: true, value: 300 },
        innerHeight: { configurable: true, value: 200 }
      });
      const el = frameDoc.createElement('input');
      frameDoc.body.append(el);
      Object.defineProperties(frameDoc.documentElement, {
        clientWidth: { configurable: true, value: 300 },
        clientHeight: { configurable: true, value: 200 }
      });
      el.getBoundingClientRect = () => ({ left: 20, top: 40, right: 280, bottom: 80, width: 260, height: 40 });

      const result = PositionCalculator.calculateOptimalPosition(el, mockIconSize, { checkCollisions: false });

      expect(result.left).toBe(218);
      frame.remove();
    });

    it('uses scaled client boxes for fields and clipping ancestors', () => {
      const clip = document.createElement('div');
      const target = document.createElement('input');
      document.body.append(clip);
      clip.append(target);
      clip.style.overflowX = 'hidden';
      clip.style.overflowY = 'hidden';
      clip.getBoundingClientRect = () => ({ left: 100, top: 100, right: 260, bottom: 200, width: 160, height: 100 });
      Object.defineProperties(clip, {
        offsetWidth: { value: 80 }, offsetHeight: { value: 50 },
        clientWidth: { value: 80 }, clientHeight: { value: 50 },
        clientLeft: { value: 0 }, clientTop: { value: 0 }
      });
      target.getBoundingClientRect = () => ({ left: 120, top: 120, right: 280, bottom: 180, width: 160, height: 60 });
      Object.defineProperties(target, {
        offsetWidth: { value: 80 }, offsetHeight: { value: 30 },
        clientWidth: { value: 80 }, clientHeight: { value: 30 },
        clientLeft: { value: 0 }, clientTop: { value: 0 }
      });
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize, { checkCollisions: false }).left).toBe(228);
      clip.remove();
    });

    it('clips nested same-origin iframe fields through every accessible ancestor', () => {
      const clip = document.createElement('div');
      const outer = document.createElement('iframe');
      const inner = document.createElement('iframe');
      document.body.append(clip);
      clip.append(outer);
      clip.style.overflowX = 'hidden';
      clip.style.overflowY = 'hidden';
      let clipWidth = 90;
      clip.getBoundingClientRect = () => ({ left: 0, top: 0, right: clipWidth, bottom: 150, width: clipWidth, height: 150 });
      Object.defineProperties(clip, {
        clientWidth: { get: () => clipWidth }, clientHeight: { value: 150 }
      });
      outer.contentDocument.body.append(inner);
      const targetDoc = inner.contentDocument;
      Object.defineProperties(outer.contentWindow, { innerWidth: { configurable: true, value: 400 }, innerHeight: { configurable: true, value: 300 } });
      Object.defineProperties(inner.contentWindow, { innerWidth: { configurable: true, value: 200 }, innerHeight: { configurable: true, value: 150 } });
      Object.defineProperties(targetDoc.documentElement, { clientWidth: { configurable: true, value: 200 }, clientHeight: { configurable: true, value: 150 } });
      outer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 150, width: 200, height: 150 });
      inner.getBoundingClientRect = () => ({ left: 50, top: 0, right: 250, bottom: 150, width: 200, height: 150 });
      Object.defineProperties(outer, {
        offsetWidth: { value: 400 }, offsetHeight: { value: 300 },
        clientWidth: { value: 400 }, clientHeight: { value: 300 }
      });
      Object.defineProperties(inner, {
        offsetWidth: { value: 200 }, offsetHeight: { value: 150 },
        clientWidth: { value: 200 }, clientHeight: { value: 150 }
      });
      const target = targetDoc.createElement('input');
      targetDoc.body.append(target);
      target.getBoundingClientRect = () => ({ left: 20, top: 20, right: 180, bottom: 60, width: 160, height: 40 });
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize)).toMatchObject({ left: 98, top: 26 });
      clipWidth = 30;
      expect(PositionCalculator.calculateOptimalPosition(target, mockIconSize)).toBeNull();
      clip.remove();
    });
  });

  describe('isMultilineElement', () => {
    it('should return true for textarea', () => {
      const el = document.createElement('textarea');
      expect(PositionCalculator.isMultilineElement(el)).toBe(true);
    });

    it('should return true for contenteditable', () => {
      const el = document.createElement('div');
      el.setAttribute('contenteditable', 'true');
      expect(PositionCalculator.isMultilineElement(el)).toBe(true);
    });

    it('should return false for tall input', () => {
      const el = document.createElement('input');
      el.getBoundingClientRect = vi.fn(() => ({ height: 50 }));
      expect(PositionCalculator.isMultilineElement(el)).toBe(false);
    });

    it('should return false for standard input', () => {
      const el = document.createElement('input');
      el.getBoundingClientRect = vi.fn(() => ({ height: 25 }));
      expect(PositionCalculator.isMultilineElement(el)).toBe(false);
    });
  });

  describe('convertToAbsolutePosition', () => {
    it('should add scroll offsets', () => {
      const position = { top: 100, left: 100 };
      const viewport = { scrollX: 50, scrollY: 200 };
      
      PositionCalculator.convertToAbsolutePosition(position, viewport);
      
      expect(position.top).toBe(300);
      expect(position.left).toBe(150);
    });
  });
});
