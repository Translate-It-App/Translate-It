import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import browser from 'webextension-polyfill'
import { fetchDeepLLanguageCatalogFromBackground } from './DeepLLanguageDiscoveryPort.js'

const portMocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  postMessage: vi.fn(),
  messageListeners: [],
  disconnectListeners: [],
}))

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      connect: vi.fn(() => ({
        onMessage: { addListener: listener => portMocks.messageListeners.push(listener) },
        onDisconnect: { addListener: listener => portMocks.disconnectListeners.push(listener) },
        disconnect: portMocks.disconnect,
        postMessage: portMocks.postMessage,
      })),
    },
  },
}))
vi.mock('./DeepLLanguageDiscovery.js', () => ({
  DEEPL_LANGUAGE_DISCOVERY_TIMEOUT_MS: 8000,
}))

describe('DeepL background discovery client', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    portMocks.postMessage.mockClear()
    portMocks.messageListeners.length = 0
    portMocks.disconnectListeners.length = 0
  })

  afterEach(() => vi.useRealTimers())

  it('times out and closes the port without sending a payload', async () => {
    const request = fetchDeepLLanguageCatalogFromBackground()
    const rejected = expect(request).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(8000)
    await rejected

    expect(browser.runtime.connect).toHaveBeenCalledWith({ name: 'deepl-language-discovery' })
    expect(portMocks.disconnect).toHaveBeenCalledOnce()
    expect(portMocks.postMessage).not.toHaveBeenCalled()
  })

  it('closes the port on abort without sending a payload', async () => {
    const controller = new AbortController()
    const request = fetchDeepLLanguageCatalogFromBackground({ signal: controller.signal })
    const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()

    await rejected
    expect(portMocks.disconnect).toHaveBeenCalledOnce()
    expect(portMocks.postMessage).not.toHaveBeenCalled()
  })
})
