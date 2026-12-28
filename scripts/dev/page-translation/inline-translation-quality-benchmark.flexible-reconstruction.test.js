// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { applyFlexiblePolicy, restoreFlexible } from '../inline-translation-quality-benchmark/flexible-reconstruction.mjs';
import { createStrategyInput, parseStrategyOutput } from '../inline-translation-quality-benchmark/strategies.mjs';

describe('flexible reconstruction policies', () => {
  it('rejects changed and detached targets after actual E parsing', () => {
    const root = document.createElement('p');
    root.textContent = 'source';
    document.body.append(root);
    const input = createStrategyInput('E', root, root);
    const output = 'translated';
    const validation = parseStrategyOutput(input, output);
    const node = root.firstChild;
    const targets = [{ node, original: node.nodeValue }];
    node.nodeValue = 'changed';
    expect(applyFlexiblePolicy({ mode: 'R1', validation: { ...validation, markerValid: true },
      root, targets }).reason).toBe('stale-target');
    node.nodeValue = 'source';
    root.remove();
    expect(applyFlexiblePolicy({ mode: 'R1', validation: { ...validation, markerValid: true },
      root, targets }).reason).toBe('invalid-validation-or-detached-root');
  });

  it('rejects a moved empty element anchor after actual E parsing without mutation', () => {
    const root = document.createElement('p');
    root.innerHTML = 'source<b></b>tail';
    document.body.append(root);
    const input = createStrategyInput('E', root, root);
    const id = input.markers[0];
    const output = `source[[${input.nonce}:${id}:OPEN]][[${input.nonce}:${id}:CLOSE]]tail`;
    const validation = parseStrategyOutput(input, output);
    const targets = [...root.childNodes].flatMap(node => node.nodeType === 3 ? [node] : [...node.childNodes])
      .filter(node => node.nodeType === 3).map(node => ({ node, original: node.nodeValue }));
    const before = root.innerHTML;
    root.append(root.querySelector('b'));
    const changed = root.innerHTML;
    const result = applyFlexiblePolicy({ mode: 'R1', validation: { ...validation, markerValid: true }, root, targets });
    expect(result.reason).toBe('changed-element-topology');
    expect(root.innerHTML).toBe(changed);
    expect(root.innerHTML).not.toBe(before);
    root.remove();
  });

  it('rejects ambiguous repeated D anchors in R1 and R2 despite structural validity and an available tree', () => {
    const root = document.createElement('p');
    root.innerHTML = 'Read <a href="/first">the guide</a> or <a href="/second">the guide</a>.';
    document.body.append(root);
    const input = createStrategyInput('D', root, root);
    const validation = parseStrategyOutput(input, 'Read <a>la guía</a> o <a>la guía</a>.');
    expect(validation).toMatchObject({
      valid: false, structuralValidity: true, parsedTreeAvailable: true, anchorValidation: 'ambiguous',
    });
    const targets = [...root.childNodes].flatMap(node => node.nodeType === 3 ? [node] : [...node.childNodes])
      .filter(node => node.nodeType === 3).map(node => ({ node, original: node.nodeValue }));
    for (const mode of ['R1', 'R2']) {
      const result = applyFlexiblePolicy({
        mode, validation: { ...validation, markerValid: true }, root, targets,
      });
      expect(result).toMatchObject({ applied: false, reason: 'repeated-tag-association-ambiguity' });
    }
    root.remove();
  });

  it('writes only connected, uniquely paired existing text nodes and restores exactly', () => {
    const root = document.createElement('p');
    const text = document.createTextNode('source');
    root.append(text);
    document.body.append(root);
    const validation = {
      valid: true,
      expectedTopology: [{ kind: 'text', node: text }],
      tree: { children: [{ text: 'translated' }] },
    };
    const result = applyFlexiblePolicy({
      mode: 'R1', validation, root, output: 'translated',
      targets: [{ node: text, original: 'source' }],
    });
    expect(result.applied).toBe(true);
    expect(text.nodeValue).toBe('translated');
    expect(restoreFlexible(result).restored).toBe(true);
    expect(root.innerHTML).toBe('source');
  });

  it('R1 retains a whitespace text node for a uniquely paired marker position', () => {
    const root = document.createElement('p');
    const text = document.createTextNode(' ');
    root.append(text);
    document.body.append(root);
    const result = applyFlexiblePolicy({
      mode: 'R1',
      validation: {
        markerValid: true, valid: false, errors: ['whitespace-slot-changed'],
        expectedTopology: [{ kind: 'text', node: text }],
        tree: { children: [{ text: 'translated' }] },
      },
      root, targets: [{ node: text, original: ' ' }],
    });
    expect(result.applied).toBe(true);
    expect(root.firstChild).toBe(text);
    expect(text.nodeValue).toBe('translated');
    expect(restoreFlexible(result).restored).toBe(true);
    root.remove();
  });

  it('rejects incomplete mappings without mutating the DOM', () => {
    const root = document.createElement('p');
    const text = document.createTextNode('source');
    root.append(text);
    document.body.append(root);
    const result = applyFlexiblePolicy({
      mode: 'R2',
      validation: { valid: true, expectedTopology: [{ kind: 'text', node: text }], tree: { children: [] } },
      root, targets: [{ node: text, original: 'source' }],
    });
    expect(result.applied).toBe(false);
    expect(text.nodeValue).toBe('source');
  });

  it('R2 inserts an extra marker-positioned text slot and restores node identity and exact DOM', () => {
    const root = document.createElement('p');
    root.innerHTML = '<b data-k="v">source</b>';
    document.body.append(root);
    const element = root.firstChild;
    const source = element.firstChild;
    const before = root.innerHTML;
    const validation = {
      valid: false, markerValid: true, errors: ['ambiguous-text-segmentation'],
      expectedTopology: [{ kind: 'element', id: '1', tag: 'b', node: element, children: [{ kind: 'text', node: source }] }],
      tree: { children: [{ id: '1', children: [{ text: 'part ' }, { text: 'two' }] }] },
    };
    const result = applyFlexiblePolicy({
      mode: 'R2', validation, root, targets: [{ node: source, original: 'source' }],
    });
    expect(result.applied).toBe(true);
    expect(root.textContent).toBe('part two');
    expect(root.firstChild).toBe(element);
    expect(element.getAttribute('data-k')).toBe('v');
    expect(result.inserted).toHaveLength(1);
    expect(restoreFlexible(result).restored).toBe(true);
    expect(root.innerHTML).toBe(before);
    expect(root.firstChild).toBe(element);
    root.remove();
  });

  it('R2 inserts into an explicitly identified empty element text position', () => {
    const root = document.createElement('p');
    root.innerHTML = '<b data-k="v"></b>';
    document.body.append(root);
    const element = root.firstChild;
    const before = root.innerHTML;
    const result = applyFlexiblePolicy({
      mode: 'R2',
      validation: {
        markerValid: true, errors: ['ambiguous-text-segmentation'],
        expectedTopology: [{ kind: 'element', id: '1', tag: 'b', node: element, children: [] }],
        tree: { children: [{ id: '1', children: [{ text: 'new slot' }] }] },
      },
      root, targets: [],
    });
    expect(result.applied).toBe(true);
    expect(element.textContent).toBe('new slot');
    expect(restoreFlexible(result).restored).toBe(true);
    expect(root.innerHTML).toBe(before);
    expect(root.firstChild).toBe(element);
    root.remove();
  });

  it.each([
    ['element misassociation', { children: [{ id: '2', children: [{ text: 'x' }] }] }],
    ['protected content', { children: [{ id: '1', children: [{ text: 'changed' }, { text: '!' }] }] }],
  ])('rejects %s', (label, tree) => {
    const root = document.createElement('p');
    root.innerHTML = label === 'protected content' ? '<code>secret</code>' : '<b>source</b>';
    document.body.append(root);
    const node = root.firstChild.firstChild;
    const expectedTopology = [{
      kind: 'element', id: label === 'protected content' ? '1' : '1',
      tag: root.firstChild.localName, node: root.firstChild, children: [{ kind: 'text', node }],
    }];
    const protectedNodes = label === 'protected content' ? [{ node: root.firstChild, original: 'secret' }] : [];
    const result = applyFlexiblePolicy({
      mode: 'R2',
      validation: { markerValid: true, expectedTopology, tree },
      root, targets: [{ node, original: node.nodeValue }], protectedNodes,
    });
    expect(result.applied).toBe(false);
    expect(root.textContent).toBe(label === 'protected content' ? 'secret' : 'source');
    root.remove();
  });

  it('R2 rejects invalid or unknown marker evidence without mutation', () => {
    const root = document.createElement('p');
    root.textContent = 'source';
    document.body.append(root);
    const node = root.firstChild;
    const result = applyFlexiblePolicy({
      mode: 'R2',
      validation: {
        markerValid: false,
        expectedTopology: [{ kind: 'text', node }],
        tree: { children: [{ text: 'untrusted' }, { text: 'output' }] },
      },
      root, targets: [{ node, original: 'source' }],
    });
    expect(result.applied).toBe(false);
    expect(node.nodeValue).toBe('source');
    root.remove();
  });

  it('rolls back text writes when controlled insertion throws', () => {
    const root = document.createElement('p');
    root.textContent = 'source';
    document.body.append(root);
    const node = root.firstChild;
    const insert = root.insertBefore.bind(root);
    root.insertBefore = () => { throw new Error('insertion failure'); };
    const result = applyFlexiblePolicy({
      mode: 'R2',
      validation: {
        markerValid: true,
        expectedTopology: [{ kind: 'text', node }],
        tree: { children: [{ text: 'first' }, { text: 'second' }] },
      },
      root, targets: [{ node, original: 'source' }],
    });
    root.insertBefore = insert;
    expect(result.applied).toBe(false);
    expect(node.nodeValue).toBe('source');
    expect(root.childNodes).toHaveLength(1);
    root.remove();
  });
});
