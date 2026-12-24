// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 1);

const voice = (ShortName) => ({ ShortName, Locale: ShortName.slice(0, 5), Gender: 'Female' });
const storedVoices = [voice('en-US-AriaNeural')];
const remoteVoices = [voice('en-US-AriaNeural'), voice('en-US-NovaNeural')];

const respondWith = (body, init) => async () => new Response(JSON.stringify(body), init);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

describe('TTSVoiceService voice cache', () => {
  let ttsVoiceService;
  let stored;
  let fetchMock;

  const storeVoices = (data, age) => {
    stored = { TTS_VOICES_CACHE: { timestamp: NOW - age, data } };
  };

  beforeEach(async () => {
    vi.resetModules();
    ({ ttsVoiceService } = await import('./TTSVoiceService.js'));
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    stored = {};
    browser.storage.local.get.mockImplementation(async () => structuredClone(stored));
    browser.storage.local.set.mockImplementation(async (items) => { Object.assign(stored, items); });
    fetchMock = vi.fn(respondWith(remoteVoices));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    browser.storage.local.get.mockReset();
    browser.storage.local.set.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns a fresh list without a request', async () => {
    storeVoices(storedVoices, DAY - 1);

    expect(await ttsVoiceService.getVoices()).toEqual(storedVoices);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns an expired list at once and refreshes it in the background', async () => {
    const response = deferred();
    fetchMock.mockImplementation(() => response.promise);
    storeVoices(storedVoices, DAY);

    expect(await ttsVoiceService.getCachedVoices()).toMatchObject({ voices: storedVoices, isFresh: false });
    expect(await ttsVoiceService.getVoices()).toEqual(storedVoices);

    const refresh = ttsVoiceService.refreshVoices();
    response.resolve(await respondWith(remoteVoices)());
    await refresh;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stored.TTS_VOICES_CACHE).toEqual({ timestamp: NOW, data: remoteVoices });
  });

  it.each([
    ['nothing', undefined],
    ['an empty list', []],
    ['a malformed list', [{ ShortName: 'en-US-AriaNeural' }]],
  ])('waits for the network when %s is stored', async (_label, data) => {
    if (data) storeVoices(data, 0);

    expect(await ttsVoiceService.getVoices()).toEqual(remoteVoices);
  });

  it('requests a new list on demand and stores it with the time of the request', async () => {
    storeVoices(storedVoices, 1);
    fetchMock.mockImplementation(async () => {
      vi.setSystemTime(NOW + 5);
      return respondWith(remoteVoices)();
    });

    expect(await ttsVoiceService.refreshVoices()).toEqual(remoteVoices);
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ cache: 'no-store' }));
    expect(stored.TTS_VOICES_CACHE).toEqual({ timestamp: NOW, data: remoteVoices });
  });

  it('shares one request between simultaneous refreshes', async () => {
    const results = await Promise.all([
      ttsVoiceService.refreshVoices(),
      ttsVoiceService.refreshVoices(),
      ttsVoiceService.getVoices(),
    ]);

    expect(results).toEqual([remoteVoices, remoteVoices, remoteVoices]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await ttsVoiceService.refreshVoices();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a network error', async () => { throw new TypeError('Failed to fetch'); }],
    ['an HTTP error', respondWith(remoteVoices, { status: 503 })],
    ['invalid JSON', async () => new Response('<html>')],
    ['an empty list', respondWith([])],
    ['an object', respondWith({ error: 'unavailable' })],
    ['a missing entry', respondWith([...remoteVoices, null])],
    ['a voice without a locale', respondWith([...remoteVoices, { ShortName: 'en-US-NovaNeural' }])],
    ['a voice without a short name', respondWith([...remoteVoices, { Locale: 'en-US' }])],
    ['a voice with an unreadable name', respondWith([{ ...remoteVoices[0], FriendlyName: {} }])],
    ['a voice with an unreadable local name', respondWith([{ ...remoteVoices[0], LocalName: 1 }])],
  ])('keeps the stored list after %s', async (_label, respond) => {
    storeVoices(storedVoices, DAY);
    const before = structuredClone(stored);
    fetchMock.mockImplementation(respond);

    expect(await ttsVoiceService.refreshVoices()).toEqual([]);
    expect(await ttsVoiceService.getVoices()).toEqual(storedVoices);
    expect(stored).toEqual(before);
  });

  it.each([
    ['an expired list', storedVoices],
    ['nothing', []],
  ])('waits after a failed refresh before it asks again by itself with %s stored', async (_label, voices) => {
    if (voices.length > 0) storeVoices(voices, DAY);
    fetchMock.mockImplementationOnce(respondWith([]));
    await ttsVoiceService.refreshVoices();

    vi.setSystemTime(NOW + 5 * MINUTE - 1);
    expect(await ttsVoiceService.getVoices()).toEqual(voices);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + 5 * MINUTE);
    await ttsVoiceService.getVoices();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replace a newer list from another context with an older response', async () => {
    const response = deferred();
    fetchMock.mockImplementation(() => response.promise);
    const refresh = ttsVoiceService.refreshVoices();

    vi.setSystemTime(NOW + 2);
    storeVoices(storedVoices, -1);
    response.resolve(await respondWith(remoteVoices)());

    expect(await refresh).toEqual(storedVoices);
    expect(stored.TTS_VOICES_CACHE).toEqual({ timestamp: NOW + 1, data: storedVoices });
  });

  it('replaces a list that was stored before the clock was set back', async () => {
    storeVoices(storedVoices, -DAY);

    expect(await ttsVoiceService.getCachedVoices()).toMatchObject({ voices: storedVoices, isFresh: false });
    await ttsVoiceService.refreshVoices();
    expect(stored.TTS_VOICES_CACHE).toEqual({ timestamp: NOW, data: remoteVoices });
  });

  it('gives up on a request that never answers', async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    fetchMock.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
    }));

    const refresh = ttsVoiceService.refreshVoices();
    timeout.abort();

    expect(await refresh).toEqual([]);
    expect(await ttsVoiceService.refreshVoices()).toEqual(remoteVoices);
  });
});
