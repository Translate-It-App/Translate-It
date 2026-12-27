/**
 * TTS Voice Service - Manages dynamic voice lists from Microsoft Edge
 * Keeps the last usable list in storage.local and refreshes it after 24 hours.
 */
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { PROVIDER_CONFIGS } from '@/features/tts/constants/ttsProviders.js';
import { TTS_ENGINES } from '@/shared/constants/tts.js';
import { getActiveEnvironment, ENVIRONMENTS } from '@/core/contextCore.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { sendMessage } from '@/shared/messaging/core/UnifiedMessaging.js';

const logger = getScopedLogger(LOG_COMPONENTS.TTS, 'TTSVoiceService');

const isOptionalText = (value) => value == null || typeof value === 'string';

// Checks the fields the extension reads, so that a malformed list is never cached or used
const isVoiceList = (list) => Array.isArray(list) && list.length > 0 && list.every(voice =>
  typeof voice?.Locale === 'string' && typeof voice.ShortName === 'string' &&
  isOptionalText(voice.FriendlyName) && isOptionalText(voice.LocalName)
);

// The age is negative if the clock was set back after the timestamp
const isWithin = (timestamp, period) => {
  const age = Date.now() - timestamp;
  return age >= 0 && age < period;
};

class TTSVoiceService {
  constructor() {
    this.storageKey = 'TTS_VOICES_CACHE';
    this.cacheTTL = 24 * 60 * 60 * 1000; // 24 hours
    this.requestTimeout = 15 * 1000; // 15 seconds
    this.retryDelay = 5 * 60 * 1000; // 5 minutes
    this._refreshPromise = null;
    this._failedAt = 0;
  }

  /**
   * Get the best neural voice for a language
   * @param {string} langCode - ISO language code (e.g., 'fa' or 'zh-hk')
   * @returns {Promise<string|null>} - Voice name (e.g., 'fa-IR-DilaraNeural')
   */
  async getBestVoice(langCode) {
    if (!langCode) return null;
    const voices = await this.getVoices();
    const normalizedTarget = langCode.toLowerCase();
    const baseLang = normalizedTarget.split('-')[0];

    if (!voices || voices.length === 0) {
      return PROVIDER_CONFIGS[TTS_ENGINES.EDGE].voices[normalizedTarget] || 
             PROVIDER_CONFIGS[TTS_ENGINES.EDGE].voices[baseLang] || null;
    }

    // 1. Try exact locale match first (e.g. 'zh-hk')
    const exactMatch = voices.find(v => v.Locale.toLowerCase() === normalizedTarget && v.ShortName.includes('Neural'));
    if (exactMatch) return exactMatch.ShortName;

    // 2. Filter voices for the requested language family
    const langVoices = voices.filter(v => {
      const locale = v.Locale.toLowerCase();
      return locale === baseLang || locale.startsWith(`${baseLang}-`);
    });

    if (langVoices.length === 0) return null;

    // 3. Try to find the preferred dialect for this family (e.g. en-US)
    const dialectPriorities = {
      'en': 'en-us',
      'ar': 'ar-sa',
      'zh': 'zh-cn',
      'es': 'es-es',
      'pt': 'pt-br'
    };

    const preferredLocale = dialectPriorities[baseLang];
    if (preferredLocale) {
      const dialectMatch = langVoices.find(v => v.Locale.toLowerCase() === preferredLocale && v.ShortName.includes('Neural'));
      if (dialectMatch) return dialectMatch.ShortName;
    }

    // 4. Fallback to any Neural voice in the same language family
    const anyNeural = langVoices.find(v => v.ShortName.includes('Neural'));
    if (anyNeural) return anyNeural.ShortName;

    // 5. Last resort: return the first available voice
    return langVoices[0].ShortName;
  }

  /**
   * Get cached voices and refresh them in the background once they expire.
   * Waits for the network only when nothing usable is cached.
   * After a failed refresh it does not ask again until the retry delay is over.
   */
  async getVoices() {
    const { voices, isFresh } = await this.getCachedVoices();
    if (isFresh || isWithin(this._failedAt, this.retryDelay)) return voices;

    const refresh = this.refreshVoices();
    return voices.length > 0 ? voices : await refresh;
  }

  /**
   * Refresh voices from Microsoft, whatever the age of the cache.
   * Non-background contexts delegate to the background service worker so
   * concurrent refreshes across contexts share a single operation.
   * Calls made while a refresh is running share its result.
   * @returns {Promise<Array>} - Latest voices, or an empty array if the refresh failed
   */
  refreshVoices() {
    return this.refreshVoicesWithTimestamp().then(({ voices }) => voices);
  }

  /**
   * Refresh voices and return the background owner's actual catalog timestamp.
   * @returns {Promise<{voices: Array, timestamp: number|null}>}
   */
  refreshVoicesWithTimestamp() {
    if (!this._refreshPromise) {
      const task = getActiveEnvironment() === ENVIRONMENTS.BACKGROUND
        ? this._fetchVoices()
        : this._refreshViaBackground();
      this._refreshPromise = task.finally(() => {
        this._refreshPromise = null;
      });
    }
    return this._refreshPromise;
  }

  /**
   * Delegate a voice refresh request to the background owner
   * @private
   */
  async _refreshViaBackground() {
    try {
      const response = await sendMessage({ action: MessageActions.TTS_REFRESH_VOICES });
      if (isVoiceList(response?.voices)) {
        return {
          voices: response.voices,
          timestamp: typeof response.timestamp === 'number' ? response.timestamp : null
        };
      }
      throw new Error('Unusable voice list response');
    } catch (error) {
      this._failedAt = Date.now();
      logger.warn('Failed to refresh voices via background, keeping cached or static voices.', error);
      return { voices: [], timestamp: null };
    }
  }

  /**
   * Fetch the live voice list and cache it if it is usable
   * @private
   */
  async _fetchVoices() {
    const config = PROVIDER_CONFIGS[TTS_ENGINES.EDGE];
    const url = `${config.voicesUrl}?trustedclienttoken=${config.trustedClientToken}`;
    const requestedAt = Date.now();

    try {
      logger.debug('Fetching live voice list from Microsoft...');
      const response = await fetch(url, {
        headers: { 'User-Agent': config.userAgent },
        cache: 'no-store', // In Chromium a request that hung would otherwise hold up the next one
        signal: AbortSignal.timeout(this.requestTimeout)
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const voices = await response.json();
      if (!isVoiceList(voices)) throw new Error('Unusable voice list');

      // Another context may have cached the answer to a same-time or later request
      const cached = await this.getCachedVoices();
      if (cached.isFresh && cached.timestamp >= requestedAt) {
        return { voices: cached.voices, timestamp: cached.timestamp };
      }

      await this._cacheVoices(voices, requestedAt);
      
      logger.info(`Successfully updated voice list: ${voices.length} voices found.`);
      return { voices, timestamp: requestedAt };
    } catch (error) {
      this._failedAt = Date.now();
      logger.warn('Failed to refresh voices, keeping cached or static voices.', error);
      return { voices: [], timestamp: null };
    }
  }

  /**
   * Get voices from storage without a request, even if they have expired
   * @returns {Promise<{voices: Array, isFresh: boolean, timestamp?: number}>}
   */
  async getCachedVoices() {
    try {
      const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
      const result = await browserAPI.storage.local.get(this.storageKey);
      const cache = result[this.storageKey];

      if (isVoiceList(cache?.data)) {
        return {
          voices: cache.data,
          isFresh: isWithin(cache.timestamp, this.cacheTTL),
          timestamp: cache.timestamp
        };
      }
    } catch { /* ignore */ }
    return { voices: [], isFresh: false };
  }

  /**
   * Save voices to storage with the time they were requested
   * @private
   */
  async _cacheVoices(voices, timestamp) {
    try {
      const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
      await browserAPI.storage.local.set({
        [this.storageKey]: {
          timestamp,
          data: voices
        }
      });
    } catch { /* ignore */ }
  }
}

export const ttsVoiceService = new TTSVoiceService();
