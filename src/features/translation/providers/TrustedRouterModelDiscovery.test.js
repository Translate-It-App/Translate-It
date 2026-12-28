import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearTrustedRouterModelCache,
  fetchTrustedRouterModels,
  getCachedTrustedRouterModels,
  normalizeTrustedRouterModels,
} from './TrustedRouterModelDiscovery.js'

vi.mock('@/shared/proxy/ProxyManager.js', () => ({ proxyManager: { fetch: vi.fn() } }))
vi.mock('@/shared/proxy/ProxySettings.js', () => ({ resolveProxyConfig: vi.fn().mockResolvedValue({}) }))

const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data })

describe('TrustedRouter model discovery', () => {
  afterEach(() => {
    clearTrustedRouterModelCache()
    vi.useRealTimers()
  })

  it('normalizes catalog names, ids and finite string pricing defensively', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response({ data: [
      { id: ' vendor/model ', name: ' Vendor Model ', pricing: { prompt: '0.0000025', completion: 'NaN' } },
      { id: 'vendor/model', name: 'Duplicate' },
      { id: 'free/model', name: '', pricing: { prompt: 'Infinity', completion: '0' } },
      { id: 'sentinel/model', pricing: { prompt: '-1', completion: '-0.25' } },
      { id: 'variable/model', pricing: { prompt: '-1', completion: 'invalid', prompt_max: '0.000001' } },
      { id: 'tiered/model', pricing: { prompt: '0.000001', completion: '0.000002', tiers: [{ max_prompt_tokens: 100000 }] } },
      { id: 'missing/model', pricing: { prompt: null, completion: '' } },
      { name: 'No ID' },
    ] }))
    const models = await fetchTrustedRouterModels({ fetchFn })
    expect(models).toEqual([
      { value: 'vendor/model', name: 'Vendor Model', pricing: { prompt: 0.0000025, completion: null } },
      { value: 'free/model', name: 'free/model', pricing: { prompt: null, completion: 0 } },
      { value: 'sentinel/model', name: 'sentinel/model', pricing: null },
      { value: 'variable/model', name: 'variable/model', pricing: { prompt: null, completion: null, variable: true } },
      { value: 'tiered/model', name: 'tiered/model', pricing: { prompt: 0.000001, completion: 0.000002, variable: true } },
      { value: 'missing/model', name: 'missing/model', pricing: null },
    ])
    expect(fetchFn).toHaveBeenCalledWith('https://api.trustedrouter.com/v1/models?output_modalities=text&view=compact', expect.objectContaining({
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Title': 'Translate-It Extension' },
      signal: expect.any(AbortSignal),
    }))
  })

  it('normalizes invalid inputs to an empty list', () => {
    expect(normalizeTrustedRouterModels(null)).toEqual([])
    expect(normalizeTrustedRouterModels({ data: 'not-list' })).toEqual([])
    expect(normalizeTrustedRouterModels({ data: [] })).toEqual([])
  })

  it.each([null, {}, { data: 'bad' }, { data: [{ name: 'missing id' }] }])(
    'rejects malformed payload %j and does not cache it', async payload => {
      await expect(fetchTrustedRouterModels({
        fetchFn: vi.fn().mockResolvedValue(response(payload)),
      })).rejects.toThrow('Invalid TrustedRouter model list response')
      expect(getCachedTrustedRouterModels()).toBeNull()
    }
  )

  it('never sends an API key, even when a caller passes one, and caches valid empty catalogs', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response({ data: [] }))
    await expect(fetchTrustedRouterModels({ apiKey: 'secret-key', fetchFn })).resolves.toEqual([])
    expect(fetchFn.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
    expect(JSON.stringify(fetchFn.mock.calls)).not.toContain('secret-key')
    expect(getCachedTrustedRouterModels()).toEqual([])
  })

  it('caches the catalog for five minutes and expires entries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'))
    await fetchTrustedRouterModels({
      fetchFn: vi.fn().mockResolvedValue(response({ data: [{ id: 'one/model' }] })),
    })
    expect(getCachedTrustedRouterModels()).toEqual([
      { value: 'one/model', name: 'one/model', pricing: null },
    ])
    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(getCachedTrustedRouterModels()).toBeNull()
  })

  it('returns defensive cached pricing clones, including variable-pricing metadata', async () => {
    await fetchTrustedRouterModels({
      fetchFn: vi.fn().mockResolvedValue(response({ data: [{
        id: 'variable/model',
        pricing: { prompt: '0', completion: '0.000001', completion_max: '0.000004' },
      }] })),
    })
    const cached = getCachedTrustedRouterModels()
    expect(cached[0].pricing).toEqual({ prompt: 0, completion: 0.000001, variable: true })
    cached[0].pricing.prompt = 42
    cached[0].pricing.variable = false
    expect(getCachedTrustedRouterModels()[0].pricing).toEqual({
      prompt: 0, completion: 0.000001, variable: true,
    })
  })

  it('rejects HTTP failures, times out, and propagates aborts', async () => {
    await expect(fetchTrustedRouterModels({
      fetchFn: vi.fn().mockResolvedValue(response({}, false, 401)),
    })).rejects.toThrow('401')
    const waitsForAbort = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    await expect(fetchTrustedRouterModels({ fetchFn: waitsForAbort, timeoutMs: 5 }))
      .rejects.toMatchObject({ name: 'TimeoutError' })

    const controller = new AbortController()
    const aborted = fetchTrustedRouterModels({ fetchFn: waitsForAbort, signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toBeDefined()
    expect(waitsForAbort.mock.calls.every(call => call[0] === 'https://api.trustedrouter.com/v1/models?output_modalities=text&view=compact')).toBe(true)
  })

  it('does not cache a transport response that resolves after abort', async () => {
    let resolveTransport
    const fetchFn = vi.fn(() => new Promise(resolve => { resolveTransport = resolve }))
    const controller = new AbortController()
    const pending = fetchTrustedRouterModels({ fetchFn, signal: controller.signal })
    controller.abort()
    resolveTransport(response({ data: [{ id: 'late/model' }] }))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(getCachedTrustedRouterModels()).toBeNull()
  })

  it('does not cache JSON that resolves after abort', async () => {
    let resolveJson
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: () => new Promise(resolve => { resolveJson = resolve }),
    })
    const controller = new AbortController()
    const pending = fetchTrustedRouterModels({ fetchFn, signal: controller.signal })
    await vi.waitFor(() => expect(resolveJson).toBeTypeOf('function'))
    controller.abort()
    resolveJson({ data: [{ id: 'late/model' }] })
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(getCachedTrustedRouterModels()).toBeNull()
  })

  it('normalizes catalogs past the former limit including late entries', () => {
    const data = { data: Array.from({ length: 600 }, (_, index) => ({ id: `model/${index}` })) }
    const models = normalizeTrustedRouterModels(data)
    expect(models).toHaveLength(600)
    expect(models.at(-1).value).toBe('model/599')
  })
})
