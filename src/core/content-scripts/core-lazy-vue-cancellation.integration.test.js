import { afterEach, describe, expect, it, vi } from 'vitest';

const loaderMocks = vi.hoisted(() => {
  let resolveI18n;
  const getI18nUtils = vi.fn(() => new Promise(resolve => { resolveI18n = resolve; }));
  const app = { use: vi.fn(), mount: vi.fn(), unmount: vi.fn() };
  return {
    app,
    createApp: vi.fn(() => app),
    getI18nUtils,
    resolveI18n: () => resolveI18n({ i18nPlugin: { install() {} } }),
  };
});

vi.mock('vue', () => ({ createApp: loaderMocks.createApp }));
vi.mock('pinia', () => ({ createPinia: () => ({}) }));
vi.mock('@/apps/content/ContentApp.vue', () => ({ default: {} }));
vi.mock('@/apps/content/TextFieldIconApp.vue', () => ({ default: {} }));
vi.mock('@/shared/vue/vue-utils.js', () => ({ setupTrustedTypesCompatibility: vi.fn() }));
vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: { getI18nUtils: loaderMocks.getI18nUtils },
}));
vi.mock('@/assets/styles/content-app-global.scss?inline', () => ({ default: '' }));
vi.mock('./chunks/lazy-styles.js', () => ({ sharedStyles: {} }));
vi.mock('@/core/extensionContext.js', () => ({
  default: { isValidSync: vi.fn(() => true) },
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));

describe('Core and lazy Vue loader cancellation integration', () => {
  let cleanup;

  afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    document.getElementById('translate-it-host-main')?.remove();
    vi.clearAllMocks();
  });

  it('rejects an invalidated setup before mount and retries successfully', async () => {
    const [{ ContentScriptCore }, lazyVueApp] = await Promise.all([
      import('./ContentScriptCore.js'),
      import('./chunks/lazy-vue-app.js'),
    ]);
    cleanup = () => lazyVueApp.cleanupVueApp();
    const core = ContentScriptCore();
    const events = vi.fn();
    core.addEventListener('vue-loaded', events);

    const staleLoad = core.loadVueApp();
    await vi.waitFor(() => expect(loaderMocks.getI18nUtils).toHaveBeenCalledOnce());
    // Model cleanup's synchronous ownership reset while its deferred loader cleanup has not started.
    core._vueLoadGeneration += 1;
    core._vueLoadPromise = null;
    core.vueLoaded = false;
    loaderMocks.resolveI18n();

    await expect(staleLoad).resolves.toBe(false);
    expect(loaderMocks.app.mount).not.toHaveBeenCalled();
    expect(core.vueLoaded).toBe(false);
    expect(events).not.toHaveBeenCalled();

    loaderMocks.getI18nUtils.mockResolvedValue({ i18nPlugin: { install() {} } });
    await expect(core.loadVueApp()).resolves.toBe(true);
    expect(loaderMocks.app.mount).toHaveBeenCalledOnce();
    expect(core.vueLoaded).toBe(true);
    expect(events).toHaveBeenCalledOnce();

    await core.cleanupVueApp();
    cleanup = null;
  });
});
