import { describe, expect, it, vi } from 'vitest';
import { captureSelectionSensitivity, findTextField, isSensitiveTextField, isTextFieldIconEligible, isSensitiveTextSelection } from './textFieldSelection.js';

describe('autocomplete sensitivity', () => {
  it('blocks each approved token case-insensitively, including mixed token attributes', () => {
    const tokens = [
      'current-password', 'new-password', 'one-time-code',
      'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name',
      'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type',
    ];
    for (const token of tokens) {
      const input = document.createElement('input');
      input.setAttribute('autocomplete', `section-login ${token.toUpperCase()} email`);
      expect(isSensitiveTextField(input), token).toBe(true);
      expect(isTextFieldIconEligible(input), token).toBe(false);
    }
  });

  it('only treats approved tokens as sensitive across qualified whitespace tokens', () => {
    const input = document.createElement('input');
    for (const token of [
      'CURRENT-PASSWORD', 'New-Password', 'One-Time-Code', 'CC-Name',
      'cc-given-name', 'CC-ADDITIONAL-NAME', 'cc-family-name',
      'CC-Number', 'cc-exp', 'CC-EXP-MONTH', 'cc-exp-year', 'CC-CSC', 'cc-type',
    ]) {
      input.setAttribute('autocomplete', `section-checkout shipping ${token} email`);
      expect(isSensitiveTextField(input)).toBe(true);
    }
    for (const value of ['off', 'email', 'section-checkout shipping email']) {
      input.setAttribute('autocomplete', value);
      expect(isSensitiveTextField(input)).toBe(false);
      expect(isTextFieldIconEligible(input)).toBe(true);
    }
  });

  it('rechecks changed attributes and keeps ordinary fields eligible', () => {
    const input = document.createElement('input');
    input.setAttribute('autocomplete', 'off');
    expect(isTextFieldIconEligible(input)).toBe(true);
    input.setAttribute('autocomplete', 'shipping cc-number');
    expect(isTextFieldIconEligible(input)).toBe(false);
    input.setAttribute('autocomplete', 'email');
    expect(isTextFieldIconEligible(input)).toBe(true);
  });

  it('finds fields across nested open shadow roots', () => {
    const outer = document.createElement('div');
    const outerRoot = outer.attachShadow({ mode: 'open' });
    const inner = document.createElement('div');
    const innerRoot = inner.attachShadow({ mode: 'open' });
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'CC-CSC');
    field.textContent = 'sensitive';
    innerRoot.append(field);
    outerRoot.append(inner);
    document.body.append(outer);

    expect(findTextField(field)).toBe(field);
    expect(findTextField(field.firstChild)).toBe(field);
    expect(isTextFieldIconEligible(field)).toBe(false);
    outer.remove();
  });

  it('detects a sensitive editable intersected by a range whose endpoints are outside it', () => {
    const before = document.createTextNode('before');
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'current-password');
    field.textContent = 'secret';
    const after = document.createTextNode('after');
    document.body.append(before, field, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const selection = {
      anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString: () => 'before secret after',
    };

    expect(isSensitiveTextSelection(selection)).toBe(true);
    expect(isSensitiveTextSelection({
      ...selection,
      getRangeAt: () => {
        const disjoint = document.createRange();
        disjoint.selectNodeContents(before);
        return disjoint;
      },
    })).toBe(false);
    field.remove();
    before.remove();
    after.remove();
  });

  it('checks later ranges, retaining a field between endpoints when the selection moves', () => {
    const source = document.createElement('div');
    source.innerHTML = 'before<span contenteditable="true">private</span>after';
    const [before, field, after] = source.childNodes;
    const first = document.createRange();
    first.selectNodeContents(before);
    const second = document.createRange();
    second.setStart(before, 0);
    second.setEnd(after, after.length);
    const ranges = [first, second];
    const selection = {
      anchorNode: before, focusNode: before, rangeCount: 2,
      getRangeAt: (index) => ranges[index],
    };

    const isSourceSensitive = captureSelectionSensitivity(selection);
    expect(isSourceSensitive()).toBe(false);
    field.setAttribute('autocomplete', 'one-time-code');
    expect(isSensitiveTextSelection(selection)).toBe(true);
    ranges.pop();
    selection.rangeCount = 1;
    expect(isSensitiveTextSelection(selection)).toBe(false);
    expect(isSourceSensitive()).toBe(true);
  });

  it.each(['same root', 'across roots'])('does not block an adjacent shadow host when composed endpoints are %s', (scope) => {
    const container = document.createElement('main');
    container.innerHTML = '<section></section><span>plain text</span><div></div>';
    const [adjacent, ordinary, included] = container.children;
    adjacent.attachShadow({ mode: 'open' }).innerHTML =
      '<div contenteditable="true" autocomplete="cc-number">private</div>';
    const innerText = included.attachShadow({ mode: 'open' }).appendChild(document.createTextNode('also plain'));
    const text = ordinary.firstChild;
    const across = scope === 'across roots';
    const range = document.createRange();
    range.setStart(container, 1);
    range.setEnd(container, across ? 3 : 2);
    expect(range.intersectsNode(adjacent)).toBe(false);
    const getComposedRanges = vi.fn(() => [{
      startContainer: text, startOffset: 0,
      endContainer: across ? innerText : text, endOffset: across ? innerText.length : text.length,
    }]);
    const selection = { type: 'Range', rangeCount: 1, getRangeAt: () => range, getComposedRanges };

    expect(isSensitiveTextSelection(selection)).toBe(false);
    expect(getComposedRanges).toHaveBeenCalled();
  });

  it('blocks a legacy retargeted range at an open nested-shadow host', () => {
    const host = document.createElement('section');
    const outer = host.attachShadow({ mode: 'open' });
    const nestedHost = document.createElement('div');
    const inner = nestedHost.attachShadow({ mode: 'open' });
    const field = document.createElement('textarea');
    field.setAttribute('autocomplete', 'one-time-code');
    inner.append(field);
    outer.append(nestedHost);
    document.body.append(host);
    const range = document.createRange();
    range.setStart(document.body, [...document.body.childNodes].indexOf(host));
    range.collapse(true);
    const selection = {
      type: 'Range', anchorNode: document.body, focusNode: document.body, rangeCount: 1,
      getRangeAt: () => range, toString: () => 'private',
    };

    expect(isSensitiveTextSelection(selection)).toBe(true);
    host.remove();
  });

  it('blocks a non-collapsed legacy interval only within its implicated open host', () => {
    const before = document.createTextNode('before');
    const host = document.createElement('section');
    const root = host.attachShadow({ mode: 'open' });
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'cc-number');
    field.textContent = 'private';
    root.append(field);
    const after = document.createTextNode('after');
    document.body.append(before, host, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const toString = vi.fn(() => 'private');
    const selection = {
      type: 'Range', anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString,
    };

    expect(isSensitiveTextSelection(selection)).toBe(true);
    expect(toString).not.toHaveBeenCalled();
    host.remove();
    before.remove();
    after.remove();
  });

  it('blocks sensitive editable content assigned to a slot in an implicated open host', () => {
    const before = document.createTextNode('before');
    const host = document.createElement('section');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<slot></slot>';
    const assignedField = document.createElement('div');
    assignedField.setAttribute('contenteditable', 'true');
    assignedField.setAttribute('autocomplete', 'cc-number');
    assignedField.textContent = 'private';
    host.append(assignedField);
    const after = document.createTextNode('after');
    document.body.append(before, host, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const toString = vi.fn(() => 'private');
    const selection = {
      type: 'Range', anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString,
    };

    expect(isSensitiveTextSelection(selection)).toBe(true);
    expect(toString).not.toHaveBeenCalled();
    host.remove();
    before.remove();
    after.remove();
  });

  it.each([
    ['intersecting sensitive editable', true],
    ['nearby disjoint ordinary selection', false],
  ])('refines nested composed ranges for %s', (_label, selectsSensitive) => {
    const before = document.createTextNode('before');
    const outerHost = document.createElement('section');
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'current-password');
    field.textContent = 'private';
    const ordinary = document.createElement('p');
    ordinary.textContent = 'ordinary';
    innerRoot.append(field, ordinary);
    outerRoot.append(innerHost);
    const after = document.createTextNode('after');
    document.body.append(before, outerHost, after);

    const outerRange = document.createRange();
    outerRange.setStart(before, 0);
    outerRange.setEnd(after, after.length);
    const nestedHostRange = document.createRange();
    nestedHostRange.selectNodeContents(innerHost);
    const finalRange = document.createRange();
    finalRange.selectNodeContents(selectsSensitive ? field : ordinary);
    const getComposedRanges = vi.fn(({ shadowRoots }) =>
      shadowRoots.includes(innerRoot) ? [finalRange] : [nestedHostRange]);
    const toString = vi.fn(() => selectsSensitive ? 'private' : 'ordinary');
    const selection = {
      type: 'Range', anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => outerRange, getComposedRanges, toString,
    };

    const sensitive = isSensitiveTextSelection(selection);
    if (!sensitive) selection.toString();
    expect(sensitive).toBe(selectsSensitive);
    expect(getComposedRanges).toHaveBeenCalledTimes(2);
    expect(toString).toHaveBeenCalledTimes(selectsSensitive ? 0 : 1);
    outerHost.remove();
    before.remove();
    after.remove();
  });
});
