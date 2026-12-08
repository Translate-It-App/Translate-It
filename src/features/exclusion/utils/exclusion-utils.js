/**
 * Exclusion Utils - Light-weight utility functions for page exclusion
 * This file MUST NOT have any imports to avoid side effects in early loading phases.
 */

export function getPageUrlForExclusion(url) {
  const pageUrl = url || (typeof window !== 'undefined' ? window.location.href : '');
  if (!pageUrl || typeof window === 'undefined') return pageUrl;
  if (pageUrl !== window.location.href || window === window.top
      || !/^about:(blank|srcdoc)(?:[?#]|$)/i.test(pageUrl)) {
    return pageUrl;
  }

  try {
    let childWindow = window;
    while (childWindow !== childWindow.top) {
      const parentWindow = childWindow.parent;
      if (parentWindow === childWindow) return null;
      const parentUrl = parentWindow.location.href;
      if (!/^about:(blank|srcdoc)(?:[?#]|$)/i.test(parentUrl)) {
        return parentUrl || null;
      }
      childWindow = parentWindow;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Perform a fast, non-blocking check with the background script to see if the current page is excluded.
 * This is used for "Fast Fail" early in the content script lifecycle.
 * 
 * @param {string} url - The URL to check
 * @returns {Promise<boolean>} - Whether the page is excluded
 */
export async function checkUrlExclusionAsync(url) {
  try {
    const pageUrl = getPageUrlForExclusion(url);
    if (!pageUrl) return true;

    // Determine browser API (Chrome/Firefox compatible)
    const browserAPI = typeof browser !== "undefined" ? browser : (typeof chrome !== "undefined" ? chrome : null);
    if (!browserAPI?.runtime?.sendMessage) return false;

    // Use raw sendMessage to avoid loading the entire messaging system early
    const response = await browserAPI.runtime.sendMessage({
      action: 'isCurrentPageExcluded',
      data: { url: pageUrl }
    });
    
    return !!(response && response.success && response.excluded);
  } catch {
    // Fail safe: if messaging fails, assume not excluded and let regular logic handle it later
    return false;
  }
}

/**
 * Ask the background whether the page is explicitly allowed. Unlike checkUrlExclusionAsync,
 * this fails closed: a failed, missing or unsuccessful policy reply counts as not allowed.
 * Use it before reading page content on behalf of another extension view.
 *
 * @param {string} url - The URL to check
 * @returns {Promise<boolean>} - True only when the policy answered that the page is not excluded
 */
export async function isUrlAllowedAsync(url) {
  try {
    const pageUrl = getPageUrlForExclusion(url);
    if (!pageUrl) return false;

    const browserAPI = typeof browser !== "undefined" ? browser : (typeof chrome !== "undefined" ? chrome : null);
    if (!browserAPI?.runtime?.sendMessage) return false;

    const response = await browserAPI.runtime.sendMessage({
      action: 'isCurrentPageExcluded',
      data: { url: pageUrl }
    });

    return response?.success === true && response.excluded === false;
  } catch {
    return false;
  }
}
