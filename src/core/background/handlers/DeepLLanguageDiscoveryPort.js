import { storageManager } from '@/shared/storage/core/StorageCore.js'
import { PROXY_SETTING_KEYS } from '@/shared/proxy/ProxySettings.js'
import { fetchDeepLLanguageCatalogWithKeyFailover } from '@/features/translation/providers/DeepLLanguageDiscovery.js'
import { DEEPL_LANGUAGE_DISCOVERY_PORT } from '@/features/translation/providers/DeepLLanguageDiscoveryPort.js'

const DISCOVERY_SETTING_KEYS = ['DEEPL_API_KEY', 'DEEPL_API_TIER', ...PROXY_SETTING_KEYS]

/** Register the narrowly scoped content-script catalog request port. */
export function registerDeepLLanguageDiscoveryPort(runtime) {
  runtime.onConnect.addListener((port) => {
    if (port.name !== DEEPL_LANGUAGE_DISCOVERY_PORT) return
    const sender = port.sender
    if (sender?.id !== runtime.id || !Number.isInteger(sender?.tab?.id)) {
      try { port.disconnect() } catch { /* already disconnected */ }
      return
    }

    const controller = new AbortController()
    let disconnected = false
    port.onDisconnect.addListener(() => {
      disconnected = true
      controller.abort()
    })

    void (async () => {
      let response
      try {
        const settings = await storageManager.get(DISCOVERY_SETTING_KEYS, false)
        if (disconnected) return
        const snapshot = await fetchDeepLLanguageCatalogWithKeyFailover({
          apiKey: settings?.DEEPL_API_KEY || '',
          apiTier: settings?.DEEPL_API_TIER,
          proxySettings: settings,
          signal: controller.signal,
        })
        response = {
          type: 'result',
          ok: true,
          snapshot: {
            catalog: snapshot.catalog,
            fetchedAt: snapshot.fetchedAt,
            identity: snapshot.identity,
          },
        }
      } catch {
        response = { type: 'result', ok: false, code: 'discovery-failed' }
      }
      if (!disconnected) {
        try {
          port.postMessage(response)
        } catch {
          // The peer may have closed before onDisconnect reaches this listener.
        }
      }
    })()
  })
}
