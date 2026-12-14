import { build } from 'vite';
import { writeFile } from 'node:fs/promises';
import { dataset } from './dataset.mjs';
import { inputFor } from './inputs.mjs';
import { manifest, output, root } from './freeze.mjs';

const here = `${root}scripts/dev/bilingual-direction-safety`;
const frozen = manifest();
const inputs = dataset.map(inputFor);
for (const browser of ['chrome', 'firefox']) {
  const outDir = `${output}/${browser}`;
  await build({
    configFile: false, root: here, logLevel: 'warn',
    resolve: { alias: { '@': `${root}src` } },
    define: {
      __INPUTS__: JSON.stringify(inputs), __FROZEN__: JSON.stringify(frozen),
      __BROWSER__: JSON.stringify(browser), __BUILD_YEAR__: '2026',
      __IS_PRODUCTION__: 'false', __IS_DEVELOPMENT__: 'true',
      __VUE_OPTIONS_API__: 'false', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      'process.env.BROWSER': JSON.stringify(browser), 'process.env.NODE_ENV': '"production"',
    },
    build: { outDir, emptyOutDir: true, rollupOptions: { input: `${here}/harness.html` } },
  });
  // Keep the existing development extension identities for the frozen capture clients.
  const identity = browser === 'firefox' ? {
    manifest_version: 2,
    browser_specific_settings: { gecko: { id: 'bilingual-direction-benchmark@translate-it.invalid' } },
  } : {
    manifest_version: 3,
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqtUMS9ASayUXi5sLOOAhn/1Dtj0ZXe6RD++KuUrtyb2akq8q5r6BNewJ/o3/Is4mWP5Cyb8+I+DAjNBqkfVlDg86qba4syp2Aq7bdDIvZ3QOAASbAdAuo0zEtVNFNcUx9r4vy5+hdDmjKVtOLiLqeGDOjChxHhVpxjZ5eCDA1WyEZMJXaJixNePORCdMN6ATLTkKFH0F8ow9tOm3T3FkhvSZHYctDcAGO+bFFCOMBrraDpbybx7qobklyXOqdYxVZkwCZKRAg5hw0nrUnY0EHlkO+d/t0MITuosD/b557PTwYEwpp3e+4589Xz8cPwn8olMRZyddSKye4xJ8zcI/DwIDAQAB',
  };
  await writeFile(`${outDir}/manifest.json`, JSON.stringify({
    ...identity, name: 'Bilingual direction safety experiment', version: frozen.dataset.version, permissions: ['storage'],
  }));
}
console.log(frozen.revision, frozen.fingerprints);
