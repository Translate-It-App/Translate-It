import { describe, expect, it } from 'vitest';
import {
  getSelectEventElements,
  iterateSelectElementAncestors,
  isComposedDescendant,
  hasSelectRenderedText,
  getSelectRenderedTextStats,
  isSelectRenderedDescendant,
  getSelectRenderedPath,
  isSelectRenderedPathCurrent,
  resolveSelectInteractionElement,
} from './shadowDom.js';

describe('Select Element Shadow DOM helpers', () => {
  it('resolves the deepest element from an open-shadow composed path', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    const outer = document.createElement('div');
    const inner = document.createElement('span');
    outer.appendChild(inner);
    shadow.appendChild(outer);

    const event = { target: host, composedPath: () => [inner, outer, shadow, host, document, window] };

    expect(resolveSelectInteractionElement(event)).toBe(inner);
    expect(getSelectEventElements(event)).toEqual([inner, outer, host]);
  });

  it('falls back to retargeted host when shadow resolution is disabled', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    const internal = document.createElement('span');
    shadow.appendChild(internal);

    expect(resolveSelectInteractionElement(
      { target: host, composedPath: () => [internal, shadow, host, document, window] },
      () => false,
      { allowShadowDom: false }
    )).toBe(host);
  });

  it('resolves deepest nested open-shadow element and falls back to a retargeted host', () => {
    const outerHost = document.createElement('x-outer');
    const outerShadow = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('x-inner');
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    const target = document.createElement('button');
    innerShadow.appendChild(target);
    outerShadow.appendChild(innerHost);

    expect(resolveSelectInteractionElement({
      target: outerHost,
      composedPath: () => [target, innerShadow, innerHost, outerShadow, outerHost, document, window],
    })).toBe(target);
    expect(resolveSelectInteractionElement({ target: outerHost })).toBe(outerHost);
  });

  it('rejects paths containing extension-owned UI', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    const internal = document.createElement('span');
    shadow.appendChild(internal);

    expect(resolveSelectInteractionElement(
      { target: host, composedPath: () => [internal, host, document, window] },
      element => element === host
    )).toBeNull();
  });

  it('crosses open shadow boundaries without duplicating ancestors', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    const internal = document.createElement('span');
    shadow.appendChild(internal);
    document.body.appendChild(host);

    expect([...iterateSelectElementAncestors(internal)]).toEqual([internal, host, document.body, document.documentElement]);
  });

  it('checks composed ownership without crossing into sibling trees or upward', () => {
    const outerHost = document.createElement('x-outer');
    const outerShadow = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('x-inner');
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    const internal = document.createElement('span');
    innerShadow.appendChild(internal);
    outerShadow.appendChild(innerHost);
    const siblingHost = document.createElement('x-sibling');
    document.body.append(outerHost, siblingHost);

    expect(isComposedDescendant(outerHost, internal)).toBe(true);
    expect(isComposedDescendant(innerHost, internal)).toBe(true);
    expect(isComposedDescendant(internal, outerHost)).toBe(false);
    expect(isComposedDescendant(siblingHost, internal)).toBe(false);
    expect(isComposedDescendant(outerHost, outerHost)).toBe(true);
  });

  it('uses only active assigned slot content and applies rendered exclusions', () => {
    const host = document.createElement('div');
    host.innerHTML = '<span slot="active">assigned words</span><span slot="inactive">inactive</span>';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot name="active"></slot>';
    document.body.appendChild(host);
    const assigned = host.querySelector('[slot="active"]');
    const inactive = host.querySelector('[slot="inactive"]');

    expect(isSelectRenderedDescendant(host, assigned)).toBe(true);
    expect(isSelectRenderedDescendant(host, inactive)).toBe(false);
    expect(hasSelectRenderedText(host)).toBe(true);
    assigned.setAttribute('translate', 'no');
    expect(hasSelectRenderedText(host)).toBe(false);
    assigned.removeAttribute('translate');
    shadow.querySelector('slot').setAttribute('translate', 'no');
    expect(hasSelectRenderedText(host)).toBe(false);
    host.remove();
  });

  it('prunes excluded rendered subtrees and continues to later eligible siblings', () => {
    const root = document.createElement('div');
    const excluded = document.createElement('section');
    excluded.setAttribute('translate', 'no');
    const branch = document.createElement('div');
    const deep = document.createElement('div');
    deep.textContent = 'This excluded subtree should not be traversed.';
    branch.append(deep);
    excluded.append(branch);
    const eligible = document.createElement('p');
    eligible.textContent = 'Later eligible text.';
    root.append(excluded, eligible);

    const children = deep.childNodes;
    let deepReads = 0;
    Object.defineProperty(deep, 'childNodes', {
      configurable: true,
      get() {
        deepReads++;
        return children;
      },
    });

    expect(hasSelectRenderedText(root)).toBe(true);
    expect(getSelectRenderedTextStats(root)).toMatchObject({
      text: 'Later eligible text.',
      hasText: true,
    });
    expect(deepReads).toBe(0);
  });

  it('rejects an unchanged node after it is re-slotted outside the selected root', () => {
    const first = document.createElement('x-first');
    const firstRoot = first.attachShadow({ mode: 'open' });
    firstRoot.innerHTML = '<slot name="owned"></slot>';
    const second = document.createElement('x-second');
    const secondRoot = second.attachShadow({ mode: 'open' });
    secondRoot.innerHTML = '<slot name="owned"></slot>';
    const text = document.createTextNode('same source');
    const child = document.createElement('span');
    child.slot = 'owned';
    child.append(text);
    first.append(child);
    document.body.append(first, second);

    expect(isSelectRenderedDescendant(first, text)).toBe(true);
    second.append(child);
    expect(text.nodeValue).toBe('same source');
    expect(isSelectRenderedDescendant(first, text)).toBe(false);
    expect(isSelectRenderedDescendant(second, text)).toBe(true);
    first.remove();
    second.remove();
  });

  it('invalidates same-value re-slot placement before mutation', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot name="first"></slot><slot name="second"></slot>';
    const child = document.createElement('span');
    child.slot = 'first';
    const text = document.createTextNode('same source');
    child.append(text);
    host.append(child);
    document.body.append(host);
    const path = getSelectRenderedPath(host, text);
    expect(isSelectRenderedPathCurrent(host, text, path)).toBe(true);

    child.slot = 'second';
    expect(text.nodeValue).toBe('same source');
    expect(isSelectRenderedPathCurrent(host, text, path)).toBe(false);
    host.remove();
  });

  it('rejects slot fallback while assigned content is rendered', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot><span>fallback</span></slot>';
    const assigned = document.createElement('span');
    host.append(assigned);
    document.body.append(host);
    const fallback = shadow.querySelector('span');

    expect(getSelectRenderedPath(host, fallback.firstChild)).toBeNull();
    expect(isSelectRenderedDescendant(host, assigned)).toBe(true);
    host.remove();
  });

  it('summarizes selectable rendered text without inactive slot content', () => {
    const host = document.createElement('x-host');
    host.innerHTML = '<span>Active words</span>';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot><span>fallback words</span></slot>';
    document.body.append(host);

    expect(getSelectRenderedTextStats(host)).toEqual({
      text: 'Active words',
      characterCount: 12,
      wordCount: 2,
      hasText: true,
    });
    host.querySelector('span').setAttribute('translate', 'no');
    expect(getSelectRenderedTextStats(host)).toEqual({
      text: '',
      characterCount: 0,
      wordCount: 0,
      hasText: false,
    });
    host.remove();
  });

  it('revalidates a captured fallback path when assignment arrives while pending', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot><span>fallback</span></slot>';
    document.body.append(host);
    const fallbackText = shadow.querySelector('span').firstChild;
    const capturedPath = getSelectRenderedPath(host, fallbackText);
    expect(isSelectRenderedPathCurrent(host, fallbackText, capturedPath)).toBe(true);

    host.append(document.createElement('span'));
    expect(getSelectRenderedPath(host, fallbackText)).toBeNull();
    expect(isSelectRenderedPathCurrent(host, fallbackText, capturedPath)).toBe(false);
    host.remove();
  });

  it('revalidates ownership above a selected fallback root when assignment arrives', () => {
    const host = document.createElement('x-host');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot><span>fallback</span></slot>';
    document.body.append(host);
    const fallbackRoot = shadow.querySelector('span');
    const capturedPath = getSelectRenderedPath(fallbackRoot, fallbackRoot.firstChild);
    expect(isSelectRenderedPathCurrent(fallbackRoot, fallbackRoot.firstChild, capturedPath)).toBe(true);

    host.append(document.createElement('span'));
    expect(getSelectRenderedPath(fallbackRoot, fallbackRoot.firstChild)).toBeNull();
    expect(isSelectRenderedPathCurrent(fallbackRoot, fallbackRoot.firstChild, capturedPath)).toBe(false);
    host.remove();
  });
});
