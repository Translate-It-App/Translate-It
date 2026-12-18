import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/text-field-interaction/components/TextFieldIcon.vue', async () => {
  const { h } = await import('vue');
  return {
    default: {
      props: ['id'],
      setup: props => () => h('button', { 'data-test-icon': props.id }),
    },
  };
});

vi.mock('@/shared/vue/vue-utils.js', () => ({
  setupTrustedTypesCompatibility: vi.fn(),
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getI18nUtils: vi.fn().mockResolvedValue({ i18nPlugin: { install() {} } }),
  },
}));

vi.mock('@/assets/styles/content-app-global.scss?inline', () => ({ default: '' }));
vi.mock('./lazy-styles.js', () => ({ sharedStyles: {} }));
vi.mock('@/core/extensionContext.js', () => ({
  default: { isValidSync: vi.fn().mockReturnValue(true) },
}));

describe('iframe Text Field Icon UI readiness integration', () => {
  let cleanupVueApp;
  let parentFrame;
  let nestedFrame;
  let originalGlobals;

  afterEach(() => {
    cleanupVueApp?.();
    cleanupVueApp = null;
    if (originalGlobals) {
      vi.stubGlobal('window', originalGlobals.window);
      vi.stubGlobal('document', originalGlobals.document);
      vi.stubGlobal('CustomEvent', originalGlobals.CustomEvent);
      vi.stubGlobal('MutationObserver', originalGlobals.MutationObserver);
      vi.stubGlobal('requestAnimationFrame', originalGlobals.requestAnimationFrame);
      vi.stubGlobal('cancelAnimationFrame', originalGlobals.cancelAnimationFrame);
    }
    parentFrame?.remove();
    parentFrame = null;
    nestedFrame = null;
    originalGlobals = null;
    vi.unstubAllGlobals();
  });

  it('captures the first icon in a nested frame and ignores its child frame', async () => {
    originalGlobals = {
      window,
      document,
      CustomEvent,
      MutationObserver,
      requestAnimationFrame,
      cancelAnimationFrame,
    };
    parentFrame = document.body.appendChild(document.createElement('iframe'));
    const parentDocument = parentFrame.contentDocument;
    nestedFrame = parentDocument.body.appendChild(parentDocument.createElement('iframe'));
    const nestedWindow = nestedFrame.contentWindow;
    const nestedDocument = nestedFrame.contentDocument;
    const childFrame = nestedDocument.body.appendChild(nestedDocument.createElement('iframe'));
    const childDocument = childFrame.contentDocument;

    vi.stubGlobal('window', nestedWindow);
    vi.stubGlobal('document', nestedDocument);
    vi.stubGlobal('CustomEvent', nestedWindow.CustomEvent);
    vi.stubGlobal('MutationObserver', nestedWindow.MutationObserver);
    vi.stubGlobal('requestAnimationFrame', nestedWindow.requestAnimationFrame.bind(nestedWindow));
    vi.stubGlobal('cancelAnimationFrame', nestedWindow.cancelAnimationFrame.bind(nestedWindow));

    const [{ IFrameContentScriptCore }, { pageEventBus }, lazyVueApp] = await Promise.all([
      import('../IFrameContentScriptCore.js'),
      import('@/core/PageEventBus.js'),
      import('./lazy-vue-app.js'),
    ]);
    expect(pageEventBus.ownerDocument).toBe(nestedDocument);
    cleanupVueApp = lazyVueApp.cleanupVueApp;
    const core = IFrameContentScriptCore();
    expect(await core.ensureTextFieldIconUI()).toBe(true);

    const target = nestedDocument.body.appendChild(nestedDocument.createElement('textarea'));
    const nestedTarget = childDocument.body.appendChild(childDocument.createElement('textarea'));
    pageEventBus.emit('add-field-icon', {
      id: 'first-nested-frame-icon',
      targetElement: target,
      position: { top: 10, left: 20 },
    });
    pageEventBus.emit('add-field-icon', {
      id: 'child-frame-icon',
      targetElement: nestedTarget,
      position: { top: 30, left: 40 },
    });
    await (await import('vue')).nextTick();

    const host = nestedDocument.getElementById('translate-it-host-iframe');
    expect(host).not.toBeNull();
    expect(host.shadowRoot.querySelector('[data-test-icon="first-nested-frame-icon"]')).not.toBeNull();
    expect(host.shadowRoot.querySelector('[data-test-icon="child-frame-icon"]')).toBeNull();
    expect(host.shadowRoot.querySelectorAll('[data-test-icon]')).toHaveLength(1);
  });
});
