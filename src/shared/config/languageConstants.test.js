// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getCanonicalCode } from './languageConstants.js';

describe('getCanonicalCode', () => {
  it('normalizes actual provider-reported Chinese codes without changing existing aliases', () => {
    expect(getCanonicalCode('zh-Hans')).toBe('zh-cn');
    expect(getCanonicalCode('zh-Hant')).toBe('zh-tw');
    expect(getCanonicalCode('zhans')).toBe('zh-cn');
    expect(getCanonicalCode('zhant')).toBe('zh-tw');
    expect(getCanonicalCode('zh-CN')).toBe('zh-cn');
    expect(getCanonicalCode('zh-TW')).toBe('zh-tw');
    expect(getCanonicalCode('zh-Hans-CN')).toBe('zh-cn');
    expect(getCanonicalCode('zh-Hant-TW')).toBe('zh-tw');
  });
});
