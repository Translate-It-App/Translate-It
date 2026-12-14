import { build } from 'vite';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseDirtySourceFiles } from '../language-detection-benchmark/gitStatus.mjs';
import { dataset, datasetMetadata, datasetVersion } from './dataset.mjs';
import { authoredScenarioPairs, authoredAmbiguousScenarios } from './authored-scenarios.mjs';
import { CANDIDATE_CONFIGS, INCREMENTAL_CANDIDATE_CONFIGS } from './candidates.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../');
const here = resolve(root, 'scripts/dev/bilingual-direction-benchmark');
const outputRoot = resolve(root, 'dist/dev/bilingual-direction-benchmark');
const canonicalJson = (value) => JSON.stringify(value, (_key, item) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
});
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const fingerprintFiles = {
  dataset: ['scripts/dev/bilingual-direction-benchmark/dataset.mjs', 'scripts/dev/bilingual-direction-benchmark/authored-scenarios.mjs'],
  candidateConfiguration: ['scripts/dev/bilingual-direction-benchmark/candidates.mjs'],
  candidateImplementation: ['scripts/dev/bilingual-direction-benchmark/candidates.mjs', 'scripts/dev/bilingual-direction-benchmark/page.js'],
};
const fingerprints = {
  algorithm: 'SHA-256; object data serialized as canonical JSON with recursively sorted object keys (array order preserved); source files hashed as canonical JSON of {path, content}.',
  dataset: {
    algorithm: 'SHA-256 over canonical JSON',
    files: fingerprintFiles.dataset,
    fields: ['datasetVersion', 'datasetMetadata', 'dataset (all effective rows, labels, splits, settings, and controls)', 'authoredScenarioPairs', 'authoredAmbiguousScenarios'],
    sha256: sha256(canonicalJson({ datasetVersion, datasetMetadata, dataset, authoredScenarioPairs, authoredAmbiguousScenarios })),
  },
  candidateConfiguration: {
    algorithm: 'SHA-256 over canonical JSON',
    files: fingerprintFiles.candidateConfiguration,
    fields: ['CANDIDATE_CONFIGS', 'INCREMENTAL_CANDIDATE_CONFIGS'],
    sha256: sha256(canonicalJson({ CANDIDATE_CONFIGS, INCREMENTAL_CANDIDATE_CONFIGS })),
  },
  candidateImplementation: {
    algorithm: 'SHA-256 over canonical JSON of path/content entries',
    files: fingerprintFiles.candidateImplementation,
    fields: ['UTF-8 source content for each listed file'],
    sha256: sha256(canonicalJson(await Promise.all(fingerprintFiles.candidateImplementation.map(async (file) => ({
      path: file,
      content: await readFile(resolve(root, file), 'utf8'),
    }))))),
  },
};
const sourceFiles = [
  'src/shared/services/LanguageDetectionService.js',
  'src/features/translation/providers/LanguageSwappingService.js',
  'src/features/translation/core/ProviderCoordinator.js',
  'src/features/translation/core/OperationSourceLanguageResolver.js',
  'src/features/translation/core/translation-engine.js',
  'src/features/translation/core/managers/OptimizedJsonHandler.js',
  'src/core/services/translation/UnifiedModeCoordinator.js',
  'src/features/translation/utils/promptBuilder.js',
  'src/features/translation/providers/utils/AIConversationHelper.js',
  'src/features/translation/utils/bilingualPromptHelper.js',
  'src/shared/config/languageConstants.js',
  'src/shared/config/config.js',
  'src/shared/utils/text/textAnalysis.js',
];
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirtySourceFiles = parseDirtySourceFiles(execFileSync('git', ['status', '--porcelain', '--', ...sourceFiles], {
  cwd: root, encoding: 'utf8',
}));
const hash = createHash('sha256');
for (const file of sourceFiles) {
  hash.update(file);
  hash.update(await readFile(resolve(root, file)));
}
const sourceMetadata = {
  revision,
  sourceHash: hash.digest('hex'),
  dirtySourceFiles,
  productionSourceClean: dirtySourceFiles.length === 0,
  files: sourceFiles,
};

async function buildHarness(browserName) {
  const outDir = resolve(outputRoot, browserName);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const firefox = browserName === 'firefox';
  const manifest = firefox ? {
    manifest_version: 2,
    name: 'Translate It Bilingual direction benchmark',
    version: '1.0',
    permissions: ['storage', 'downloads'],
    browser_specific_settings: { gecko: { id: 'bilingual-direction-benchmark@translate-it.invalid', strict_min_version: '120.0' } },
    browser_action: { default_title: 'Direction benchmark', default_popup: 'harness.html' },
  } : {
    manifest_version: 3,
    name: 'Translate It Bilingual direction benchmark',
    version: '1.0',
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqtUMS9ASayUXi5sLOOAhn/1Dtj0ZXe6RD++KuUrtyb2akq8q5r6BNewJ/o3/Is4mWP5Cyb8+I+DAjNBqkfVlDg86qba4syp2Aq7bdDIvZ3QOAASbAdAuo0zEtVNFNcUx9r4vy5+hdDmjKVtOLiLqeGDOjChxHhVpxjZ5eCDA1WyEZMJXaJixNePORCdMN6ATLTkKFH0F8ow9tOm3T3FkhvSZHYctDcAGO+bFFCOMBrraDpbybx7qobklyXOqdYxVZkwCZKRAg5hw0nrUnY0EHlkO+d/t0MITuosD/b557PTwYEwpp3e+4589Xz8cPwn8olMRZyddSKye4xJ8zcI/DwIDAQAB',
    permissions: ['storage', 'downloads'],
    action: { default_title: 'Direction benchmark', default_popup: 'harness.html' },
  };
  await writeFile(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await build({
    configFile: false,
    root: here,
    define: {
      __BROWSER__: JSON.stringify(browserName),
      __BUILD_YEAR__: '2026',
      __SOURCE_METADATA__: JSON.stringify(sourceMetadata),
      __FINGERPRINTS__: JSON.stringify(fingerprints),
      __IS_PRODUCTION__: 'false',
      __IS_DEVELOPMENT__: 'true',
      __VUE_OPTIONS_API__: 'false',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      'process.env.BROWSER': JSON.stringify(browserName),
      'process.env.NODE_ENV': '"production"',
    },
    resolve: { alias: { '@': resolve(root, 'src') } },
    build: {
      outDir,
      emptyOutDir: false,
      rollupOptions: { input: resolve(here, 'harness.html') },
    },
    logLevel: 'warn',
  });
  console.log(`${browserName}: ${outDir}`);
}

for (const browserName of ['chrome', 'firefox']) await buildHarness(browserName);
