import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { reactive } from 'vue';
import TTSTab from './TTSTab.vue';
import { getPersistedDefaultSettings } from '@/shared/config/settingsDefaults.js';
import { resolveTTSFlagCode } from './ttsFlag.js';
import { PROVIDER_CONFIGS } from '@/features/tts/constants/ttsProviders.js';

const mockLanguages = vi.hoisted(() => ({ languages: [{ code: 'en', name: 'English' }] }));

// Mock unified i18n (same pattern as other Options tab tests)
vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({
    t: (key) => key
  })
}));

// Mock settings store: updateSettingLocally applies synchronously (mirrors the
// real store); updateSettingAndPersist only records calls.
const mockUpdateSettingLocally = vi.fn((key, value) => {
  mockSettingsStore.settings[key] = value;
});
const mockUpdateSettingAndPersist = vi.fn().mockResolvedValue(true);
const mockSettingsStore = reactive({
  settings: {
    TTS_ENGINE: 'google',
    TTS_SPEECH_RATE: 1,
    TTS_FALLBACK_ENABLED: true,
    TTS_AUTO_DETECT_ENABLED: true,
    TTS_PREFERRED_VOICES: {}
  },
  updateSettingLocally: mockUpdateSettingLocally,
  updateSettingAndPersist: mockUpdateSettingAndPersist
});

vi.mock('@/features/settings/stores/settings.js', () => ({
  useSettingsStore: () => mockSettingsStore
}));

// Mock language list (single language keeps drawer selectors unambiguous)
vi.mock('@/composables/shared/useLanguages.js', async () => {
  const { ref: vueRef } = await import('vue');
  return {
    useLanguages: () => ({
      isLoaded: vueRef(true),
      translationLanguages: vueRef(mockLanguages.languages),
      loadLanguages: vi.fn().mockResolvedValue()
    })
  };
});

// Mock TTS preview player and observe speak() calls
const mockSpeak = vi.fn().mockResolvedValue(true);
const mockStop = vi.fn().mockResolvedValue();
vi.mock('@/features/tts/composables/useTTSSmart.js', async () => {
  const { ref: vueRef } = await import('vue');
  return {
    useTTSSmart: () => ({
      speak: mockSpeak,
      stop: mockStop,
      isPlaying: vueRef(false),
      isLoading: vueRef(false)
    })
  };
});

const mockVoiceService = vi.hoisted(() => ({
  getCachedVoices: vi.fn(),
  refreshVoicesWithTimestamp: vi.fn()
}));
vi.mock('@/features/tts/services/TTSVoiceService.js', () => ({
  ttsVoiceService: mockVoiceService
}));

vi.mock('@/features/tts/services/TTSLanguageService.js', () => ({
  TTSLanguageService: {
    supportsLanguage: vi.fn().mockReturnValue(true)
  }
}));

// Mock logger to avoid console noise
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn()
  })
}));

enableAutoUnmount(afterEach);

describe('TTSTab.vue - Voices drawer staged save', () => {
  // Sync Transition stub so drawer v-if teardown applies without waiting for
  // real leave animations (transition behavior itself is not under test).
  const mountTab = () => mount(TTSTab, {
    global: {
      stubs: {
        transition: { template: '<div><slot /></div>' }
      }
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockSettingsStore.settings.TTS_ENGINE = 'google';
    mockSettingsStore.settings.TTS_SPEECH_RATE = 1;
    mockSettingsStore.settings.TTS_PREFERRED_VOICES = {};
    mockLanguages.languages = [{ code: 'en', name: 'English' }];
    mockVoiceService.getCachedVoices.mockResolvedValue({ voices: [], isFresh: false });
    mockVoiceService.refreshVoicesWithTimestamp.mockResolvedValue({ voices: [], timestamp: null });
  });

  const openDrawer = async (wrapper) => {
    await wrapper.find('#TTS_MANAGE_VOICES_BTN').trigger('click');
    await flushPromises();
  };

  const setVoiceSelect = async (wrapper, value) => {
    await wrapper.find('.voice-select-dropdown').setValue(value);
  };

  const clickDone = async (wrapper) => {
    await wrapper.find('.drawer-footer-actions button').trigger('click');
    await flushPromises();
  };

  it('exposes a Speech Rate highlight target', () => {
    expect(mountTab().find('#TTS_SPEECH_RATE_SECTION').exists()).toBe(true);
  });

  it('renders an accessible bounded rate slider and formatted value', async () => {
    const wrapper = mountTab();
    const slider = wrapper.find('#TTS_SPEECH_RATE');
    expect(slider.attributes()).toMatchObject({
      type: 'range',
      min: '0.5',
      max: '2',
      step: '0.1',
      'aria-valuetext': '1.0x'
    });
    expect(wrapper.find('label[for="TTS_SPEECH_RATE"]').exists()).toBe(true);
    expect(wrapper.find('output[for="TTS_SPEECH_RATE"]').text()).toBe('1.0x');

    await slider.setValue('1.6');
    expect(wrapper.find('output[for="TTS_SPEECH_RATE"]').text()).toBe('1.6x');
    expect(wrapper.find('#TTS_SPEECH_RATE').attributes('aria-valuetext')).toBe('1.6x');
  });

  it('normalizes invalid persisted rate before displaying the control', () => {
    mockSettingsStore.settings.TTS_SPEECH_RATE = 'invalid';
    const wrapper = mountTab();

    expect(wrapper.find('#TTS_SPEECH_RATE').element.value).toBe('1');
    expect(wrapper.find('output[for="TTS_SPEECH_RATE"]').text()).toBe('1.0x');
    expect(wrapper.find('#TTS_SPEECH_RATE').attributes('aria-valuetext')).toBe('1.0x');
  });

  it('stages reset and slider edits locally without persisting before Save', async () => {
    const wrapper = mountTab();
    await wrapper.find('#TTS_SPEECH_RATE').setValue('1.7');
    await wrapper.find('#TTS_SPEECH_RATE_RESET').trigger('click');

    expect(mockUpdateSettingLocally).toHaveBeenCalledWith('TTS_SPEECH_RATE', 1);
    expect(mockSettingsStore.settings.TTS_SPEECH_RATE).toBe(1);
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('keeps staged rate local and previews it without persistence', async () => {
    const wrapper = mountTab();
    await wrapper.find('#TTS_SPEECH_RATE').setValue('1.4');
    await openDrawer(wrapper);

    expect(mockSettingsStore.settings.TTS_SPEECH_RATE).toBe(1.4);
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();

    await openDrawer(wrapper);
    await wrapper.find('.preview-btn').trigger('click');
    await flushPromises();
    expect(mockSpeak).toHaveBeenCalledWith(
      expect.any(String),
      'en',
      expect.objectContaining({ speechRate: 1.4 })
    );
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('resolves explicit, regional, base-language, and unknown flag codes', () => {
    expect(resolveTTSFlagCode({ code: 'en-us', flagCode: 'ir' })).toBe('ir');
    expect(resolveTTSFlagCode({ code: 'en-us' })).toBe('us');
    expect(resolveTTSFlagCode({ code: 'ja-JP' })).toBe('jp');
    expect(resolveTTSFlagCode({ code: 'en', flagCode: 'missing' })).toBe('un');
    expect(resolveTTSFlagCode({ code: 'unknown' })).toBe('un');
    expect(resolveTTSFlagCode()).toBe('un');
  });

  it('renders bundled flag images and uses the neutral image for unknown languages', async () => {
    mockLanguages.languages = [
      { code: 'en', name: 'English' },
      { code: 'xx-unknown', name: 'Unknown' }
    ];
    const wrapper = mountTab();
    await openDrawer(wrapper);

    const flags = wrapper.findAll('.lang-flag img');
    expect(flags.map(flag => flag.attributes('src'))).toEqual([
      'icons/flags/gb.svg',
      'icons/flags/un.svg'
    ]);
    expect(flags.map(flag => flag.attributes('alt'))).toEqual(['', '']);
    expect(flags.every(flag => flag.attributes('aria-hidden') === 'true')).toBe(true);
    expect(wrapper.findAll('.lang-meta').every(item => !/[\u{1F1E6}-\u{1F1FF}]/u.test(item.text()))).toBe(true);
    expect(browser.runtime.getURL).toHaveBeenCalledWith('icons/flags/gb.svg');
    expect(browser.runtime.getURL).toHaveBeenCalledWith('icons/flags/un.svg');
  });

  it('maps every engine-supported locale and provider language to a bundled flag asset', async () => {
    const { TTSLanguageService: languageService } = await vi.importActual('@/features/tts/services/TTSLanguageService.js');
    const providerLanguages = new Set([
      ...PROVIDER_CONFIGS.google.supportedLanguages,
      ...Object.keys(PROVIDER_CONFIGS.edge.voices)
    ]);
    const localeDirectory = resolve('src/utils/i18n/locales');
    const localeLanguages = readdirSync(localeDirectory)
      .filter(file => file.endsWith('.json'))
      .map(file => JSON.parse(readFileSync(resolve(localeDirectory, file), 'utf8')).code);
    const exposedLanguages = new Set([...providerLanguages, ...localeLanguages].filter(code =>
      languageService.supportsLanguage('google', code) || languageService.supportsLanguage('edge', code)
    ));
    const expectedMappings = {
      it: 'it', no: 'no', fi: 'fi', pl: 'pl', ro: 'ro', hu: 'hu', sk: 'sk',
      th: 'th', vi: 'vn', ms: 'my', ps: 'af', bg: 'bg', hr: 'hr', lv: 'lv',
      lt: 'lt', ga: 'ie', is: 'is', mk: 'mk', az: 'az', mn: 'mn', so: 'so', to: 'to'
    };

    Object.entries(expectedMappings).forEach(([language, flag]) => {
      expect(resolveTTSFlagCode({ code: language })).toBe(flag);
    });
    exposedLanguages.forEach((code) => {
      const flag = resolveTTSFlagCode({ code });
      if (code !== 'eo') expect(flag, `${code} should have a country flag`).not.toBe('un');
      expect(existsSync(resolve('src/icons/flags', `${flag}.svg`)), `${code} -> ${flag}`).toBe(true);
    });
    expect(resolveTTSFlagCode({ code: 'eo' })).toBe('un');
  });

  it('open seeds the draft from the store without aliasing it', async () => {
    mockSettingsStore.settings.TTS_PREFERRED_VOICES = {
      de: { edge: 'default', google: 'de-de' }
    };
    const wrapper = mountTab();
    await openDrawer(wrapper);

    // Draft visible in drawer; editing the draft never touches the store.
    await setVoiceSelect(wrapper, 'en-us');
    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      de: { edge: 'default', google: 'de-de' }
    });
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('nested voice objects are independently cloned on open', async () => {
    mockSettingsStore.settings.TTS_PREFERRED_VOICES = {
      en: { edge: 'en-e1', google: 'en-g1' }
    };
    const wrapper = mountTab();
    await openDrawer(wrapper);

    // Editing the draft mutates only draft-owned nested objects.
    await setVoiceSelect(wrapper, 'en-us');
    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      en: { edge: 'en-e1', google: 'en-g1' }
    });
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('Done stages via updateSettingLocally and never persists immediately', async () => {
    const wrapper = mountTab();
    await openDrawer(wrapper);

    await setVoiceSelect(wrapper, 'en-us');
    await clickDone(wrapper);

    expect(mockUpdateSettingLocally).toHaveBeenCalledWith('TTS_PREFERRED_VOICES', {
      en: { edge: 'default', google: 'en-us' }
    });
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      en: { edge: 'default', google: 'en-us' }
    });
    // Drawer closed.
    expect(wrapper.find('.drawer-container').exists()).toBe(false);
  });

  it('Done stores a copy: later draft edits cannot alias store state', async () => {
    const wrapper = mountTab();
    await openDrawer(wrapper);

    await setVoiceSelect(wrapper, 'en-us');
    await clickDone(wrapper);

    // Reopen (fresh deep copy) and edit the draft again without Done.
    await openDrawer(wrapper);
    await setVoiceSelect(wrapper, 'en-gb');

    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      en: { edge: 'default', google: 'en-us' }
    });
  });

  it('Cancel leaves the store unchanged', async () => {
    mockSettingsStore.settings.TTS_PREFERRED_VOICES = {
      en: { edge: 'default', google: 'en-us' }
    };
    const wrapper = mountTab();
    await openDrawer(wrapper);

    await setVoiceSelect(wrapper, 'en-gb');
    await wrapper.find('.drawer-close-btn').trigger('click');
    await flushPromises();

    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      en: { edge: 'default', google: 'en-us' }
    });
    expect(mockUpdateSettingLocally).not.toHaveBeenCalledWith(
      'TTS_PREFERRED_VOICES',
      expect.anything()
    );
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('preview receives the temp draft explicitly without touching the store', async () => {
    const wrapper = mountTab();
    await openDrawer(wrapper);

    await setVoiceSelect(wrapper, 'en-us');
    await wrapper.find('.preview-btn').trigger('click');
    await flushPromises();

    expect(mockSpeak).toHaveBeenCalledWith(
      expect.any(String),
      'en',
      expect.objectContaining({
        preferredVoices: { en: { edge: 'default', google: 'en-us' } }
      })
    );
    expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
  });

  it('staged voices land on a canonical persisted key (normal save picks them up)', async () => {
    const wrapper = mountTab();
    await openDrawer(wrapper);

    await setVoiceSelect(wrapper, 'en-us');
    await clickDone(wrapper);

    // saveAllSettings() snapshots live canonical state (covered by the settings
    // store suite); staging onto a canonical key is what connects the flows.
    expect(Object.keys(getPersistedDefaultSettings())).toContain('TTS_PREFERRED_VOICES');
    expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual({
      en: { edge: 'default', google: 'en-us' }
    });
  });

  describe('Edge voice list refresh', () => {
    // Aria is also the static fallback for English
    const aria = { ShortName: 'en-US-AriaNeural', Locale: 'en-US', Gender: 'Female' };
    const nova = { ShortName: 'en-US-NovaNeural', Locale: 'en-US', Gender: 'Female' };

    const listedVoices = (wrapper) => wrapper.findAll('.voice-select-dropdown option')
      .map(option => option.attributes('value'));
    const refreshButton = (wrapper) => wrapper.find('.drawer-voice-refresh button');
    const refreshStatus = (wrapper) => wrapper.find('.drawer-voice-refresh [role="status"]').text();

    // Without voices there is no timestamp, as in the service
    const storeVoices = (voices, isFresh, timestamp = 1) => mockVoiceService.getCachedVoices
      .mockResolvedValue(voices.length > 0 ? { voices, isFresh, timestamp } : { voices, isFresh: false });

    const holdRefresh = () => {
      let finish;
      mockVoiceService.refreshVoicesWithTimestamp.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      return async (voices, timestamp = Date.now()) => {
        finish({ voices, timestamp });
        await flushPromises();
      };
    };

    beforeEach(() => {
      mockSettingsStore.settings.TTS_ENGINE = 'edge';
      storeVoices([nova], true);
    });

    it('shows the stored list as soon as the drawer opens', async () => {
      const wrapper = mountTab();
      await flushPromises();
      mockVoiceService.getCachedVoices.mockReturnValue(new Promise(() => {}));
      await openDrawer(wrapper);

      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
    });

    it('requests nothing before the drawer opens or while the stored list is fresh', async () => {
      storeVoices([nova], false);
      const wrapper = mountTab();
      await flushPromises();
      expect(mockVoiceService.refreshVoicesWithTimestamp).not.toHaveBeenCalled();

      storeVoices([aria, nova], true, 2);
      await openDrawer(wrapper);
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);
      expect(refreshStatus(wrapper)).toBe('');
      expect(mockVoiceService.refreshVoicesWithTimestamp).not.toHaveBeenCalled();
    });

    it('shows an expired list while a new one is loading', async () => {
      storeVoices([nova], false);
      const finishRefresh = holdRefresh();
      const wrapper = mountTab();
      await openDrawer(wrapper);

      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshing');
      expect(refreshButton(wrapper).attributes('disabled')).toBeDefined();

      await finishRefresh([aria, nova]);
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');
      expect(refreshButton(wrapper).attributes('disabled')).toBeUndefined();
    });

    it('refreshes a fresh list on demand without touching the settings', async () => {
      mockSettingsStore.settings.TTS_PREFERRED_VOICES = { en: { edge: nova.ShortName, google: 'default' } };
      mockVoiceService.refreshVoicesWithTimestamp.mockResolvedValue({ voices: [aria, nova], timestamp: Date.now() });
      const wrapper = mountTab();
      await openDrawer(wrapper);
      await refreshButton(wrapper).trigger('click');
      await flushPromises();

      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');
      expect(mockUpdateSettingLocally).not.toHaveBeenCalled();
      expect(mockUpdateSettingAndPersist).not.toHaveBeenCalled();
    });

    it.each([
      ['the stored list', [nova], ['default', nova.ShortName]],
      ['the static voice', [], ['default', PROVIDER_CONFIGS.edge.voices.en]]
    ])('keeps %s when a refresh fails', async (_label, voices, expected) => {
      storeVoices(voices, false);
      const wrapper = mountTab();
      await openDrawer(wrapper);

      expect(listedVoices(wrapper)).toEqual(expected);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refresh_failed');
      expect(wrapper.find('.voice-refresh-status').classes()).toContain('error');
    });

    it('keeps one running refresh across a reopened drawer and then clears its result', async () => {
      const finishRefresh = holdRefresh();
      const wrapper = mountTab();
      await openDrawer(wrapper);
      await refreshButton(wrapper).trigger('click');
      await wrapper.find('.drawer-close-btn').trigger('click');
      storeVoices([aria], false);
      await openDrawer(wrapper);

      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshing');
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

      await finishRefresh([aria, nova]);
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);

      storeVoices([aria, nova], true);
      await wrapper.find('.drawer-close-btn').trigger('click');
      await openDrawer(wrapper);
      expect(refreshStatus(wrapper)).toBe('');
    });

    it.each([
      ['nothing', [], undefined],
      ['an older expired list', [aria], false],
      ['an older fresh list', [aria], true]
    ])('keeps the refreshed voices on screen when storage has %s', async (_label, voices, isFresh) => {
      mockVoiceService.refreshVoicesWithTimestamp.mockResolvedValueOnce({ voices: [nova], timestamp: Date.now() });
      const wrapper = mountTab();
      storeVoices(voices, isFresh);
      await openDrawer(wrapper);
      await refreshButton(wrapper).trigger('click');
      await flushPromises();
      await wrapper.find('.drawer-close-btn').trigger('click');
      await openDrawer(wrapper);

      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
    });

    it.each([
      ['the refreshed list', [nova], [aria]],
      ['the static fallback', [], []]
    ])('keeps a saved voice selected when %s does not have it', async (_label, voices, refreshed) => {
      const preferredVoices = { en: { edge: nova.ShortName, google: 'default' } };
      mockSettingsStore.settings.TTS_PREFERRED_VOICES = preferredVoices;
      storeVoices(voices, false);
      mockVoiceService.refreshVoicesWithTimestamp.mockResolvedValue({ voices: refreshed, timestamp: Date.now() });
      const wrapper = mountTab();
      await openDrawer(wrapper);

      expect(wrapper.find('.voice-select-dropdown').element.value).toBe(nova.ShortName);
      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName, aria.ShortName]);

      await clickDone(wrapper);
      expect(mockSettingsStore.settings.TTS_PREFERRED_VOICES).toEqual(preferredVoices);
    });

    it('refreshes an expired list only once Edge is the engine and the drawer is open', async () => {
      mockSettingsStore.settings.TTS_ENGINE = 'google';
      storeVoices([aria], false);
      const wrapper = mountTab();
      await flushPromises();
      await openDrawer(wrapper);
      expect(wrapper.find('.drawer-voice-refresh').exists()).toBe(false);
      expect(mockVoiceService.refreshVoicesWithTimestamp).not.toHaveBeenCalled();

      mockSettingsStore.settings.TTS_ENGINE = 'edge';
      await flushPromises();
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);
    });

    it('ignores a stale cache read that resolves after a newer cache read', async () => {
      let finishFirstRead;
      mockVoiceService.getCachedVoices
        .mockReturnValueOnce(new Promise((resolve) => { finishFirstRead = resolve; }))
        .mockResolvedValueOnce({ voices: [nova], isFresh: true, timestamp: 200 });

      const wrapper = mountTab();
      await openDrawer(wrapper);
      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);

      finishFirstRead({ voices: [aria], isFresh: false, timestamp: 100 });
      await flushPromises();
      expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
    });

    it('does not let a refresh started earlier overwrite newer cached voices displayed meanwhile', async () => {
      const baseTime = Date.UTC(2026, 11, 1);
      vi.useFakeTimers({ toFake: ['Date'], now: baseTime });
      try {
        let finishInitialRead;
        mockVoiceService.getCachedVoices
          .mockReturnValueOnce(new Promise((resolve) => { finishInitialRead = resolve; }))
          .mockResolvedValueOnce({ voices: [aria], isFresh: false, timestamp: 100 });
        const finishRefresh = holdRefresh();

        const wrapper = mountTab();
        await flushPromises();
        await openDrawer(wrapper);
        expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

        // A newer cache read completes while the earlier refresh (timestamp = baseTime - 100) is still in flight
        finishInitialRead({ voices: [nova], isFresh: true, timestamp: baseTime });
        await flushPromises();
        expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);

        // Even after the earlier refresh finishes, its older background timestamp must not replace the newer list
        await finishRefresh([aria], baseTime - 100);
        expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('updates the displayed catalog after a system clock rollback using the background timestamp', async () => {
      const now = Date.UTC(2026, 11, 1);
      const day = 24 * 60 * 60 * 1000;
      vi.useFakeTimers({ toFake: ['Date'], now });
      try {
        // Cached voices were stored before the clock was rolled back (future timestamp)
        storeVoices([aria], false, now + day);
        mockVoiceService.refreshVoicesWithTimestamp.mockResolvedValueOnce({ voices: [nova], timestamp: now });

        const wrapper = mountTab();
        await flushPromises();
        await openDrawer(wrapper);

        expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
        expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');

        // A subsequent stale cache read with the pre-rollback future timestamp must not overwrite it
        storeVoices([aria], false, now + day);
        await wrapper.find('.drawer-close-btn').trigger('click');
        await openDrawer(wrapper);
        expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('updates the displayed catalog when the clock moves backward during an in-flight refresh', async () => {
      const baseTime = Date.UTC(2026, 11, 1);
      vi.useFakeTimers({ toFake: ['Date'], now: baseTime });
      try {
        storeVoices([aria], false, baseTime - 10000);
        const finishRefresh = holdRefresh();

        const wrapper = mountTab();
        await flushPromises();
        await openDrawer(wrapper);
        expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName]);
        expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

        // System clock moves backward while the refresh (stamped at baseTime) is in flight
        vi.setSystemTime(baseTime - 5000);
        await finishRefresh([nova], baseTime);

        expect(listedVoices(wrapper)).toEqual(['default', nova.ShortName]);
        expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not start a duplicate refresh if a manual refresh begins while reading cache', async () => {
      let finishRead;
      storeVoices([aria], false, 100);
      const wrapper = mountTab();
      await flushPromises();

      mockVoiceService.getCachedVoices.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
      const finishRefresh = holdRefresh();

      await openDrawer(wrapper);
      await refreshButton(wrapper).trigger('click');
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

      finishRead({ voices: [aria], isFresh: false, timestamp: 100 });
      await flushPromises();
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

      await finishRefresh([aria, nova]);
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);
    });

    it('does not start another automatic refresh if a manual refresh completed while reading cache', async () => {
      let finishRead;
      storeVoices([aria], false, 100);
      const wrapper = mountTab();
      await flushPromises();

      mockVoiceService.getCachedVoices.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
      const finishRefresh = holdRefresh();

      await openDrawer(wrapper);
      await refreshButton(wrapper).trigger('click');
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);

      // Manual refresh completes BEFORE the pending cache read resolves
      await finishRefresh([aria, nova], 200);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);

      // Pending stale cache read now resolves with isFresh: false
      finishRead({ voices: [aria], isFresh: false, timestamp: 100 });
      await flushPromises();
      expect(mockVoiceService.refreshVoicesWithTimestamp).toHaveBeenCalledTimes(1);
      expect(refreshStatus(wrapper)).toBe('tts_voices_refreshed');
      expect(listedVoices(wrapper)).toEqual(['default', aria.ShortName, nova.ShortName]);
    });
  });
});
