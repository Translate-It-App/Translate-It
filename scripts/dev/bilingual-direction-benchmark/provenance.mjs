import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const productionInputs = [
  'src/features/translation/core/ProviderCoordinator.js',
  'src/features/translation/providers/LanguageSwappingService.js',
  'src/features/translation/providers/utils/dominantLanguageRecovery.js',
  'src/shared/services/LanguageDetectionService.js',
  'src/shared/utils/text/textAnalysis.js',
  'src/features/translation/providers/ProviderManifest.js',
  'src/features/translation/core/OperationSourceLanguageResolver.js',
  'src/shared/config/config.js',
  'src/shared/storage/core/StorageCore.js',
  'src/features/translation/providers/GoogleTranslate.js',
  'src/features/translation/providers/VajehyabProvider.js',
  'src/shared/config/languageConstants.js',
  'src/features/translation/utils/translationModeHelper.js',
  'src/features/translation/providers/ProviderConstants.js',
  'src/shared/constants/core.js',
  'src/shared/config/translationConstants.js',
  'src/shared/config/constants.js',
  'src/features/translation/utils/providerSelection.js',
  'src/features/translation/providers/BaseTranslateProvider.js',
  'src/features/translation/providers/BaseProvider.js',
];

export function validateProductionProvenance(provenance) {
  return Boolean(provenance?.revision && typeof provenance.dirty === 'boolean'
    && Array.isArray(provenance.dirtySourceFiles)
    && provenance.dirty === (provenance.dirtySourceFiles.length > 0)
    && Array.isArray(provenance.productionInputs)
    && JSON.stringify(provenance.productionInputs.map(item => item.path)) === JSON.stringify(productionInputs)
    && createHash('sha256').update(JSON.stringify(provenance.productionInputs)).digest('hex')
      === provenance.productionInputFingerprint);
}

export async function collectProductionProvenance(root) {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all', '--', ...productionInputs],
    { cwd: root, encoding: 'utf8' });
  const dirtySourceFiles = status.split('\n').filter(Boolean).map(line => line.slice(3));
  const files = await Promise.all(productionInputs.map(async path => ({
    path,
    sha256: createHash('sha256').update(await readFile(resolve(root, path))).digest('hex'),
  })));
  const inputFingerprint = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return {
    revision, dirty: dirtySourceFiles.length > 0, dirtySourceFiles,
    productionInputs: files, productionInputFingerprint: inputFingerprint,
  };
}
