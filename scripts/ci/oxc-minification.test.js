// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { createBaseConfig } from '../../config/vite/vite.config.base.js';

const directories = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('production Oxc minification', () => {
  it('drops direct console/debugger statements while preserving enabled SafeConsole logs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'oxc-safe-console-'));
    directories.push(directory);
    const entry = join(directory, 'entry.js');
    const outDir = join(directory, 'dist');
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const production = createBaseConfig('chrome');
      await writeFile(entry, `
        import safeConsole from ${JSON.stringify(resolve('src/shared/logging/SafeConsole.js'))};

        console.log('ordinary log');
        console.warn('ordinary warning');
        debugger;

        safeConsole.setEnabled(true);
        safeConsole.log('enabled log');
        safeConsole.warn('enabled warning');
        safeConsole.setEnabled(false);
        safeConsole.log('disabled log');
        safeConsole.warn('disabled warning');
      `);

      await build({
        configFile: false,
        root: directory,
        logLevel: 'silent',
        define: production.define,
        build: {
          outDir,
          emptyOutDir: true,
          minify: production.build.minify,
          target: production.build.target,
          sourcemap: false,
          rollupOptions: {
            input: entry,
            output: {
              minify: production.build.rollupOptions.output.minify,
              format: 'es',
              entryFileNames: 'bundle.mjs',
            },
          },
        },
      });

      const bundlePath = join(outDir, 'bundle.mjs');
      const emitted = await readFile(bundlePath, 'utf8');
      const logs = [];
      const originalLog = console.log;
      const originalWarn = console.warn;
      console.log = (...args) => logs.push(['log', ...args]);
      console.warn = (...args) => logs.push(['warn', ...args]);
      try {
        await import(pathToFileURL(bundlePath).href);
      } finally {
        console.log = originalLog;
        console.warn = originalWarn;
      }

      expect(emitted).not.toMatch(/\bdebugger\b/);
      expect(logs).toEqual([
        ['log', 'enabled log'],
        ['warn', 'enabled warning'],
      ]);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});
