import { describe, expect, it } from 'vitest';
import { TEXT_FIELD_SHORTCUT } from '@/shared/constants/core.js';
import {
  canonicalShortcutKey,
  matchesShortcutEvent,
  parseShortcut,
  shortcutKeyForEvent,
} from './shortcutKeys.js';

describe('text field shortcut defaults and matching', () => {
  it('uses the centralized default for parsing and canonicalization', () => {
    expect(TEXT_FIELD_SHORTCUT).toBe('Ctrl+Shift+?');
    expect(parseShortcut('')).toEqual(parseShortcut(TEXT_FIELD_SHORTCUT));
    expect(canonicalShortcutKey('')).toBe('Ctrl+Shift+?');
    expect(canonicalShortcutKey('Ctrl+Shift+?')).toBe('Ctrl+Shift+?');
  });

  it('matches the logical question-mark key regardless of physical Slash code', () => {
    const shortcut = parseShortcut('Ctrl+Shift+?');
    const event = new KeyboardEvent('keydown', {
      key: '?',
      code: 'Slash',
      ctrlKey: true,
      shiftKey: true,
    });

    expect(matchesShortcutEvent(event, shortcut)).toBe(true);
    expect(shortcutKeyForEvent(event)).toBe('Ctrl+Shift+?');
  });

  it('preserves non-US logical keys when their physical key code is Slash', () => {
    const shortcut = parseShortcut('Ctrl+ø');
    const event = new KeyboardEvent('keydown', {
      key: 'ø',
      code: 'Slash',
      ctrlKey: true,
    });

    expect(matchesShortcutEvent(event, shortcut)).toBe(true);
    expect(shortcutKeyForEvent(event)).toBe('Ctrl+ø');
  });

  it('does not match when a configured modifier is missing', () => {
    expect(matchesShortcutEvent(
      new KeyboardEvent('keydown', { key: '?', ctrlKey: true }),
      parseShortcut('Ctrl+Shift+?'),
    )).toBe(false);
  });
});
