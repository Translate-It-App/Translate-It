import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyNodeDirection, detectDirectionFromContent } from '@/utils/dom/DomDirectionManager.js';
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { createSelectElementDirectionProtection } from './SelectElementDirectionProtection.js';

vi.mock('@/shared/services/LanguageDetectionService.js', () => ({
  LanguageDetectionService: {
    isRTL: vi.fn(),
    getDirection: vi.fn(),
  },
}));

describe('Select Element direction protection', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    LanguageDetectionService.isRTL.mockReturnValue(true);
    LanguageDetectionService.getDirection.mockReturnValue('rtl');
  });

  it('formats a shared container when every unit has committed changed output', () => {
    const root = document.createElement('div');
    const first = document.createTextNode('One');
    const second = document.createTextNode('Two');
    root.append(first, second);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([first, second]);

    const firstCommit = protection.prepareCommit([first]);
    applyNodeDirection(first, 'fa', root, {
      blockedContainers: firstCommit.blockedContainersFor(first),
    });
    expect(root.style.direction).toBe('');
    firstCommit.commit();

    const secondCommit = protection.prepareCommit([second]);
    applyNodeDirection(second, 'fa', root, {
      blockedContainers: secondCommit.blockedContainersFor(second),
    });
    expect(root.style.direction).toBe('rtl');
    secondCommit.commit();
  });

  it('keeps a shared container blocked when another unit is source-equal', () => {
    const root = document.createElement('div');
    const changed = document.createTextNode('Translated');
    const equal = document.createTextNode('Original');
    root.append(changed, equal);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([changed, equal]);

    const commit = protection.prepareCommit([changed]);
    applyNodeDirection(changed, 'fa', root, {
      blockedContainers: commit.blockedContainersFor(changed),
    });
    commit.commit();

    expect(root.style.direction).toBe('');
    expect(protection.prepareCommit([]).blockedContainersFor(changed).has(root)).toBe(true);
  });

  it('fails closed for direction after a pending unit moves, without changing its text', () => {
    const root = document.createElement('div');
    const changed = document.createTextNode('Source');
    const pending = document.createTextNode('Pending');
    root.append(changed, pending);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([changed, pending], root);
    const relocatedParent = document.createElement('section');
    root.append(relocatedParent);
    relocatedParent.append(pending);

    const commit = protection.prepareCommit([changed], new Map([[changed, 'rtl']]));
    changed.nodeValue = 'Translated';

    expect(commit.canFormat(changed)).toBe(false);
    expect(changed.nodeValue).toBe('Translated');
    expect(root.style.direction).toBe('');
  });

  it('keeps ownership valid across mutations unrelated to captured ancestry', () => {
    const root = document.createElement('div');
    const selected = document.createTextNode('Source');
    const unrelated = document.createElement('aside');
    root.append(selected, unrelated);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([selected], root);
    unrelated.append(document.createElement('span'));
    unrelated.setAttribute('name', 'unrelated');

    const commit = protection.prepareCommit([selected], new Map([[selected, 'rtl']]));

    expect(commit.canFormat(selected)).toBe(true);
    commit.commit();
    expect(protection.prepareCommit([]).canFormat(selected)).toBe(true);
  });

  it('blocks formatting when new text is inserted into a captured container', () => {
    const root = document.createElement('div');
    const selected = document.createTextNode('Captured');
    root.append(selected);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([selected], root);
    root.append(document.createTextNode('New page text'));

    expect(protection.prepareCommit([selected]).canFormat(selected)).toBe(false);
  });

  it('blocks formatting when new text is inserted in a nested formatting descendant', () => {
    const root = document.createElement('div');
    const nested = document.createElement('section');
    const selected = document.createTextNode('Captured');
    nested.append(selected);
    root.append(nested);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([selected], root);
    const deeper = document.createElement('span');
    nested.append(deeper);
    deeper.append(document.createTextNode('New page text'));

    expect(protection.prepareCommit([selected]).canFormat(selected)).toBe(false);
  });

  it('ignores text insertion outside the selected root', () => {
    const shell = document.createElement('main');
    const root = document.createElement('div');
    const selected = document.createTextNode('Captured');
    root.append(selected);
    shell.append(root);
    document.body.append(shell);
    const protection = createSelectElementDirectionProtection([selected], root);
    shell.append(document.createTextNode('Unrelated outside text'));

    expect(protection.prepareCommit([selected]).canFormat(selected)).toBe(true);
  });

  it('observes relevant Shadow Roots even when they contain no captured text nodes', () => {
    const host = document.createElement('x-host');
    const selected = document.createTextNode('Captured');
    host.append(selected);
    const shadow = host.attachShadow({ mode: 'open' });
    const container = document.createElement('section');
    shadow.append(container);
    document.body.append(host);
    const protection = createSelectElementDirectionProtection([selected], host);
    container.append(document.createTextNode('New shadow text'));

    expect(protection.prepareCommit([selected]).canFormat(selected)).toBe(false);
  });

  it('observes an empty descendant Shadow Root beside captured light-DOM text', () => {
    const selectedRoot = document.createElement('div');
    const capturedText = document.createTextNode('Captured page text');
    const host = document.createElement('x-empty-shadow');
    const shadowRoot = host.attachShadow({ mode: 'open' });
    selectedRoot.append(capturedText, host);
    document.body.append(selectedRoot);
    const protection = createSelectElementDirectionProtection([capturedText], selectedRoot);

    shadowRoot.append(document.createTextNode('New shadow content'));

    expect(protection.prepareCommit([capturedText]).canFormat(capturedText)).toBe(false);
    protection.dispose();
  });

  it('does not permit a shared font container while another captured unit is pending', () => {
    const root = document.createElement('div');
    const changed = document.createTextNode('Changed');
    const pending = document.createTextNode('Pending');
    root.append(changed, pending);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([changed, pending]);

    const partialCommit = protection.prepareCommit([changed]);

    expect(partialCommit.canMutateContainer(changed, root)).toBe(false);
    expect(protection.prepareCommit([changed, pending]).canMutateContainer(changed, root)).toBe(true);
  });

  it.each([
    ['RTL then LTR', ['rtl', 'ltr']],
    ['LTR then RTL', ['ltr', 'rtl']],
  ])('keeps RTL precedence for shared containers with %s arrival', (_label, arrival) => {
    LanguageDetectionService.getDirection.mockImplementation(text => (
      text.includes('سلام') ? 'rtl' : 'ltr'
    ));
    const root = document.createElement('div');
    const first = document.createTextNode('سلام');
    const second = document.createTextNode('Hello');
    root.append(first, second);
    document.body.append(root);
    const protection = createSelectElementDirectionProtection([first, second], root);
    const nodesByDirection = { rtl: first, ltr: second };
    expect(detectDirectionFromContent(first.nodeValue, 'fa')).toBe('rtl');
    expect(detectDirectionFromContent(second.nodeValue, 'en')).toBe('ltr');

    for (const direction of arrival) {
      const node = nodesByDirection[direction];
      const targetLanguage = direction === 'rtl' ? 'fa' : 'en';
      const detectedDirection = detectDirectionFromContent(node.nodeValue, targetLanguage);
      const commit = protection.prepareCommit([node], new Map([[node, detectedDirection]]));
      if (commit.canFormat(node)) {
        applyNodeDirection(node, targetLanguage, root, {
          blockedContainers: commit.blockedContainersFor(node),
          selectElementDirectionForContainer: (container, fallback) => commit.directionFor(container, fallback),
        });
      }
      commit.commit();
    }

    expect(root.style.direction).toBe('rtl');
  });

  it('counts slotted light-DOM units through their rendered slot and host ancestry', () => {
    const host = document.createElement('x-host');
    host.innerHTML = '<span>Light</span>';
    const light = host.firstChild.firstChild;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<section><span>Shadow</span><slot></slot></section>';
    document.body.append(host);
    const shadowText = shadow.querySelector('span').firstChild;
    const protection = createSelectElementDirectionProtection([shadowText, light], host);

    const commit = protection.prepareCommit([shadowText]);
    const blockedContainers = commit.blockedContainersFor(shadowText);
    expect(blockedContainers.has(host)).toBe(true);

    applyNodeDirection(shadowText, 'fa', host, {
      shadowAware: true,
      blockedContainers,
    });
    expect(host.style.direction).toBe('');

    const slottedCommit = protection.prepareCommit([light]);
    applyNodeDirection(light, 'fa', host, {
      shadowAware: true,
      blockedContainers: slottedCommit.blockedContainersFor(light),
    });
    expect(host.style.direction).toBe('');
  });

  it('invalidates direction ownership when slotted light-DOM ancestry changes outside the selected root', () => {
    const host = document.createElement('x-host');
    const assigned = document.createElement('div');
    const selectedRoot = document.createElement('span');
    const text = document.createTextNode('Source');
    selectedRoot.append(text);
    assigned.append(selectedRoot);
    host.append(assigned);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot></slot>';
    document.body.append(host);
    expect(assigned.assignedSlot).toBe(shadow.querySelector('slot'));

    const protection = createSelectElementDirectionProtection([text], selectedRoot);
    assigned.setAttribute('slot', 'missing');
    const commit = protection.prepareCommit([text], new Map([[text, 'rtl']]));

    expect(commit.canFormat(text)).toBe(false);
    expect(text.nodeValue).toBe('Source');
  });

  it.each(['insert', 'remove', 'rename'])('invalidates ownership when slot %s changes assignment', action => {
    const host = document.createElement('x-host');
    const assigned = document.createElement('span');
    assigned.slot = 'content';
    const text = document.createTextNode('Source');
    assigned.append(text);
    host.append(assigned);
    const shadow = host.attachShadow({ mode: 'open' });
    const initialSlot = document.createElement('slot');
    initialSlot.name = action === 'insert' ? 'other' : 'content';
    shadow.append(initialSlot);
    document.body.append(host);
    const protection = createSelectElementDirectionProtection([text], host);

    if (action === 'insert') {
      const slot = document.createElement('slot');
      slot.name = 'content';
      shadow.append(slot);
    } else if (action === 'remove') {
      initialSlot.remove();
    } else {
      initialSlot.name = 'other';
    }

    expect(protection.prepareCommit([text]).canFormat(text)).toBe(false);
  });

  it('ignores slot changes in a different shadow host', () => {
    const host = document.createElement('x-host');
    const assigned = document.createElement('span');
    const text = document.createTextNode('Source');
    assigned.append(text);
    host.append(assigned);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot></slot>';
    const unrelatedHost = document.createElement('x-other');
    unrelatedHost.attachShadow({ mode: 'open' }).innerHTML = '<slot></slot>';
    document.body.append(host, unrelatedHost);
    const protection = createSelectElementDirectionProtection([text], host);
    const unrelatedSlot = document.createElement('slot');
    unrelatedSlot.name = 'other';
    unrelatedHost.shadowRoot.append(unrelatedSlot);

    expect(protection.prepareCommit([text]).canFormat(text)).toBe(true);
  });

  it('ignores slot insertion that leaves captured assignment unchanged', () => {
    const host = document.createElement('x-host');
    const assigned = document.createElement('span');
    assigned.slot = 'content';
    const text = document.createTextNode('Source');
    assigned.append(text);
    host.append(assigned);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot name="content"></slot>';
    document.body.append(host);
    const protection = createSelectElementDirectionProtection([text], host);
    const unrelatedSlot = document.createElement('slot');
    unrelatedSlot.name = 'unrelated';
    shadow.append(unrelatedSlot);

    expect(protection.prepareCommit([text]).canFormat(text)).toBe(true);
  });
});
