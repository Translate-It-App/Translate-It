import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {
    EXTENSION_ENABLED: true,
    ENABLE_SHORTCUT_FOR_TEXT_FIELDS: false,
    EXCLUDED_SITES: [],
  },
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    initialize: vi.fn(),
    get: vi.fn((key, fallback) => mocks.settings[key] ?? fallback),
    onChange: vi.fn(() => vi.fn()),
  },
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getUIUtils: vi.fn().mockResolvedValue({
      isUrlExcluded: (url, sites) => sites.some((site) => url.includes(site)),
      isUrlExcluded_TEXT_FIELDS_ICON: (url, sites) => sites.some((site) => url.includes(site)),
    }),
  },
}));

vi.mock('../utils/exclusion-utils.js', () => ({
  checkUrlExclusionAsync: vi.fn().mockResolvedValue(false),
  getPageUrlForExclusion: (url) => url,
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    init: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

vi.mock('@/shared/logging/logConstants.js', () => ({
  LOG_COMPONENTS: { EXCLUSION: 'exclusion' },
}));

vi.mock('@/shared/error-management/ErrorHandler.js', () => ({
  ErrorHandler: { getInstance: vi.fn(() => ({ handle: vi.fn() })) },
}));

vi.mock('@/shared/error-management/ErrorTypes.js', () => ({
  ErrorTypes: { SERVICE: 'service' },
}));

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: { emit: vi.fn() },
}));

vi.mock('@/shared/storage/core/StorageCore.js', () => ({
  storageManager: { on: vi.fn(), off: vi.fn() },
}));

import { ExclusionChecker } from './ExclusionChecker.js';
import { FeatureManager } from '@/core/managers/content/FeatureManager.js';

describe('shortcut activation policy', () => {
  let checker;
  let featureManager;

  beforeEach(() => {
    ExclusionChecker.resetInstance();
    mocks.settings.EXTENSION_ENABLED = true;
    mocks.settings.ENABLE_SHORTCUT_FOR_TEXT_FIELDS = false;
    mocks.settings.EXCLUDED_SITES = [];
    checker = ExclusionChecker.getInstance();
    featureManager = new FeatureManager();
    featureManager.exclusionChecker = checker;
  });

  it('allows shared shortcut activation while text-field shortcuts are disabled', async () => {
    await expect(featureManager.shouldActivateFeature('shortcut')).resolves.toBe(true);

    mocks.settings.ENABLE_SHORTCUT_FOR_TEXT_FIELDS = true;
    await expect(featureManager.shouldActivateFeature('shortcut')).resolves.toBe(true);
  });

  it('continues to block shortcut activation when the extension is disabled or the URL is excluded', async () => {
    mocks.settings.EXTENSION_ENABLED = false;
    await expect(featureManager.shouldActivateFeature('shortcut')).resolves.toBe(false);

    mocks.settings.EXTENSION_ENABLED = true;
    mocks.settings.EXCLUDED_SITES = ['example.test'];
    checker.updateUrl('https://example.test/page');
    await expect(featureManager.shouldActivateFeature('shortcut')).resolves.toBe(false);
  });
});
