// @vitest-environment node
import { describe, expect, it } from 'vitest';
import enMessages from '../../../_locales/en/messages.json';
import faMessages from '../../../_locales/fa/messages.json';
import jaMessages from '../../../_locales/ja/messages.json';
import { getProviderById } from '@/core/provider-registry.js';
import { ProviderCategories, findProviderById, getProviderManifest } from './ProviderManifest.js';
import { ProviderRegistryIds } from './ProviderConstants.js';

describe('provider manifest categories', () => {
  it('declares Page parallel execution for DeepL, Yandex, Google Classic, Google V2, and Edge', () => {
    expect(findProviderById(ProviderRegistryIds.DEEPL).supportsPageParallelExecution).toBe(true);
    expect(findProviderById(ProviderRegistryIds.YANDEX).supportsPageParallelExecution).toBe(true);
    expect(findProviderById(ProviderRegistryIds.GOOGLE_V2).supportsPageParallelExecution).toBe(true);
    expect(findProviderById(ProviderRegistryIds.GOOGLE).supportsPageParallelExecution).toBe(true);
    expect(findProviderById(ProviderRegistryIds.EDGE).supportsPageParallelExecution).toBe(true);
  });

  it('registers Google Advanced as a free translation provider without Dictionary capability', () => {
    const advanced = findProviderById(ProviderRegistryIds.GOOGLE_ADVANCED);
    expect(advanced).toMatchObject({
      name: 'GoogleTranslateAdvanced',
      displayName: 'Google Translate (Advanced)',
      category: ProviderCategories.FREE,
      icon: 'google-advanced.png',
      needsApiKey: false,
      supportsPageParallelExecution: true,
      features: expect.arrayContaining(['translation', 'text', 'autoDetect', 'bulk', 'bilingual', 'subtitle']),
    });
    expect(advanced.features).not.toContain('dictionary');
    expect(findProviderById(ProviderRegistryIds.GOOGLE).icon).toBe('google.png');
    expect(findProviderById(ProviderRegistryIds.GOOGLE_V2).icon).toBe('google.png');
    expect(findProviderById(ProviderRegistryIds.GOOGLE).features).toContain('dictionary');
    expect(findProviderById(ProviderRegistryIds.GOOGLE_V2).features).toContain('dictionary');
    expect(advanced.supportsPagePerItemAutoDetection).toBe(false);
    for (const messages of [enMessages, faMessages, jaMessages]) {
      expect(messages.provider_googleadvanced_title.message).toBeTruthy();
      expect(messages.provider_googleadvanced_description.message).toBeTruthy();
    }
  });

  it('opts DeepL and Edge into Page per-item AUTO detection', () => {
    expect(findProviderById(ProviderRegistryIds.EDGE).supportsPagePerItemAutoDetection).toBe(true);
    expect(findProviderById(ProviderRegistryIds.DEEPL).supportsPagePerItemAutoDetection).toBe(true);
    expect(getProviderManifest()
      .filter(provider => ![ProviderRegistryIds.EDGE, ProviderRegistryIds.DEEPL].includes(provider.id))
      .every(provider => provider.supportsPagePerItemAutoDetection === false)).toBe(true);
  });

  it('keeps the local category for local providers and categorizes WebAI as AI', () => {
    expect(ProviderCategories.LOCAL).toBe('local');
    expect(findProviderById(ProviderRegistryIds.WEBAI).category).toBe(ProviderCategories.AI);
    expect(findProviderById(ProviderRegistryIds.BROWSER).category).toBe(ProviderCategories.LOCAL);
    expect(findProviderById(ProviderRegistryIds.MOCK).category).toBe(ProviderCategories.LOCAL);
  });

  it('derives WebAI AI and Browser/Mock local categories in the provider registry', () => {
    expect(getProviderById(ProviderRegistryIds.WEBAI).category).toBe(ProviderCategories.AI);
    expect(getProviderById(ProviderRegistryIds.BROWSER).category).toBe(ProviderCategories.LOCAL);
    expect(getProviderById(ProviderRegistryIds.MOCK).category).toBe(ProviderCategories.LOCAL);
  });

  it('categorizes Vajehyab as local in the manifest and provider registry', () => {
    expect(findProviderById(ProviderRegistryIds.VAJEHYAB).category).toBe(ProviderCategories.LOCAL);
    expect(getProviderById(ProviderRegistryIds.VAJEHYAB).category).toBe(ProviderCategories.LOCAL);
    expect(findProviderById(ProviderRegistryIds.VAJEHYAB).category).not.toBe(ProviderCategories.FREE);
  });

  it('localizes the existing local category key as Other in supported locales', () => {
    expect(enMessages.provider_category_local.message).toBe('Other');
    expect(faMessages.provider_category_local.message).toBe('سایر');
    expect(jaMessages.provider_category_local.message).toBe('その他');
  });
});
