import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dataset, datasetVersion } from './dataset.mjs';
import { policies } from './inputs.mjs';

export const root = fileURLToPath(new URL('../../../', import.meta.url));
export const output = `${root}dist/dev/bilingual-direction-safety`;
export const approvedHash = 'a9256e9cabd470ad9ea36a9a8d2187cedd7488e2d29884e261c85d82ed80a4d8';
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sources = {
  candidateImplementation: ['scripts/dev/bilingual-direction-benchmark/candidates.mjs'],
  runner: ['inputs.mjs', 'structure.mjs', 'page.js', 'build.mjs'].map(file => `scripts/dev/bilingual-direction-safety/${file}`),
  production: [
    'src/shared/services/LanguageDetectionService.js',
    'src/shared/config/config.js',
    'src/shared/config/languageConstants.js',
    'src/shared/utils/text/textAnalysis.js',
    'src/features/translation/providers/LanguageSwappingService.js',
    'src/features/translation/core/ProviderCoordinator.js',
    'src/features/translation/utils/translationModeHelper.js',
  ],
};

export function manifest() {
  const hash = digest({ version: datasetVersion, dataset });
  if (hash !== approvedHash) throw new Error('Safety 1.0.0 dataset fingerprint mismatch');
  const fingerprints = { dataset: hash, candidateConfiguration: digest(policies) };
  for (const [key, files] of Object.entries(sources)) {
    fingerprints[key] = digest(files.map(path => ({ path, content: readFileSync(root + path, 'utf8') })));
  }
  return {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    dataset: { version: datasetVersion, total: dataset.length, countsBySplit: Object.fromEntries(
      ['development', 'heldout', 'regression-control'].map(split => [split, dataset.filter(row => row.split === split).length]),
    ) },
    policies, fingerprints, sources,
  };
}
