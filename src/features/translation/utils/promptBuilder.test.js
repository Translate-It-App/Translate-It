// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/shared/config/config.js', () => ({
  CONFIG: {},
  getPromptAsync: vi.fn(),
  getPromptAutoAsync: vi.fn(),
  getPromptBASESelectAsync: vi.fn(),
  getPromptPopupTranslateAsync: vi.fn(),
  getPromptBASEFieldAsync: vi.fn(),
  getPromptBASEFieldAutoAsync: vi.fn(),
  getEnableDictionaryAsync: vi.fn().mockResolvedValue(false),
  getPromptDictionaryAsync: vi.fn(),
  getPromptBASEBatchAsync: vi.fn(),
  getPromptBASEAIBatchAsync: vi.fn(),
  getPromptBASEAIBatchAutoAsync: vi.fn(),
  getPromptBASEScreenCaptureAsync: vi.fn(),
  getSourceLanguageAsync: vi.fn().mockResolvedValue('auto'),
  TranslationMode: {
    Field: 'content',
    Select_Element: 'select-element',
    Popup_Translate: 'popup',
    Sidepanel_Translate: 'sidepanel',
    Dictionary_Translation: 'dictionary',
    ScreenCapture: 'screen-capture',
    PDF: 'pdf-translation',
  }
}));

vi.mock('@/shared/config/languageConstants.js', () => ({
  getLanguageNameFromCode: vi.fn((code) => ({
    en: 'english',
    fa: 'persian'
  }[code] || code)),
  getCanonicalCode: vi.fn((code) => code),
}));

vi.mock('@/features/translation/utils/NewlineManager.js', () => ({
  NewlineManager: {
    protect: vi.fn((text) => text),
  }
}));

vi.mock('@/features/translation/utils/bilingualPromptHelper.js', () => ({
  shouldUseAutoPromptAsync: vi.fn().mockResolvedValue(false),
}));

import { buildPrompt } from './promptBuilder.js';

describe('buildPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the non-auto prompt when bilingual auto prompts are disabled', async () => {
    const { getPromptAsync, getPromptAutoAsync, getPromptBASEFieldAsync, getPromptBASEFieldAutoAsync } = await import('@/shared/config/config.js');

    getPromptAsync.mockResolvedValue('INSTRUCTIONS: translate from $_{SOURCE} to $_{TARGET}');
    getPromptAutoAsync.mockResolvedValue('INSTRUCTIONS_AUTO: translate into $_{TARGET}');
    getPromptBASEFieldAsync.mockResolvedValue('BASE: $_{PROMPT_INSTRUCTIONS}\n$_{TEXT}');
    getPromptBASEFieldAutoAsync.mockResolvedValue('BASE_AUTO: $_{PROMPT_INSTRUCTIONS}\n$_{TEXT}');

    const prompt = await buildPrompt('Hello', 'auto', 'fa', 'content', 'ai');

    expect(getPromptAsync).toHaveBeenCalled();
    expect(getPromptAutoAsync).not.toHaveBeenCalled();
    expect(getPromptBASEFieldAsync).toHaveBeenCalled();
    expect(getPromptBASEFieldAutoAsync).not.toHaveBeenCalled();
    expect(prompt).toContain('BASE: INSTRUCTIONS: translate from the input language to Persian');
    expect(prompt).not.toContain('English');
    expect(prompt).not.toContain('BASE_AUTO');
  });

  it('uses the auto prompt when bilingual auto prompts are enabled', async () => {
    const { getPromptAsync, getPromptAutoAsync, getPromptBASEFieldAsync, getPromptBASEFieldAutoAsync } = await import('@/shared/config/config.js');
    const { shouldUseAutoPromptAsync } = await import('@/features/translation/utils/bilingualPromptHelper.js');

    shouldUseAutoPromptAsync.mockResolvedValue(true);
    getPromptAsync.mockResolvedValue('INSTRUCTIONS: translate from $_{SOURCE} to $_{TARGET}');
    getPromptAutoAsync.mockResolvedValue('INSTRUCTIONS_AUTO: translate into $_{TARGET}');
    getPromptBASEFieldAsync.mockResolvedValue('BASE: $_{PROMPT_INSTRUCTIONS}\n$_{TEXT}');
    getPromptBASEFieldAutoAsync.mockResolvedValue('BASE_AUTO: $_{PROMPT_INSTRUCTIONS}\n$_{TEXT}');

    const prompt = await buildPrompt('Hello', 'auto', 'fa', 'content', 'ai');

    expect(getPromptAsync).not.toHaveBeenCalled();
    expect(getPromptAutoAsync).toHaveBeenCalled();
    expect(getPromptBASEFieldAsync).not.toHaveBeenCalled();
    expect(getPromptBASEFieldAutoAsync).toHaveBeenCalled();
    expect(prompt).toContain('BASE_AUTO: INSTRUCTIONS_AUTO: translate into Persian');
    expect(prompt).not.toContain('BASE:');
  });

  it('uses reverse-capable templates only for AUTO Bilingual prompts and keeps mixed input forward-only', async () => {
    const config = await import('@/shared/config/config.js');
    const { shouldUseAutoPromptAsync } = await import('@/features/translation/utils/bilingualPromptHelper.js');
    shouldUseAutoPromptAsync.mockImplementation(async (sourceLanguage) => sourceLanguage === 'auto');
    config.getPromptAsync.mockResolvedValue('FORWARD $_{SOURCE} to $_{TARGET}');
    config.getPromptAutoAsync.mockResolvedValue('REVERSE into $_{TARGET}');
    config.getPromptBASEFieldAsync.mockResolvedValue('FORWARD BASE $_{PROMPT_INSTRUCTIONS} $_{TEXT}');
    config.getPromptBASEFieldAutoAsync.mockResolvedValue('REVERSE BASE $_{PROMPT_INSTRUCTIONS} $_{TEXT}');

    const windowPrompt = await buildPrompt('Hello', 'auto', 'fa', 'content', 'ai');
    expect(windowPrompt).toContain('REVERSE BASE REVERSE into Persian');
    const explicitSourcePrompt = await buildPrompt('Hello', 'en', 'fa', 'content', 'ai');
    expect(explicitSourcePrompt).toContain('FORWARD BASE FORWARD English to Persian');
    expect(explicitSourcePrompt).not.toContain('REVERSE');
    const mixedPrompt = await buildPrompt('Hello', 'auto', 'fa', 'content', 'ai', { mixedLanguageRisk: true });
    expect(mixedPrompt).toContain('FORWARD BASE FORWARD the input language to Persian');
    expect(mixedPrompt).not.toContain('REVERSE');
    expect(mixedPrompt).toMatch(/swap\/reverse the language direction|swap or reverse the language direction/);
  });

  it('uses forward templates for direct structured AUTO prompts and appends one direction constraint', async () => {
    const config = await import('@/shared/config/config.js');
    const { shouldUseAutoPromptAsync } = await import('@/features/translation/utils/bilingualPromptHelper.js');
    shouldUseAutoPromptAsync.mockResolvedValue(true);
    config.getPromptAsync.mockResolvedValue('FORWARD $_{SOURCE} to $_{TARGET}');
    config.getPromptAutoAsync.mockResolvedValue('REVERSE into $_{TARGET}');
    config.getPromptBASEAIBatchAsync.mockResolvedValue('FORWARD BATCH $_{PROMPT_INSTRUCTIONS} $_{TEXT}');
    config.getPromptBASEAIBatchAutoAsync.mockResolvedValue('REVERSE BATCH $_{PROMPT_INSTRUCTIONS} $_{TEXT}');

    const prompt = await buildPrompt('[{"text":"Hello"}]', 'auto', 'fa', 'select-element', 'ai');

    expect(prompt).toContain('FORWARD BATCH');
    expect(prompt).not.toContain('REVERSE');
    expect(prompt.match(/Request constraint:/g)).toHaveLength(1);
  });

  it('renders restricted AUTO with actual stock templates without a source assumption', async () => {
    const config = await import('@/shared/config/config.js');
    const actual = await vi.importActual('@/shared/config/config.js');
    const { shouldUseAutoPromptAsync } = await import('@/features/translation/utils/bilingualPromptHelper.js');
    const originalConfig = { ...config.CONFIG };
    Object.assign(config.CONFIG, actual.CONFIG);
    shouldUseAutoPromptAsync.mockResolvedValue(false);
    config.getPromptAsync.mockResolvedValue(actual.CONFIG.PROMPT_TEMPLATE);
    config.getPromptBASEFieldAsync.mockResolvedValue(actual.CONFIG.PROMPT_BASE_FIELD);
    config.getPromptBASEAIBatchAsync.mockResolvedValue(actual.CONFIG.PROMPT_BASE_AI_BATCH);
    config.getPromptBASEBatchAsync.mockResolvedValue(actual.CONFIG.PROMPT_BASE_BATCH);
    config.getSourceLanguageAsync.mockClear();

    const prompt = await buildPrompt('Hello', 'auto', 'fa', 'content', 'ai');
    const knownSourcePrompt = await buildPrompt('Hello', 'en', 'fa', 'content', 'ai');
    const jsonBatchPrompt = await buildPrompt(
      '[{"text":"Hello"}]', 'auto', 'fa', 'select-element', 'ai',
    );
    const delimiterBatchPrompt = await buildPrompt(
      'Hello', 'auto', 'fa', 'select-element', 'translate',
    );

    expect(prompt).toContain('translate the input into Persian');
    expect(prompt).not.toContain('between the input language and Persian');
    expect(prompt).not.toContain('from English');
    expect(prompt).not.toContain('or from Persian into');
    expect(prompt).toContain('source language is unresolved');
    expect(config.getSourceLanguageAsync).not.toHaveBeenCalled();
    expect(knownSourcePrompt).toContain('translate text from English into Persian');
    expect(knownSourcePrompt).not.toContain('between English and Persian');
    expect(jsonBatchPrompt).toContain('Translate each input item into Persian.');
    expect(jsonBatchPrompt).not.toContain('Translate from the input language');
    expect(delimiterBatchPrompt).toContain('translate each text in the batch into Persian');
    expect(delimiterBatchPrompt).not.toContain('from the input language to Persian');

    for (const key of Object.keys(config.CONFIG)) delete config.CONFIG[key];
    Object.assign(config.CONFIG, originalConfig);
  });

});
