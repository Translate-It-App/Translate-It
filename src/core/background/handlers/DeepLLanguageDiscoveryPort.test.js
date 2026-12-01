import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerDeepLLanguageDiscoveryPort } from './DeepLLanguageDiscoveryPort.js'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  discover: vi.fn(),
}))

vi.mock('@/shared/storage/core/StorageCore.js', () => ({ storageManager: { get: mocks.get } }))
vi.mock('@/shared/proxy/ProxySettings.js', () => ({
  PROXY_SETTING_KEYS: ['PROXY_ENABLED', 'PROXY_PASSWORD'],
}))
vi.mock('@/features/translation/providers/DeepLLanguageDiscovery.js', () => ({
  fetchDeepLLanguageCatalogWithKeyFailover: mocks.discover,
}))

function createPort(sender) {
  const listeners = { disconnect: [], message: [] }
  return {
    name: 'deepl-language-discovery',
    sender,
    onDisconnect: { addListener: (fn) => listeners.disconnect.push(fn) },
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    disconnect: vi.fn(() => listeners.disconnect.forEach(fn => fn())),
    postMessage: vi.fn(),
    disconnectListeners: listeners.disconnect,
  }
}

function register(port) {
  const runtime = {
    id: 'extension-id',
    onConnect: { addListener: vi.fn(fn => fn(port)) },
  }
  registerDeepLLanguageDiscoveryPort(runtime)
}

describe('DeepL discovery port', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.get.mockResolvedValue({
      DEEPL_API_KEY: 'secret-key',
      DEEPL_API_TIER: 'pro',
      PROXY_ENABLED: true,
      PROXY_PASSWORD: 'proxy-secret',
    })
    mocks.discover.mockResolvedValue({
      catalog: [{ lang: 'en' }],
      fetchedAt: 123,
      identity: 'pro:fingerprint',
      apiKey: 'secret-key',
    })
  })

  it('rejects non-content senders before reading settings', () => {
    const port = createPort({ id: 'other-id', tab: { id: 1 } })
    register(port)
    expect(port.disconnect).toHaveBeenCalledOnce()
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it('uses saved settings and returns only the minimal catalog snapshot', async () => {
    const port = createPort({ id: 'extension-id', tab: { id: 1 } })
    register(port)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(mocks.get).toHaveBeenCalledWith([
      'DEEPL_API_KEY', 'DEEPL_API_TIER', 'PROXY_ENABLED', 'PROXY_PASSWORD',
    ], false)
    expect(mocks.discover).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: 'secret-key',
      apiTier: 'pro',
      proxySettings: expect.objectContaining({ PROXY_PASSWORD: 'proxy-secret' }),
      signal: expect.any(AbortSignal),
    }))
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'result',
      ok: true,
      snapshot: { catalog: [{ lang: 'en' }], fetchedAt: 123, identity: 'pro:fingerprint' },
    })
  })

  it('aborts discovery when the requesting port disconnects', async () => {
    const port = createPort({ id: 'extension-id', tab: { id: 1 } })
    mocks.discover.mockImplementation(({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    }))
    register(port)
    await vi.waitFor(() => expect(mocks.discover).toHaveBeenCalledOnce())
    const { signal } = mocks.discover.mock.calls[0][0]
    port.disconnectListeners.forEach(listener => listener())
    expect(signal.aborted).toBe(true)
    await Promise.resolve()
    expect(port.postMessage).not.toHaveBeenCalled()
  })

  it('does not retry a response when sending races with disconnect', async () => {
    const port = createPort({ id: 'extension-id', tab: { id: 1 } })
    port.postMessage.mockImplementation(() => { throw new Error('port closed') })
    register(port)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
  })

  it('returns only a fixed failure code when discovery fails', async () => {
    mocks.discover.mockRejectedValue(new Error('secret-bearing internal error'))
    const port = createPort({ id: 'extension-id', tab: { id: 1 } })
    register(port)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'result',
      ok: false,
      code: 'discovery-failed',
    })
    expect(JSON.stringify(port.postMessage.mock.calls)).not.toContain('secret-bearing')
  })
})
