// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../assets/styles/components/_ti-field-icon.scss'),
  'utf8'
);

describe('TextFieldIcon motion styles', () => {
  it('animates internal visuals for 150ms and disables motion when requested', () => {
    expect(source).toMatch(/\.ti-field-icon__dot\s*\{[^}]*transition:\s*opacity 150ms ease, transform 150ms ease/);
    expect(source).toMatch(/\.ti-field-icon__svg\s*\{[^}]*transition:\s*opacity 150ms ease/);
    expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ti-field-icon__dot\s*\{[^}]*transition:\s*none/);
    expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ti-field-icon__svg\s*\{[^}]*transition:\s*none/);
    expect(source).not.toMatch(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*?width 150ms ease, height 150ms ease/);
  });

  it('uses explicit presentation dimensions instead of iframe-local media queries', () => {
    expect(source).toMatch(/&\.size-medium\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/);
    expect(source).toMatch(/&\.size-mobile\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/);
    expect(source).not.toMatch(/@media\s*\(width\s*<=\s*768px\)/);
  });
});
