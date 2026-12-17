// src/core/content-scripts/chunks/lazy-vue-app.js
// Lazy-loaded Vue application and all UI components

import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import ExtensionContextManager from '@/core/extensionContext.js';
import { utilsFactory } from '@/utils/UtilsFactory.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

// Import Vue and dependencies
import { createApp } from 'vue';
import { createPinia } from 'pinia';

// Import the main Vue app component
import ContentApp from '@/apps/content/ContentApp.vue';

// Import UI utilities
import { setupTrustedTypesCompatibility } from '@/shared/vue/vue-utils.js';

// Import global styles for the app
import contentAppStyles from '@/assets/styles/content-app-global.scss?inline';

// Import shared styles from the dedicated styles chunk
import { sharedStyles } from './lazy-styles.js';

// Combine shared component styles
const allComponentStyles = Object.values(sharedStyles).join('\n');

const logger = getScopedLogger(LOG_COMPONENTS.CONTENT, 'LazyVueApp');

let vueApp = null;
let vueAppLoadPromise = null;
let activeVueAppLoad = null;
let vueAppHost = null;
let vueAppMountPoint = null;
let textFieldIconUIReady = false;
const textFieldUIOwners = new Set();
let mountGeneration = 0;
let rootHostPromotionWatch = null;
let promotedRootHost = null;

function stopFocusInPropagation(event) {
  event.stopPropagation();
}

function needsTopLayerViewportHost() {
  const rootStyle = getComputedStyle(document.documentElement);
  if (/(?:^|\s)(?:layout|paint|strict|content)(?:\s|$)/.test(rootStyle.contain)) return true;
  if ([rootStyle.transform, rootStyle.perspective, rootStyle.rotate, rootStyle.scale, rootStyle.translate].some(value => value && value !== 'none')) return true;
  return (rootStyle.willChange || 'auto').split(',').some(value => ['transform', 'perspective', 'rotate', 'scale', 'translate'].includes(value.trim()));
}

function stopRootHostPromotionWatch(host = null) {
  const watch = rootHostPromotionWatch;
  if (!watch || (host && watch.host !== host)) return;
  watch.rootObserver.disconnect();
  watch.headObserver.disconnect();
  document.removeEventListener('load', watch.onStylesheetLoad, true);
  window.removeEventListener('resize', watch.onViewportResize);
  if (watch.frameId !== null) cancelAnimationFrame(watch.frameId);
  rootHostPromotionWatch = null;
}

function promoteRootHost(host) {
  if (promotedRootHost === host || !needsTopLayerViewportHost()) return promotedRootHost === host;
  if (typeof host.showPopover !== 'function') return false;

  try {
    host.setAttribute('popover', 'manual');
    host.showPopover();
    promotedRootHost = host;
    stopRootHostPromotionWatch(host);
    return true;
  } catch {
    host.removeAttribute('popover');
    return false;
  }
}

function isStylesheetLink(element, rel = element?.rel) {
  return element?.localName === 'link'
    && String(rel || '').toLowerCase().split(/\s+/).includes('stylesheet');
}

function containsStylesheet(node) {
  if (!node || (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE)) return false;
  if (node.localName === 'style' || isStylesheetLink(node)) return true;
  return Array.from(node.querySelectorAll?.('style, link[rel]') || [])
    .some(element => element.localName === 'style' || isStylesheetLink(element));
}

function isRelevantHeadMutation(record) {
  if (record.type === 'childList') {
    if (record.target?.localName === 'style') return true;
    return [...record.addedNodes, ...record.removedNodes].some(containsStylesheet);
  }
  if (record.type === 'characterData') {
    return record.target.parentNode?.localName === 'style';
  }
  if (record.type !== 'attributes') return false;

  const { target, attributeName, oldValue } = record;
  if (target.localName === 'style') return attributeName === 'media' || attributeName === 'disabled';
  if (target.localName !== 'link') return false;
  if (attributeName === 'rel') return isStylesheetLink(target) || isStylesheetLink(target, oldValue);
  return ['href', 'media', 'disabled'].includes(attributeName) && isStylesheetLink(target);
}

function watchRootHostPromotion(host) {
  if (promotedRootHost === host || typeof host.showPopover !== 'function' || typeof MutationObserver !== 'function') return;
  if (rootHostPromotionWatch?.host === host) return;
  stopRootHostPromotionWatch();

  const watch = {
    host,
    rootObserver: new MutationObserver(scheduleCheck),
    headObserver: new MutationObserver(records => {
      if (records.some(isRelevantHeadMutation)) scheduleCheck();
    }),
    frameId: null,
    onStylesheetLoad: event => {
      if (event.target?.localName === 'link' && event.target.relList?.contains('stylesheet')) scheduleCheck();
    },
    onViewportResize: scheduleCheck,
  };
  function scheduleCheck() {
    if (rootHostPromotionWatch !== watch || watch.frameId !== null) return;
    watch.frameId = requestAnimationFrame(() => {
      watch.frameId = null;
      if (!host.isConnected) {
        stopRootHostPromotionWatch(host);
        return;
      }
      if (promoteRootHost(host)) stopRootHostPromotionWatch(host);
    });
  }

  rootHostPromotionWatch = watch;
  watch.rootObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  watch.headObserver.observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['href', 'rel', 'media', 'disabled'],
  });
  document.addEventListener('load', watch.onStylesheetLoad, true);
  window.addEventListener('resize', watch.onViewportResize);
}

function ensureRootHostPromotion(host) {
  if (promotedRootHost === host) return;
  if (!promoteRootHost(host)) watchRootHostPromotion(host);
}

function isSuitableEnvironmentForVue() {
  if (!document.body) return false;
  const isBrowserXMLViewer =
    document.body.querySelector('#webkit-xml-viewer-source-xml') !== null ||
    document.body.querySelector('[data-viewer="xml"]') !== null ||
    (document.body.querySelector('#json') !== null && document.body.querySelector('.toolbar') !== null) ||
    document.title?.includes('XML page cannot be displayed') ||
    document.title?.includes('JSON page cannot be displayed');

  if (isBrowserXMLViewer) return false;
  if (!document.head || !document.body || !document.documentElement?.style) return false;

  try {
    const testElement = document.createElement('div');
    testElement.style.setProperty('display', 'block');
    if (testElement.style.getPropertyValue('display') !== 'block') return false;
  } catch { return false; }

  return true;
}

export async function loadVueApp(contentCore) {
  if (vueApp) return true;
  if (vueAppLoadPromise) {
    const generation = mountGeneration;
    return (await vueAppLoadPromise) && generation === mountGeneration;
  }
  return startVueAppLoad(contentCore);
}

export async function loadTextFieldIconUI(contentCore, isActivationValid = () => true) {
  const generation = mountGeneration;
  if (!isActivationValid()) return false;
  if (vueApp && textFieldIconUIReady && isUsableOwnedMount()) {
    textFieldUIOwners.add(isActivationValid);
    return generation === mountGeneration;
  }
  if (vueApp) cleanupInvalidMount();
  let ready;
  if (vueAppLoadPromise) {
    const record = activeVueAppLoad;
    record?.validations.add(isActivationValid);
    ready = await vueAppLoadPromise;
  } else {
    ready = await startVueAppLoad(contentCore, true, isActivationValid);
  }
  if (!ready || generation !== mountGeneration || !isActivationValid() ||
      !textFieldIconUIReady || !isUsableOwnedMount()) {
    releaseTextFieldIconUI(isActivationValid);
    return false;
  }
  textFieldUIOwners.add(isActivationValid);
  return true;
}

function isUsableOwnedMount() {
  return !!vueApp && !!vueAppHost?.isConnected && !!vueAppMountPoint?.isConnected
    && vueAppMountPoint.getRootNode() === vueAppHost.shadowRoot;
}

function cleanupInvalidMount() {
  const app = vueApp;
  const host = vueAppHost;
  if (!app) return;
  vueApp = null;
  vueAppHost = null;
  vueAppMountPoint = null;
  textFieldIconUIReady = false;
  textFieldUIOwners.clear();
  try { app.unmount(); } catch { /* ignore stale mount cleanup errors */ }
  removeMountHost(host);
}

export function releaseTextFieldIconUI(isActivationValid) {
  textFieldUIOwners.delete(isActivationValid);
  if (vueApp && textFieldIconUIReady &&
      ![...textFieldUIOwners].some(validate => {
        try { return validate(); } catch { return false; }
      })) cleanupInvalidMount();
}

export function getTextFieldIconUIMount() {
  return isUsableOwnedMount() ? vueAppMountPoint : null;
}

async function startVueAppLoad(contentCore, waitForTextFieldIcons = false, isActivationValid = () => true) {
  let cancelLoad;
  const cancelled = new Promise(resolve => { cancelLoad = () => resolve(false); });
  const record = { promise: null, cancel: cancelLoad, host: null, validations: new Set([isActivationValid]) };
  activeVueAppLoad = record;
  const loading = Promise.race([mountVueApp(contentCore, waitForTextFieldIcons, record), cancelled]);
  record.promise = loading;
  vueAppLoadPromise = loading;
  try {
    return await loading;
  } finally {
    if (activeVueAppLoad === record) {
      activeVueAppLoad = null;
      vueAppLoadPromise = null;
    }
  }
}

async function mountVueApp(contentCore, waitForTextFieldIcons, loadRecord) {
  const generation = mountGeneration;
  let app;
  let mountHost;
  let textFieldIconsAcknowledged = false;
  try {
    if (!ExtensionContextManager.isValidSync()) return false;
    if (!isSuitableEnvironmentForVue()) return false;

    setupTrustedTypesCompatibility();
    app = createApp(ContentApp, waitForTextFieldIcons
      ? { onTextFieldIconsReady: () => {
        if (generation === mountGeneration) textFieldIconsAcknowledged = true;
      } }
      : undefined);
    app.use(createPinia());

    try {
      const { i18nPlugin } = await utilsFactory.getI18nUtils();
      app.use(i18nPlugin);
    } catch (error) {
      logger.warn('Failed to load i18n plugin:', error);
    }

    if (generation !== mountGeneration || (waitForTextFieldIcons && !hasValidActivation(loadRecord))) return false;
    const mountPoint = createMountPoint(host => { loadRecord.host = host; });
    mountHost = mountPoint.getRootNode().host;
    if (generation !== mountGeneration || (waitForTextFieldIcons && !hasValidActivation(loadRecord))) {
      if (vueAppHost === mountHost) vueAppHost = null;
      removeMountHost(mountHost);
      return false;
    }
    app.mount(mountPoint);
    if (generation !== mountGeneration || (waitForTextFieldIcons && !hasValidActivation(loadRecord))) {
      try { app.unmount(); } catch { /* ignore stale mount cleanup errors */ }
      if (vueAppHost === mountHost) vueAppHost = null;
      removeMountHost(mountHost);
      return false;
    }
    if (waitForTextFieldIcons && !textFieldIconsAcknowledged) {
      try { app.unmount(); } catch { /* ignore failed scoped mount cleanup errors */ }
      if (vueAppHost === mountHost) vueAppHost = null;
      removeMountHost(mountHost);
      return false;
    }
    vueApp = app;
    vueAppHost = mountHost;
    if (waitForTextFieldIcons) {
      vueAppMountPoint = mountPoint;
      textFieldIconUIReady = true;
      for (const validate of loadRecord.validations) {
        try { if (validate()) textFieldUIOwners.add(validate); } catch { /* ignore invalid activation owners */ }
      }
    }

    if (contentCore && !waitForTextFieldIcons) {
      contentCore.vueLoaded = true;
      contentCore.dispatchEvent(new CustomEvent('vue-loaded'));
    }
    return true;
  } catch (error) {
    if (mountHost) stopRootHostPromotionWatch(mountHost);
    try { app?.unmount(); } catch { /* ignore partial mount cleanup errors */ }
    if (vueApp === app) vueApp = null;
    if (waitForTextFieldIcons) {
      removeMountHost(loadRecord.host);
      if (vueAppHost === loadRecord.host) vueAppHost = null;
    }
    if (generation === mountGeneration && waitForTextFieldIcons) textFieldIconUIReady = false;
    logger.error('Failed to load Vue app:', error);
    throw error;
  }
}
function removeMountHost(host) {
  if (!host) return;
  stopRootHostPromotionWatch(host);
  if (promotedRootHost === host) promotedRootHost = null;
  host.remove();
}

function hasValidActivation(loadRecord) {
  return [...loadRecord.validations].some(validate => {
    try { return validate(); } catch { return false; }
  });
}

function createMountPoint(onHostCreated) {
  const isTopFrame = window === window.top;
  const hostId = isTopFrame ? UI_HOST_IDS.MAIN : UI_HOST_IDS.IFRAME;
  const existingHost = document.getElementById(hostId);
  if (existingHost && existingHost !== vueAppHost) {
    throw new Error(`Cannot mount content UI: host ID "${hostId}" is already in use`);
  }
  if (existingHost) {
    onHostCreated?.(existingHost);
    ensureRootHostPromotion(existingHost);
    const shadowRoot = existingHost.shadowRoot;
    shadowRoot.addEventListener('focusin', stopFocusInPropagation);
    return shadowRoot.getElementById(UI_HOST_IDS.APP_CONTAINER);
  }

  const hostElement = document.createElement('div');
  hostElement.id = hostId;
  onHostCreated?.(hostElement);
  vueAppHost = hostElement;
  hostElement.classList.add('notranslate');

  // Apply layout-neutral inline styles before insertion.
  Object.assign(hostElement.style, {
    position: 'fixed',
    width: '0',
    height: '0',
    overflow: 'visible',
    top: '0',
    left: '0',
    zIndex: '2147483647',
    margin: '0',
    padding: '0',
    border: 'none',
    pointerEvents: 'none'
  });

  const shadowRoot = hostElement.attachShadow({ mode: 'open' });
  const appContainer = document.createElement('div');
  appContainer.id = UI_HOST_IDS.APP_CONTAINER;
  appContainer.classList.add('notranslate');

  const resetStyles = document.createElement('style');
  resetStyles.textContent = `
      :host {
        display: block !important;
        inset: 0 auto auto 0 !important;
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        width: 0 !important;
        height: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        border: none !important;
        pointer-events: none !important;
        z-index: 2147483647 !important;
        overflow: visible !important;
        background: transparent !important;
        color: inherit !important;
        visibility: visible !important;
        direction: ltr !important;
      }
      :host([popover]) {
        transform: none !important;
        translate: none !important;
        scale: none !important;
        rotate: none !important;
        perspective: none !important;
        will-change: auto !important;
        content-visibility: visible !important;
        zoom: 1 !important;
        opacity: 1 !important;
        visibility: visible !important;
        contain: none !important;
        filter: none !important;
        clip-path: none !important;
      }
      :host([popover])::backdrop {
        display: none !important;
        background: transparent !important;
        pointer-events: none !important;
      }
      #${UI_HOST_IDS.APP_CONTAINER} { 
        position: relative !important; 
        top: 0 !important;
        left: 0 !important;
        width: 100% !important; 
        height: 100% !important; 
        pointer-events: none !important; 
        overflow: visible !important; 
        direction: ltr !important;
      }
      #${UI_HOST_IDS.APP_CONTAINER} > * { 
        pointer-events: none; 
      }
  `;
  shadowRoot.appendChild(resetStyles);

  const appStyles = document.createElement('style');
  appStyles.textContent = contentAppStyles;
  shadowRoot.appendChild(appStyles);

  if (allComponentStyles) {
    const componentStylesElement = document.createElement('style');
    componentStylesElement.id = 'vue-sfc-automated-styles';
    componentStylesElement.textContent = allComponentStyles;
    shadowRoot.appendChild(componentStylesElement);
  }

  shadowRoot.appendChild(appContainer);
  // Root-level append avoids body-level containing blocks; the promotion check
  // below handles fixed-position containing blocks established by root CSS.
  document.documentElement.appendChild(hostElement);

  ensureRootHostPromotion(hostElement);
  shadowRoot.addEventListener('focusin', stopFocusInPropagation);
  return shadowRoot.getElementById(UI_HOST_IDS.APP_CONTAINER);
}

export function cleanupVueApp() {
  mountGeneration += 1;
  const loadHost = activeVueAppLoad?.host;
  activeVueAppLoad?.cancel();
  activeVueAppLoad = null;
  vueAppLoadPromise = null;
  const hostElement = loadHost || vueAppHost;
  stopRootHostPromotionWatch(hostElement);
  textFieldIconUIReady = false;
  textFieldUIOwners.clear();
  try {
    vueApp?.unmount();
  } catch (error) {
    logger.error('Error cleaning up Vue app:', error);
  } finally {
    vueApp = null;
    vueAppHost = null;
    vueAppMountPoint = null;
    promotedRootHost = null;
    removeMountHost(hostElement);
  }
}

export default { loadVueApp, loadTextFieldIconUI, cleanupVueApp };
