import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearAiapiNetworkModelCache,
  fetchAiapiNetworkModels,
  getCachedAiapiNetworkModels,
  MissingAiapiNetworkKeyError,
  normalizeAiapiNetworkModels,
} from './AiapiNetworkModelDiscovery.js'

vi.mock('@/shared/proxy/ProxyManager.js', () => ({ proxyManager: { fetch: vi.fn() } }))
vi.mock('@/shared/proxy/ProxySettings.js', () => ({ resolveProxyConfig: vi.fn().mockResolvedValue({}) }))

const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data })

describe('AI API (aiapi.network) model discovery', () => {
  afterEach(() => {
    clearAiapiNetworkModelCache()
    vi.useRealTimers()
  })

  it('normalizes, trims, and deduplicates model IDs with safe names and no pricing', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response({ data: [
      { id: ' provider/model ', name: ' Friendly Name ', pricing: [{ prompt: '0.01', completion: '0.02' }] },
      { id: 'provider/model', name: 'Duplicate Name' },
      { id: 'display/model', name: 'Display Name', pricing: { prompt: '0' } },
      { id: 'fallback/model', name: { unsafe: 'object' } },
      { id: 'missing/name-only', name: ' ', pricing: [] },
      { name: 'No ID' },
    ] }))
    await expect(fetchAiapiNetworkModels({ apiKey: 'single-key', fetchFn })).resolves.toEqual([
      { value: 'provider/model', name: 'Friendly Name' },
      { value: 'display/model', name: 'Display Name' },
      { value: 'fallback/model', name: 'fallback/model' },
      { value: 'missing/name-only', name: 'missing/name-only' },
    ])
    expect(fetchFn).toHaveBeenCalledWith('https://api.aiapi.network/v1/models', expect.objectContaining({
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: 'Bearer single-key' },
      signal: expect.any(AbortSignal),
    }))
    expect(fetchFn.mock.calls[0][1].headers.Authorization).not.toContain('\n')
    expect(normalizeAiapiNetworkModels({ data: [{ id: 'x', pricing: [{ prompt: '999' }] }] })).toEqual([
      { value: 'x', name: 'x' },
    ])
  })

  it('sends nothing without a key', async () => {
    for (const apiKey of ['', ' \n\t\n ', null]) {
      const fetchFn = vi.fn()
      await expect(fetchAiapiNetworkModels({ apiKey, fetchFn })).rejects.toBeInstanceOf(MissingAiapiNetworkKeyError)
      expect(fetchFn).not.toHaveBeenCalled()
    }
  })

  it('keeps text models and drops the other kinds', () => {
    expect(normalizeAiapiNetworkModels({ data: [
      { id: 'text-model', type: 'text' },
      { id: 'image-model', type: 'image' },
      { id: 'embedding-model', type: 'embeddings' },
      { id: 'untyped-model' },
      { id: 'null-type-model', type: null },
    ] }).map(model => model.value)).toEqual(['text-model', 'untyped-model', 'null-type-model'])
  })

  it('uses the first parsed key but isolates cache entries by the full configured string', async () => {
    const configuredKey = ' first-key \n\n second-key\n'
    const fetchFn = vi.fn().mockResolvedValue(response({ data: [{ id: 'catalog/model' }] }))
    await fetchAiapiNetworkModels({ apiKey: configuredKey, fetchFn })
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe('Bearer first-key')
    expect(getCachedAiapiNetworkModels(configuredKey)).toEqual([{ value: 'catalog/model', name: 'catalog/model' }])
    expect(getCachedAiapiNetworkModels('first-key\n\n second-key')).toBeNull()
  })

  it('caches an empty catalog, separates credentials, and expires entries after five minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    await fetchAiapiNetworkModels({ apiKey: 'cache-key', fetchFn: vi.fn().mockResolvedValue(response({ data: [] })) })
    expect(getCachedAiapiNetworkModels('cache-key')).toEqual([])
    expect(getCachedAiapiNetworkModels('other-key')).toBeNull()
    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(getCachedAiapiNetworkModels('cache-key')).toBeNull()
  })

  it.each([null, {}, { data: 'not-an-array' }, { data: [{ name: 'No valid ID' }] }])(
    'rejects malformed payload %j without caching', async payload => {
      await expect(fetchAiapiNetworkModels({
        apiKey: 'malformed-key',
        fetchFn: vi.fn().mockResolvedValue(response(payload)),
      })).rejects.toThrow('Invalid AI API model list response')
      expect(getCachedAiapiNetworkModels('malformed-key')).toBeNull()
    }
  )

  it('rejects HTTP failures and timeout', async () => {
    await expect(fetchAiapiNetworkModels({
      apiKey: 'private-key',
      fetchFn: vi.fn().mockResolvedValue(response({}, false, 503)),
    })).rejects.toThrow('503')
    const waitsForAbort = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    await expect(fetchAiapiNetworkModels({ apiKey: 'private-key', fetchFn: waitsForAbort, timeoutMs: 5 }))
      .rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('does not cache a transport response that resolves after abort', async () => {
    let resolveTransport
    const fetchFn = vi.fn(() => new Promise(resolve => { resolveTransport = resolve }))
    const controller = new AbortController()
    const pending = fetchAiapiNetworkModels({ apiKey: 'late-transport-key', fetchFn, signal: controller.signal })
    controller.abort()
    resolveTransport(response({ data: [{ id: 'late/model' }] }))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(getCachedAiapiNetworkModels('late-transport-key')).toBeNull()
  })

  it('does not cache JSON that resolves after abort', async () => {
    let resolveJson
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: () => new Promise(resolve => { resolveJson = resolve }),
    })
    const controller = new AbortController()
    const pending = fetchAiapiNetworkModels({ apiKey: 'late-json-key', fetchFn, signal: controller.signal })
    await vi.waitFor(() => expect(resolveJson).toBeTypeOf('function'))
    controller.abort()
    resolveJson({ data: [{ id: 'late/model' }] })
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(getCachedAiapiNetworkModels('late-json-key')).toBeNull()
  })

  it('normalizes all 600 catalog entries without a truncation limit', () => {
    const models = normalizeAiapiNetworkModels({ data: Array.from({ length: 600 }, (_, index) => ({ id: `model/${index}` })) })
    expect(models).toHaveLength(600)
    expect(models.at(-1)).toEqual({ value: 'model/599', name: 'model/599' })
  })
})
