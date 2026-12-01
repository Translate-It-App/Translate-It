import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getI18nUtils: vi.fn(),
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: { getI18nUtils: mocks.getI18nUtils },
}));

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('useLanguages concurrent loading', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.getI18nUtils.mockReset();
  });

  it('hydrates every waiting consumer after the shared request succeeds', async () => {
    const request = deferred();
    const languages = [{ code: 'en', name: 'English' }];
    mocks.getI18nUtils.mockResolvedValue({
      getFullLanguageList: () => request.promise,
    });

    const { useLanguages } = await import('./useLanguages.js');
    const first = useLanguages();
    const second = useLanguages();
    const firstLoad = first.loadLanguages();
    const secondLoad = second.loadLanguages();

    request.resolve(languages);
    await Promise.all([firstLoad, secondLoad]);

    expect(first.isLoaded.value).toBe(true);
    expect(second.isLoaded.value).toBe(true);
    expect(first.allLanguages.value).toEqual(languages);
    expect(second.allLanguages.value).toEqual(languages);
    expect(mocks.getI18nUtils).toHaveBeenCalledTimes(1);
  });

  it('publishes the existing empty-list error fallback to waiting and later consumers', async () => {
    const request = deferred();
    mocks.getI18nUtils.mockResolvedValue({
      getFullLanguageList: () => request.promise,
    });

    const { useLanguages } = await import('./useLanguages.js');
    const first = useLanguages();
    const waiting = useLanguages();
    const firstLoad = first.loadLanguages();
    const waitingLoad = waiting.loadLanguages();

    request.reject(new Error('language request failed'));
    await Promise.all([firstLoad, waitingLoad]);

    const later = useLanguages();
    await later.loadLanguages();
    for (const consumer of [first, waiting, later]) {
      expect(consumer.isLoaded.value).toBe(true);
      expect(consumer.allLanguages.value).toEqual([]);
    }
    expect(mocks.getI18nUtils).toHaveBeenCalledTimes(1);
  });
});
