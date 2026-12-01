import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import TranslationWindowToolbar from './TranslationWindowToolbar.vue';
import { readFileSync } from 'node:fs';

let resizeObservers;
class MockResizeObserver {
  constructor(callback) {
    this.callback = callback;
    this.elements = new Set();
    this.disconnect = vi.fn(() => this.elements.clear());
    this.observe = vi.fn((element) => this.elements.add(element));
    this.unobserve = vi.fn((element) => this.elements.delete(element));
    resizeObservers.push(this);
  }
}

beforeEach(() => {
  resizeObservers = [];
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const setLabelDimensions = (element, { scrollWidth, clientWidth }) => {
  Object.defineProperties(element, {
    scrollWidth: { configurable: true, value: scrollWidth },
    clientWidth: { configurable: true, value: clientWidth },
  });
};

vi.mock('@/components/shared/ProviderSelector.vue', () => ({
  default: {
    name: 'ProviderSelector',
    props: {
      modelValue: { type: String, default: '' },
      mode: { type: String, default: '' },
      isGlobal: { type: Boolean, default: false },
      allowDefault: { type: Boolean, default: false },
      allowSetDefault: { type: Boolean, default: false },
      onlyConfigured: { type: Boolean, default: false },
      requiredFeature: { type: String, default: '' },
    },
    template: `
      <button
        class="provider-selector-stub"
        @click="$emit('update:modelValue', 'deepl')"
      >
        provider
      </button>
    `,
  },
}));

vi.mock('@/components/shared/TTSButton.vue', () => ({
  default: {
    name: 'TTSButton',
    props: {
      text: { type: String, default: '' },
      language: { type: String, default: '' },
      isDictionary: { type: Boolean, default: false },
    },
    template: `
      <div class="tts-button-stub">
        <button class="tts-start" @click="$emit('tts-started', { text })">start</button>
        <button class="tts-stop" @click="$emit('tts-stopped')">stop</button>
        <button class="tts-error" @click="$emit('tts-error', 'boom')">error</button>
        <button class="tts-state" @click="$emit('state-changed', 'playing')">state</button>
      </div>
    `,
  },
}));

vi.mock('@/components/shared/LanguageSelector.vue', () => ({
  default: {
    name: 'LanguageSelector',
    props: {
      sourceLanguage: { type: String, default: '' },
      targetLanguage: { type: String, default: '' },
      showLabels: { type: Boolean, default: false },
      floatingWindow: { type: Boolean, default: false },
      swapTitle: { type: String, default: '' },
      swapAlt: { type: String, default: '' },
      validateSelectedPair: { type: Boolean, default: false },
    },
    emits: ['update:sourceLanguage', 'update:targetLanguage', 'pair-validity-change'],
    template: `<div><label>Source Language<select aria-label="Source Language" :value="sourceLanguage" @change="$emit('update:sourceLanguage', $event.target.value)"><option value="auto">Auto</option><option value="en">English</option><option value="de">German</option></select></label><label>Target Language<select aria-label="Target Language" :value="targetLanguage" @change="$emit('update:targetLanguage', $event.target.value)"><option value="fa">Persian</option><option value="en">English</option></select></label></div>`,
  },
}));

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: (key) => ({
    source_language_label: 'Source Language',
    target_language_label: 'Target Language',
    popup_translate_button_text: 'Translate',
  }[key] || key) }),
}));

vi.mock('@/components/shared/IconButton.vue', () => ({
  default: {
    name: 'IconButton',
    inheritAttrs: true,
    props: ['icon', 'title', 'alt'],
    template: '<button v-bind="$attrs" :title="title" :aria-label="alt"></button>',
  },
}));

describe('TranslationWindowToolbar.vue', () => {
  const baseProps = {
    provider: 'googlev2',
    theme: 'light',
    isPinned: false,
    showOriginal: false,
    isDictionary: false,
    ttsText: 'hello',
    ttsLanguage: 'en',
    targetLanguageLabel: 'Persian',
    detectedLanguageLabel: 'English',
    pinTitle: 'window_pin',
    copyTitle: 'window_copy_translation',
    originalTitle: 'window_show_original',
    closeTitle: 'window_close',
    providerSelectorMode: 'icon-only',
    providerSelectorIsGlobal: false,
    providerSelectorAllowDefault: false,
    providerSelectorAllowSetDefault: true,
    providerSelectorOnlyConfigured: true,
    providerSelectorRequiredFeature: 'translation',
    historyIndex: 0,
    historyLength: 2,
    historyPreviousTitle: 'Previous',
    historyNextTitle: 'Next',
  };

  it('renders the shared window controls and labels', () => {
    const wrapper = mount(TranslationWindowToolbar, {
      props: baseProps,
    });

    expect(wrapper.findComponent({ name: 'ProviderSelector' }).props('mode')).toBe('icon-only');
    expect(wrapper.findComponent({ name: 'ProviderSelector' }).props('isGlobal')).toBe(false);
    expect(wrapper.findComponent({ name: 'ProviderSelector' }).props('allowDefault')).toBe(false);
    expect(wrapper.findComponent({ name: 'ProviderSelector' }).props('allowSetDefault')).toBe(true);
    expect(wrapper.findComponent({ name: 'ProviderSelector' }).props('onlyConfigured')).toBe(true);
    expect(wrapper.find('.provider-selector-stub').exists()).toBe(true);
    expect(wrapper.find('.tts-button-stub').exists()).toBe(true);
    expect(wrapper.find('.ti-action-btn[title="window_pin"]').exists()).toBe(true);
    expect(wrapper.find('.ti-action-btn[title="window_copy_translation"]').exists()).toBe(true);
    expect(wrapper.find('.ti-action-btn[title="window_show_original"]').exists()).toBe(true);
    expect(wrapper.find('.ti-target-language-label').text()).toBe('Persian');
    expect(wrapper.find('.ti-detected-language-label').text()).toBe('English');
    expect(wrapper.find('.ti-action-btn[title="window_close"]').exists()).toBe(true);
    expect(wrapper.find('.ti-action-btn[title*="dock"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="translation-window-history-previous"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="translation-window-history-next"]').exists()).toBe(false);
  });

  it('localizes the language dialog and labels, closes on Escape, and restores trigger focus', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      attrs: { dir: 'rtl' },
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        sourceLanguage: 'en',
        requestedSourceLanguage: 'auto',
        targetLanguage: 'fa',
        requestedTargetLanguage: 'it',
      },
    });
    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]')
    expect(trigger.attributes('dir')).toBe('ltr')
    const arrow = trigger.get('.ti-language-pair-arrow')
    expect(arrow.classes()).toContain('mask-icon')
    expect(arrow.attributes('aria-hidden')).toBe('true')
    expect(arrow.element.style.width).toBe('8px')
    expect(arrow.element.style.height).toBe('8px')
    expect(trigger.text()).not.toContain('⌄')
    await trigger.trigger('click')
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.attributes('aria-label')).toBe('Source Language / Target Language')
    expect(wrapper.findComponent({ name: 'LanguageSelector' }).props('showLabels')).toBe(false)
    expect(wrapper.findComponent({ name: 'LanguageSelector' }).props('floatingWindow')).toBe(true)
    expect(wrapper.findComponent({ name: 'LanguageSelector' }).props('swapTitle')).toBe('popup_swap_languages_title')
    expect(wrapper.findComponent({ name: 'LanguageSelector' }).props('swapAlt')).toBe('popup_swap_languages_alt_icon')
    expect(dialog.find('select[aria-label="Source Language"]').exists()).toBe(true)
    expect(dialog.find('select[aria-label="Target Language"]').exists()).toBe(true)
    expect(dialog.get('[data-testid="translation-window-language-translate"]').text()).toBe('Translate')

    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
    wrapper.unmount()
  });

  it('guards window language submission when enabled and leaves other consumers unchanged', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        guardUnsupportedLanguagePair: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'en-GB',
      },
    });
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    const translate = wrapper.get('[data-testid="translation-window-language-translate"]');
    const selector = wrapper.findComponent({ name: 'LanguageSelector' });
    expect(selector.props('validateSelectedPair')).toBe(true);
    expect(translate.attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('window_language_pair_unsupported');
    await translate.trigger('click');
    expect(wrapper.emitted('language-pair-submit')).toBeUndefined();

    selector.vm.$emit('pair-validity-change', true);
    await nextTick();
    expect(translate.attributes('disabled')).toBeUndefined();
    await translate.trigger('click');
    expect(wrapper.emitted('language-pair-submit')).toEqual([[{
      sourceLanguage: 'auto',
      targetLanguage: 'en-GB',
    }]]);
    wrapper.unmount();

    const defaultWrapper = mount(TranslationWindowToolbar, {
      props: { ...baseProps, languageSelectionEnabled: true },
    });
    await defaultWrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    expect(defaultWrapper.findComponent({ name: 'LanguageSelector' }).props('validateSelectedPair')).toBe(false);
    expect(defaultWrapper.get('[data-testid="translation-window-language-translate"]').attributes('disabled')).toBeUndefined();
  });

  it('discards an unsubmitted language draft and uses the latest requested pair on reopen', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'fa',
        targetLanguage: 'fa',
      },
    });
    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
    await trigger.trigger('click');
    const dialog = wrapper.get('[role="dialog"]');
    await dialog.find('select[aria-label="Target Language"]').setValue('en');
    await dialog.trigger('keydown', { key: 'Escape' });
    await wrapper.setProps({ requestedSourceLanguage: 'auto', requestedTargetLanguage: 'fa', targetLanguage: 'fa' });
    await trigger.trigger('click');
    expect(wrapper.get('[role="dialog"] select[aria-label="Source Language"]').element.value).toBe('auto');
    expect(wrapper.get('[role="dialog"] select[aria-label="Target Language"]').element.value).toBe('fa');
    wrapper.unmount();
  });

  it('dismisses on outside pointerdown without stealing focus or submitting the draft', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'fa',
      },
    });
    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
    await trigger.trigger('click');
    const dialog = wrapper.get('[role="dialog"]');
    await dialog.find('select[aria-label="Target Language"]').setValue('en');
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(wrapper.emitted('language-pair-submit')).toBeUndefined();
    outside.remove();
    wrapper.unmount();
  });

  it('keeps open for internal interactions and removes outside listeners on close and unmount', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: { ...baseProps, languageSelectionEnabled: true },
    });
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    expect(addSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    const pointerdownCallback = addSpy.mock.calls.find(([type]) => type === 'pointerdown')[1];
    const select = wrapper.get('[role="dialog"] select[aria-label="Target Language"]');
    select.element.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    await wrapper.get('[role="dialog"]').trigger('keydown', { key: 'Escape' });
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    expect(removeSpy.mock.calls.filter(([type, callback]) => type === 'pointerdown' && callback === pointerdownCallback)).toHaveLength(1);
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    wrapper.unmount();
    expect(removeSpy.mock.calls.filter(([type, callback]) => type === 'pointerdown' && callback === pointerdownCallback)).toHaveLength(2);
  });

  it('uses composed pointerdowns inside a shadow-root window and dismisses other pointerdowns in that window', async () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});
    const host = document.createElement('section');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: shadow,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'fa',
      },
    });
    const outside = document.createElement('button');
    shadow.append(outside);
    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
    const composedClick = (element) => element.dispatchEvent(new Event('click', { bubbles: true, composed: true }));
    composedClick(trigger.element);
    await wrapper.vm.$nextTick();
    trigger.element.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    const select = wrapper.get('[role="dialog"] select[aria-label="Target Language"]');
    select.element.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    await select.setValue('en');
    focusSpy.mockClear();
    const outsidePointerDown = vi.fn();
    outside.addEventListener('pointerdown', outsidePointerDown);
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(outsidePointerDown).toHaveBeenCalledOnce();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(wrapper.emitted('language-pair-submit')).toBeUndefined();
    composedClick(trigger.element);
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[role="dialog"] select[aria-label="Target Language"]').element.value).toBe('fa');
    wrapper.unmount();
    host.remove();
    focusSpy.mockRestore();
  });

  it('closes and resets drafts when the owner context changes', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        ownerContextKey: 'selection-1',
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'fa',
        targetLanguage: 'en',
      },
    });
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    const pointerdownCallback = addSpy.mock.calls.find(([type]) => type === 'pointerdown')[1];
    await wrapper.get('[role="dialog"] select[aria-label="Target Language"]').setValue('en');
    await wrapper.setProps({ ownerContextKey: 'selection-2', requestedTargetLanguage: 'en' });
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', pointerdownCallback, true);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    expect(wrapper.get('[role="dialog"] select[aria-label="Target Language"]').element.value).toBe('en');
    wrapper.unmount();
  });

  it('closes an open popover and removes positioning listeners when provider disables language selection', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        ...baseProps,
        languageSelectionEnabled: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'fa',
      },
    });
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    await wrapper.setProps({ provider: 'vajehyab' });
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true);
    wrapper.unmount();
  });

  it('clamps the RTL popover to a narrow viewport and flips above a low trigger', async () => {
    vi.stubGlobal('innerWidth', 240);
    vi.stubGlobal('innerHeight', 720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(216);
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      attrs: { dir: 'rtl' },
      props: { ...baseProps, languageSelectionEnabled: true },
    });
    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
    vi.spyOn(trigger.element, 'getBoundingClientRect').mockReturnValue({
      left: 190, right: 230, top: 690, bottom: 710, width: 40, height: 20,
    });
    await trigger.trigger('click');
    const popover = wrapper.get('.ti-window-language-popover');
    expect(popover.element.style.position).toBe('fixed');
    expect(popover.element.style.width).toBe('');
    expect(Number.parseFloat(popover.element.style.left)).toBeGreaterThanOrEqual(12);
    expect(Number.parseFloat(popover.element.style.left) + 216).toBeLessThanOrEqual(228);
    expect(Number.parseFloat(popover.element.style.top)).toBeLessThan(690);
    expect(Number.parseFloat(popover.element.style.maxHeight)).toBeLessThanOrEqual(696);
    wrapper.unmount();
  });

  it('aligns the popover to logical end in RTL and LTR while keeping trigger text LTR', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
    for (const [direction, expectedLeft] of [['rtl', 288], ['ltr', 280]]) {
      const wrapper = mount(TranslationWindowToolbar, {
        attachTo: document.body,
        attrs: { dir: direction },
        props: { ...baseProps, languageSelectionEnabled: true },
      });
      const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
      vi.spyOn(trigger.element, 'getBoundingClientRect').mockReturnValue({
        left: 340, right: 380, top: 100, bottom: 120, width: 40, height: 20,
      });
      await trigger.trigger('click');
      expect(trigger.attributes('dir')).toBe('ltr');
      expect(Number.parseFloat(wrapper.get('.ti-window-language-popover').element.style.left)).toBe(expectedLeft);
      wrapper.unmount();
    }
  });

  it('keeps long language labels constrained beside fixed controls in RTL and narrow layouts', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      props: {
        ...baseProps,
        targetLanguageLabel: 'An exceptionally long target language name',
        detectedLanguageLabel: 'An exceptionally long detected language name',
      },
      attrs: { dir: 'rtl' },
    });
    const styles = readFileSync('src/components/shared/TranslationWindowToolbar.scss', 'utf8');
    const component = readFileSync('src/components/shared/TranslationWindowToolbar.vue', 'utf8');

    expect(wrapper.attributes('dir')).toBe('rtl');
    expect(wrapper.find('[data-testid="translation-window-toolbar-target-language"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="translation-window-toolbar-detected-language"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="translation-window-toolbar-close"]').attributes('aria-label')).toBe('window_close');
    expect(wrapper.findAll('.ti-action-btn')).toHaveLength(4);
    expect(styles).not.toContain('@container');
    expect(styles).toMatch(/\.translation-window-toolbar\s*\{[^}]*column-gap:\s*var\(--ti-window-header-gap,\s*8px\)/);
    expect(styles).toMatch(/\.ti-header-actions\s*\{[^}]*gap:\s*var\(--ti-window-header-gap,\s*8px\)\s*!important/);
    expect(styles).toMatch(/\.ti-header-close\s*\{[^}]*gap:\s*var\(--ti-window-header-gap,\s*8px\)\s*!important/);
    expect(styles).toMatch(/\.ti-header-actions\s*\{[^}]*flex:\s*0 0 auto\s*!important/);
    expect(styles).toMatch(/\.ti-header-close\s*\{[^}]*flex:\s*1 1 auto\s*!important/);
    expect(component).toContain("'--ti-window-header-gap': compactToolbar ? '4px' : '8px'");
    const toolbar = wrapper.get('[data-testid="translation-window-toolbar"]').element;
    const observer = resizeObservers[0];
    expect(observer.observe).toHaveBeenCalledWith(toolbar);
    observer.callback([{ target: toolbar, contentRect: { width: 280 } }]);
    await wrapper.vm.$nextTick();
    expect(toolbar.style.getPropertyValue('--ti-window-header-gap')).toBe('4px');
    observer.callback([{ target: toolbar, contentRect: { width: 350 } }]);
    await wrapper.vm.$nextTick();
    expect(toolbar.style.getPropertyValue('--ti-window-header-gap')).toBe('8px');
    expect(styles).toMatch(/\.ti-target-language-label,[\s\S]*?\.ti-detected-language-label\s*\{[^}]*min-width:\s*0/);
    expect(styles).toMatch(/\.ti-target-language-label,[\s\S]*?\.ti-detected-language-label\s*\{[^}]*max-width:\s*80px/);
    expect(styles).toMatch(/\.ti-window\.is-docked \.ti-header-close\s*\{[\s\S]*?\.ti-target-language-label,[\s\S]*?\.ti-detected-language-label\s*\{[^}]*max-width:\s*none\s*;/);
    expect(styles).toMatch(/\.ti-action-btn,[\s\S]*?width:\s*28px[\s\S]*?flex:\s*0 0 28px/);
    expect(styles).toMatch(/\.ti-window-language-pair\s*\{[^}]*height:\s*28px[^}]*box-sizing:\s*border-box/);
    expect(styles).toMatch(/\.ti-window-language-pair-wrap\s*\{[^}]*flex:\s*0 1 auto/);
    expect(styles).toMatch(/\.ti-window-language-pair\s*\{[^}]*max-width:\s*100%[^}]*min-width:\s*0/);
    expect(styles).toMatch(/\.ti-window-language-code\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/);
    expect(styles).toMatch(/\.ti-window-language-code > span:not\(\[aria-hidden\]\)\s*\{[^}]*text-overflow:\s*ellipsis/);
    const pairWrapper = mount(TranslationWindowToolbar, {
      props: {
        ...baseProps,
        provider: 'deepl',
        languageSelectionEnabled: true,
        sourceLanguage: 'zh-Hant-TW',
        targetLanguage: 'pt-BR',
      },
    });
    expect(pairWrapper.find('.ti-window-language-code').text()).toBe('ZH-HANT-TW → PT-BR');
    pairWrapper.unmount();
    expect(styles).toMatch(/\.ti-window-language-pair,[\s\S]*?border-radius:\s*6px;[\s\S]*?transition:\s*background-color 0\.2s ease/);
    expect(styles).toMatch(/&\.light\s*\{[\s\S]*?\.ti-window-language-pair\s*\{[^}]*background-color:\s*#f0f0f0[^}]*color:\s*#555/);
    expect(styles).toMatch(/&\.dark\s*\{[\s\S]*?\.ti-window-language-pair\s*\{[^}]*background-color:\s*#424242[^}]*color:\s*#e0e0e0/);
    expect(styles).toMatch(/\.ti-window-language-pair:hover\s*\{[^}]*background:\s*rgb\(255 255 255 \/ 10%\)/);
  });

  it('uses 8px symmetric horizontal padding for both floating-window headers', () => {
    const webStyles = readFileSync('src/features/windows/components/TranslationWindow.scss', 'utf8');
    const pdfStyles = readFileSync('src/apps/pdf/components/PdfWindowsHost.scss', 'utf8');

    expect(webStyles).toMatch(/\.ti-window-header\s*\{[^}]*padding:\s*8px\s*!important/);
    expect(pdfStyles).toMatch(/\.pdf-windows-host__header\s*\{[^}]*padding:\s*8px;/);
    expect(pdfStyles).toMatch(/\.pdf-windows-host__header\s*\{[\s\S]*?margin:\s*-12px -12px 0/);
    expect(webStyles).not.toContain('container: translation-window-header');
    expect(pdfStyles).not.toContain('container: translation-window-header');
  });

  it('keeps the floating swap icon neutral in light and dark themes without changing shared defaults', () => {
    const toolbarStyles = readFileSync('src/components/shared/TranslationWindowToolbar.scss', 'utf8');
    const selectorStyles = readFileSync('src/components/shared/LanguageSelector.scss', 'utf8');

    expect(toolbarStyles).toMatch(/\.ti-window-language-popover\s*\{[^}]*--ti-swap-icon-filter:\s*grayscale\(1\)\s+opacity\(0\.75\)/);
    expect(toolbarStyles).toMatch(/\[class~="dark"\]\s+\.ti-window-language-popover\s*\{[^}]*--ti-swap-icon-filter:\s*brightness\(0\)\s+invert\(1\)/);
    expect(selectorStyles).toContain('filter: var(--ti-swap-icon-filter, var(--icon-filter, none)) !important;');
  });

  it('styles the disabled language Translate button per theme without hover feedback', () => {
    const styles = readFileSync('src/components/shared/TranslationWindowToolbar.scss', 'utf8');

    expect(styles).toMatch(/\.ti-window-language-translate\s*\{[\s\S]*?&:hover:not\(:disabled\)/);
    expect(styles).toMatch(/&\.light\s*\{[\s\S]*?\.ti-window-language-translate:disabled\s*\{[^}]*background:\s*#e5e7eb[^}]*color:\s*#6b7280/);
    expect(styles).toMatch(/&\.dark\s*\{[\s\S]*?\.ti-window-language-translate:disabled\s*\{[^}]*background:\s*#30343b[^}]*color:\s*#aeb4bb[^}]*border:\s*1px solid #555b63[^}]*box-shadow:\s*inset/);
    expect(styles).toMatch(/\.ti-window-language-translate\s*\{[\s\S]*?&:disabled\s*\{[^}]*cursor:\s*not-allowed/);
  });

  it('adds and removes independent native titles as labels truncate, change, and appear', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      props: baseProps,
      attrs: { dir: 'rtl' },
    });
    const target = wrapper.find('.ti-target-language-label').element;
    const detected = wrapper.find('.ti-detected-language-label').element;
    setLabelDimensions(target, { scrollWidth: 120, clientWidth: 50 });
    setLabelDimensions(detected, { scrollWidth: 50, clientWidth: 50 });
    const observer = resizeObservers[0];
    observer.callback();
    await wrapper.vm.$nextTick();

    expect(target.title).toBe('Persian');
    expect(detected.hasAttribute('title')).toBe(false);
    expect(observer.observe).toHaveBeenCalledWith(target);
    expect(observer.observe).toHaveBeenCalledWith(detected);

    setLabelDimensions(target, { scrollWidth: 51, clientWidth: 50 });
    setLabelDimensions(detected, { scrollWidth: 80, clientWidth: 50 });
    observer.callback();
    await wrapper.vm.$nextTick();
    expect(target.hasAttribute('title')).toBe(false);
    expect(detected.title).toBe('English');

    setLabelDimensions(target, { scrollWidth: 120, clientWidth: 50 });
    await wrapper.setProps({ targetLanguageLabel: 'Persian (updated)' });
    await wrapper.vm.$nextTick();
    expect(target.title).toBe('Persian (updated)');

    await wrapper.setProps({ detectedLanguageLabel: '' });
    expect(observer.unobserve).toHaveBeenCalledWith(detected);
    await wrapper.setProps({ detectedLanguageLabel: 'French' });
    const reappeared = wrapper.find('.ti-detected-language-label').element;
    setLabelDimensions(reappeared, { scrollWidth: 90, clientWidth: 50 });
    observer.callback();
    await wrapper.vm.$nextTick();
    expect(reappeared.title).toBe('French');
    expect(observer.observe).toHaveBeenCalledWith(reappeared);

    wrapper.unmount();
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it('does not prevent label pointer or mouse events from bubbling', async () => {
    const wrapper = mount(TranslationWindowToolbar, { props: baseProps });
    const bubbled = vi.fn();
    wrapper.element.addEventListener('mousedown', bubbled);
    wrapper.element.addEventListener('pointerdown', bubbled);
    await wrapper.find('.ti-target-language-label').trigger('mousedown');
    await wrapper.find('.ti-target-language-label').trigger('pointerdown');
    expect(bubbled).toHaveBeenCalledTimes(2);
  });

  it('emits toolbar events exactly once', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      props: baseProps,
    });

    const providerSelector = wrapper.findComponent({ name: 'ProviderSelector' });
    providerSelector.vm.$emit('update:modelValue', 'deepl');
    providerSelector.vm.$emit('provider-change', 'deepl');
    expect(wrapper.emitted('provider-change')).toEqual([['deepl']]);

    await wrapper.find('.ti-action-btn[title="window_pin"]').trigger('click');
    expect(wrapper.emitted('toggle-pin')).toEqual([[]]);

    await wrapper.find('.ti-action-btn[title="window_copy_translation"]').trigger('click');
    expect(wrapper.emitted('copy')).toEqual([[]]);

    await wrapper.find('.tts-start').trigger('click');
    expect(wrapper.emitted('tts-started')).toEqual([[{ text: 'hello' }]]);

    await wrapper.find('.tts-stop').trigger('click');
    expect(wrapper.emitted('tts-stopped')).toEqual([[]]);

    await wrapper.find('.tts-error').trigger('click');
    expect(wrapper.emitted('tts-error')).toEqual([['boom']]);

    await wrapper.find('.tts-state').trigger('click');
    expect(wrapper.emitted('tts-state-changed')).toEqual([['playing']]);

    await wrapper.find('.ti-action-btn[title="window_show_original"]').trigger('click');
    expect(wrapper.emitted('toggle-original')).toEqual([[]]);

    await wrapper.find('.ti-action-btn[title="window_close"]').trigger('click');
    expect(wrapper.emitted('close')).toEqual([[]]);

    expect(wrapper.find('[data-testid="translation-window-toolbar-provider-selector"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="translation-window-history-previous"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="translation-window-history-next"]').exists()).toBe(false);
  });

  it('keeps provider dedupe state isolated between toolbar instances', () => {
    const first = mount(TranslationWindowToolbar, {
      props: baseProps,
    });
    const second = mount(TranslationWindowToolbar, {
      props: baseProps,
    });

    const firstSelector = first.findComponent({ name: 'ProviderSelector' });
    const secondSelector = second.findComponent({ name: 'ProviderSelector' });

    firstSelector.vm.$emit('update:modelValue', 'deepl');
    firstSelector.vm.$emit('provider-change', 'deepl');
    secondSelector.vm.$emit('update:modelValue', 'openai');
    secondSelector.vm.$emit('provider-change', 'openai');

    expect(first.emitted('provider-change')).toEqual([['deepl']]);
    expect(second.emitted('provider-change')).toEqual([['openai']]);
  });

  it('does not import the WindowsManager stack', () => {
    const source = readFileSync('src/components/shared/TranslationWindowToolbar.vue', 'utf8');

    expect(source).not.toContain('@/features/windows');
    expect(source).not.toContain('src/features/windows');
    expect(source).toMatch(/import ['"]\.\/TranslationWindowToolbar\.scss['"]/);
  });
});
