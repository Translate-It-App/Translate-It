import browser from 'webextension-polyfill';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const MAX_AGE_MS = 210_000;
const MAX_MESSAGE_LENGTH = 500;
const TYPES = new Set(['error', 'warning', 'success', 'info', 'status']);
const states = new Map();
const retiredDocuments = new Map();
const suspendedDocuments = new Map();
const pendingProbes = new Set();

function project(data) {
  if (!data || !['show', 'update', 'dismiss', 'teardown', 'suspend', 'resume', 'ready'].includes(data.kind)) return null;
  if (data.kind === 'ready') return { kind: 'ready' };
  if (['teardown', 'suspend', 'resume'].includes(data.kind)) {
    return typeof data.documentToken === 'string' && data.documentToken.length > 0 && data.documentToken.length <= 100
      ? { kind: data.kind, documentToken: data.documentToken }
      : null;
  }
  if (typeof data.documentToken !== 'string' || !data.documentToken.length || data.documentToken.length > 100
      || typeof data.operationId !== 'string' || !data.operationId.length || data.operationId.length > 100
      || typeof data.id !== 'string' || !data.id.length || data.id.length > 160
      || !Number.isSafeInteger(data.revision) || data.revision < 1) return null;
  if (data.kind === 'dismiss') {
    return {
      kind: 'dismiss',
      documentToken: data.documentToken,
      operationId: data.operationId,
      id: data.id,
      revision: data.revision,
    };
  }
  if (!TYPES.has(data.type) || typeof data.message !== 'string' || data.message.length > MAX_MESSAGE_LENGTH) return null;
  return {
    kind: data.kind,
    documentToken: data.documentToken,
    operationId: data.operationId,
    id: data.id,
    message: data.message,
    type: data.type,
    duration: data.persistent ? 0 : Math.min(Math.max(Number(data.duration) || 4000, 1), MAX_AGE_MS),
    persistent: data.persistent === true,
    isUpdate: data.kind === 'update',
    revision: data.revision,
  };
}

function key(tabId, frameId, documentToken, operationId) {
  return `${tabId}:${frameId}:${documentToken}:${operationId}`;
}

function documentKey(tabId, frameId, documentToken) {
  return `${tabId}:${frameId}:${documentToken}`;
}

async function send(tabId, data, sourceFrameId, expiresAt) {
  return browser.tabs.sendMessage(tabId, {
    action: MessageActions.FIELD_NOTIFICATION_RELAY,
    data: { ...data, sourceFrameId, expiresAt },
  }, { frameId: 0 });
}

function clearState(state, now) {
  if (state.cleanupExpiresAt) return;
  state.cleanupExpiresAt = now + MAX_AGE_MS;
  state.expiresAt = state.cleanupExpiresAt + 10_000;
  state.deliveryRevision += 1;
  void deliver(state).catch(() => {}); // Readiness can retry the same dismissal.
}

async function probeCurrentDocument(tabId, frameId, documentToken) {
  const probe = { tabId, frameId };
  pendingProbes.add(probe);
  try {
    const result = await browser.tabs.sendMessage(tabId, {
      action: MessageActions.PAGE_TRANSLATE_FRAME_PROBE,
      data: { fieldNotification: true },
    }, { frameId });
    if (!pendingProbes.has(probe) || !result) return null;
    return result.documentToken === documentToken;
  } catch {
    return null;
  } finally {
    pendingProbes.delete(probe);
  }
}

export async function handleFieldNotificationRelay(message, sender) {
  const tabId = sender?.tab?.id;
  const frameId = sender?.frameId;
  if (!Number.isInteger(tabId) || !Number.isInteger(frameId) || frameId < 0) return { success: false };
  const data = project(message?.data);
  if (!data) return { success: false };
  const now = Date.now();
  for (const [stateKey, state] of states) {
    if (state.expiresAt <= now) states.delete(stateKey);
  }
  for (const [docKey, expiresAt] of retiredDocuments) {
    if (expiresAt <= now) retiredDocuments.delete(docKey);
  }
  for (const [docKey, expiresAt] of suspendedDocuments) {
    if (expiresAt <= now) suspendedDocuments.delete(docKey);
  }

  if (data.kind === 'ready') {
    if (frameId !== 0) return { success: false };
    for (const [stateKey, state] of states) {
      if (state.tabId !== tabId || (state.cleanupExpiresAt ?? state.displayExpiresAt) <= Date.now()) continue;
      const sourceKey = documentKey(tabId, state.frameId, state.documentToken);
      if (!state.cleanupExpiresAt) {
        if (suspendedDocuments.has(sourceKey)) continue;
        if (state.data.kind !== 'dismiss') {
          const isCurrent = await probeCurrentDocument(tabId, state.frameId, state.documentToken);
          if (states.get(stateKey) !== state) continue;
          // Cleanup can still be delivered if the source vanished during the probe.
          if (!state.cleanupExpiresAt && (isCurrent !== true || suspendedDocuments.has(sourceKey))) continue;
          if ((state.cleanupExpiresAt ?? state.displayExpiresAt) <= Date.now()) continue;
        }
      }
      try { await deliver(state); } catch { /* future iframe lifecycle events retry */ }
    }
    return { success: true };
  }
  if (frameId === 0) return { success: false };
  const docKey = documentKey(tabId, frameId, data.documentToken);
  if (data.kind === 'suspend') {
    if (!retiredDocuments.has(docKey)) suspendedDocuments.set(docKey, now + MAX_AGE_MS + 10_000);
    return { success: true };
  }
  if (data.kind === 'teardown') {
    suspendedDocuments.delete(docKey);
    retiredDocuments.set(docKey, now + MAX_AGE_MS + 10_000);
    for (const state of states.values()) {
      if (state.tabId === tabId && state.frameId === frameId && state.documentToken === data.documentToken) {
        clearState(state, now);
      }
    }
    return { success: true };
  }

  if (retiredDocuments.has(docKey)) return { success: true, stale: true };
  if (data.kind !== 'resume' && suspendedDocuments.has(docKey)) return { success: true, stale: true };
  const isCurrent = await probeCurrentDocument(tabId, frameId, data.documentToken);
  if (isCurrent === null) return { success: false, retryable: true };
  if (!isCurrent || retiredDocuments.has(docKey)) return { success: true, stale: true };
  if (data.kind === 'resume') {
    suspendedDocuments.delete(docKey);
    for (const state of states.values()) {
      if (state.tabId === tabId && state.frameId === frameId && state.documentToken === data.documentToken
          && state.displayExpiresAt > Date.now() && !suspendedDocuments.has(docKey)) {
        if (state.cleanupExpiresAt) {
          state.cleanupExpiresAt = null;
          state.deliveryRevision += 1;
          state.delivered = false;
        }
        try { await deliver(state); } catch { /* top host readiness can replay */ }
      }
    }
    return { success: true };
  }
  if (suspendedDocuments.has(docKey)) return { success: true, stale: true };

  const stateKey = key(tabId, frameId, data.documentToken, data.operationId);
  const current = states.get(stateKey);
  if (current && data.revision < current.data.revision) return { success: true, stale: true };
  if (current && current.data.id !== data.id) return { success: false };
  if (current && data.revision === current.data.revision
      && JSON.stringify(data) !== JSON.stringify(current.data)) return { success: false };
  if (current && data.revision === current.data.revision && (current.cleanupExpiresAt || current.displayExpiresAt <= Date.now())) {
    return { success: true, stale: true };
  }
  const ttl = data.kind === 'dismiss' || data.persistent ? MAX_AGE_MS : data.duration;
  const sourceExpiresAt = message.data.expiresAt;
  const nextState = current?.data.revision === data.revision ? current : {
    tabId,
    frameId,
    documentToken: data.documentToken,
    deliveryRevision: Math.max(data.revision, (current?.deliveryRevision ?? 0) + 1),
    displayExpiresAt: Number.isSafeInteger(sourceExpiresAt) ? Math.min(now + ttl, sourceExpiresAt) : now + ttl,
    expiresAt: now + MAX_AGE_MS + 10_000,
    data,
  };
  if (nextState !== current) states.set(stateKey, nextState);
  if (nextState.displayExpiresAt <= Date.now()) return { success: true, stale: true };
  if (nextState.delivered) return { success: true };

  try {
    await deliver(nextState);
  } catch {
    return { success: false, retryable: true };
  }
  return { success: true };
}

async function deliver(state) {
  const { documentToken, operationId, id } = state.data;
  const data = state.cleanupExpiresAt ? { kind: 'dismiss', documentToken, operationId, id } : state.data;
  const revision = state.deliveryRevision;
  const acknowledgement = await send(state.tabId, { ...data, revision },
    state.frameId, state.cleanupExpiresAt ?? state.displayExpiresAt);
  if (acknowledgement?.success !== true) throw new Error('Field notification was not acknowledged');
  if (state.deliveryRevision === revision) state.delivered = true;
}

export function clearFieldNotificationFrame(tabId, frameId) {
  const matches = item => item.tabId === tabId && (frameId === 0 || item.frameId === frameId);
  for (const probe of pendingProbes) if (matches(probe)) pendingProbes.delete(probe);
  const now = Date.now();
  for (const state of states.values()) {
    if (!matches(state)) continue;
    const docKey = documentKey(tabId, state.frameId, state.documentToken);
    if ((suspendedDocuments.get(docKey) ?? 0) > now) continue;
    // Keep the revision fence so a restored document can publish its next update.
    clearState(state, now);
  }
}

browser.webNavigation?.onCommitted?.addListener(({ tabId, frameId }) => clearFieldNotificationFrame(tabId, frameId));
browser.webNavigation?.onErrorOccurred?.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) clearFieldNotificationFrame(tabId, frameId);
});
browser.tabs?.onRemoved?.addListener((tabId) => {
  for (const probe of pendingProbes) if (probe.tabId === tabId) pendingProbes.delete(probe);
  for (const [stateKey, state] of states) {
    if (state.tabId === tabId) states.delete(stateKey);
  }
  for (const [docKey] of retiredDocuments) if (docKey.startsWith(`${tabId}:`)) retiredDocuments.delete(docKey);
  for (const docKey of suspendedDocuments.keys()) if (docKey.startsWith(`${tabId}:`)) suspendedDocuments.delete(docKey);
});
