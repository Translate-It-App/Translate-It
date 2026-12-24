import browser from 'webextension-polyfill';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { getTranslationString } from '@/utils/i18n/i18n.js';

const logger = getScopedLogger(LOG_COMPONENTS.ELEMENT_SELECTION, 'activationError');

export const SELECT_ELEMENT_ACTIVATION_ERROR_KEY = 'SELECT_ELEMENT_ACTIVATION_FAILED';
export const SELECT_ELEMENT_ACTIVATION_ERROR_FALLBACK = 'Could not activate Select Element mode.';

export async function getSelectElementActivationErrorMessage() {
  try {
    return (await getTranslationString(SELECT_ELEMENT_ACTIVATION_ERROR_KEY))
      || SELECT_ELEMENT_ACTIVATION_ERROR_FALLBACK;
  } catch {
    return SELECT_ELEMENT_ACTIVATION_ERROR_FALLBACK;
  }
}

/**
 * Returns the error an activation caller must show, or null when there is
 * nothing to show. A replaced or cancelled activation is not reported.
 * @param {Object} [result] - The activation response, or nothing if none arrived.
 * @returns {Promise<Error|null>}
 */
export async function getSelectElementActivationFailure(result) {
  if (result?.success === true || result?.superseded) return null;

  return Object.assign(new Error(await getSelectElementActivationErrorMessage()), {
    type: ErrorTypes.SELECT_ELEMENT,
  });
}

/**
 * Shows an activation failure for callers outside the page. The tab may have
 * no content script that could show a toast.
 * @param {Object} [result] - The activation response, or nothing if none arrived.
 */
export async function notifySelectElementActivationFailure(result) {
  const failure = await getSelectElementActivationFailure(result);
  if (!failure) return;

  try {
    await browser.notifications.create('select-element-activation-failed', {
      type: 'basic',
      iconUrl: browser.runtime.getURL('icons/extension/extension_icon_128.png'),
      title: (await getTranslationString('name')) || 'Translate It!',
      message: failure.message,
    });
  } catch (error) {
    logger.warn('Could not show the Select Element activation failure:', error);
  }
}
