import browser from 'webextension-polyfill'
import { DEEPL_LANGUAGE_DISCOVERY_TIMEOUT_MS } from './DeepLLanguageDiscovery.js'

export const DEEPL_LANGUAGE_DISCOVERY_PORT = 'deepl-language-discovery'

/** Request catalog discovery from the background without sending credentials. */
export function fetchDeepLLanguageCatalogFromBackground({ signal, timeoutMs = DEEPL_LANGUAGE_DISCOVERY_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'))
      return
    }

    let port
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try { port?.disconnect() } catch { /* port may already be disconnected */ }
    }
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      cleanup()
      callback(value)
    }
    const onAbort = () => finish(reject, signal.reason || new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(() => finish(reject, new DOMException('Timed out', 'TimeoutError')), timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      port = browser.runtime.connect({ name: DEEPL_LANGUAGE_DISCOVERY_PORT })
      port.onMessage.addListener((message) => {
        if (message?.type !== 'result') return
        if (message.ok && Array.isArray(message.snapshot?.catalog)) finish(resolve, message.snapshot)
        else finish(reject, new Error('DeepL language discovery failed'))
      })
      port.onDisconnect.addListener(() => finish(reject, new Error('DeepL language discovery failed')))
    } catch {
      finish(reject, new Error('DeepL language discovery failed'))
    }
  })
}
