import { describe, expect, it } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));

describe('text field icon reduced-motion styles', () => {
  it('overrides important button and inner artwork transitions', () => {
    const scss = readFileSync(resolve(here, '_ti-field-icon.scss'), 'utf8');
    const reducedMotion = scss.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/,
    )?.[1];

    expect(reducedMotion).toMatch(/\.ti-field-icon\s*\{[^}]*transition:\s*none\s*!important/s);
    expect(reducedMotion).toMatch(/\.ti-field-icon__dot\s*\{[^}]*transition:\s*none\s*!important/s);
    expect(reducedMotion).toMatch(/\.ti-field-icon__svg\s*\{[^}]*transition:\s*none\s*!important/s);
  });
});
