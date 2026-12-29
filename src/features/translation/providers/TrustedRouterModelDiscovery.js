import { proxyManager } from '@/shared/proxy/ProxyManager.js'
import { resolveProxyConfig } from '@/shared/proxy/ProxySettings.js'
import { createDiscoveryRequestSignal, getCachedEntry, throwIfAborted } from './modelDiscoveryUtils.js'

// Text models only, in the compact form: the full catalog also lists image, audio and
// video models and is several times larger, which is too much for the discovery timeout.
const TRUSTEDROUTER_MODELS_URL = 'https://api.trustedrouter.com/v1/models?output_modalities=text&view=compact'
const CACHE_KEY = 'public'
const modelCache = new Map()

function finitePrice(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

// Routing models publish a price range, and some models charge more for long prompts.
function hasVariablePricing(pricing) {
  return pricing?.prompt_max !== undefined
    || pricing?.completion_max !== undefined
    || (Array.isArray(pricing?.tiers) && pricing.tiers.length > 0)
}

export function normalizeTrustedRouterModels(data) {
  if (!Array.isArray(data?.data)) return []
  const models = []
  const seen = new Set()
  for (const item of data.data) {
    const value = typeof item?.id === 'string' ? item.id.trim() : ''
    if (!value || seen.has(value)) continue
    seen.add(value)
    const prompt = finitePrice(item?.pricing?.prompt)
    const completion = finitePrice(item?.pricing?.completion)
    const variable = hasVariablePricing(item?.pricing)
    models.push({
      value,
      name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : value,
      pricing: prompt !== null || completion !== null || variable ? { prompt, completion, ...(variable ? { variable: true } : {}) } : null,
    })
  }
  return models
}

function isValidTrustedRouterModelsPayload(data) {
  return data !== null
    && typeof data === 'object'
    && !Array.isArray(data)
    && Array.isArray(data.data)
    && (data.data.length === 0 || data.data.some(item => typeof item?.id === 'string' && item.id.trim()))
}

export function getCachedTrustedRouterModels(now = Date.now()) {
  return getCachedEntry(modelCache, CACHE_KEY, models => models.map(model => ({ ...model, pricing: model.pricing && { ...model.pricing } })), now)
}

export function clearTrustedRouterModelCache() {
  modelCache.clear()
}

/** Load the public TrustedRouter catalog. It needs no API key, so none is sent. */
export async function fetchTrustedRouterModels({
  fetchFn,
  timeoutMs = 8000,
  signal,
} = {}) {
  const { signal: requestSignal, cleanup } = createDiscoveryRequestSignal(signal, timeoutMs)
  try {
    const options = {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Title': 'Translate-It Extension' },
      signal: requestSignal,
    }
    const response = fetchFn
      ? await fetchFn(TRUSTEDROUTER_MODELS_URL, options)
      : await (async () => {
        const proxyConfig = await resolveProxyConfig()
        return proxyManager.fetch(TRUSTEDROUTER_MODELS_URL, options, proxyConfig)
      })()
    throwIfAborted(requestSignal)
    if (!response.ok) throw new Error(`TrustedRouter model discovery failed (${response.status})`)
    const data = await response.json()
    throwIfAborted(requestSignal)
    if (!isValidTrustedRouterModelsPayload(data)) throw new TypeError('Invalid TrustedRouter model list response')
    const models = normalizeTrustedRouterModels(data)
    modelCache.set(CACHE_KEY, { models, fetchedAt: Date.now() })
    return models
  } finally {
    cleanup()
  }
}
