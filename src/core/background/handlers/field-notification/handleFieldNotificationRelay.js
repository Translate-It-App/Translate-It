import browser from 'webextension-polyfill';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const MAX_AGE_MS = 210_000;
const MAX_MESSAGE_LENGTH = 500;
const TYPES = new Set(['error', 'warning', 'success', 'info', 'status']);
const states = new Map();
const retiredDocuments = new Map();
const suspendedDocuments = new Map();
const pendingProbes = new Set();
const readinessReplays = new Map();
const activeReadyHosts = new Map();
const readyDocumentTokens = new Map();
const readyDocumentIds = new Map();
const topNavigationEpochs = new Map();
const RECONCILE_INTERVAL_MS = 5_000;
const ATTEMPT_TIMEOUT_MS = 5_000;
let reconciliationTimer;

function project(data) {
  if (!data || !['show', 'update', 'dismiss', 'teardown', 'suspend', 'resume', 'ready'].includes(data.kind)) return null;
  if (data.kind === 'ready') {
    if (data.hostId !== undefined && (typeof data.hostId !== 'string'
        || !/^[A-Za-z0-9_-]{1,100}$/.test(data.hostId))) return null;
    if (data.hostDocumentToken === undefined && data.hostGeneration === undefined) {
      return { kind: 'ready', hostId: data.hostId };
    }
    return typeof data.hostDocumentToken === 'string' && data.hostDocumentToken.length > 0
      && data.hostDocumentToken.length <= 100 && Number.isSafeInteger(data.hostGeneration)
      && data.hostGeneration > 0
      ? {
        kind: 'ready', hostId: data.hostId, hostDocumentToken: data.hostDocumentToken,
        hostGeneration: data.hostGeneration,
      }
      : null;
  }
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
  return withTimeout(browser.tabs.sendMessage(tabId, {
    action: MessageActions.FIELD_NOTIFICATION_RELAY,
    data: { ...data, sourceFrameId, expiresAt },
  }, { frameId: 0 }));
}

function withTimeout(promise, timeout = ATTEMPT_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Field notification attempt timed out')), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

function clearState(state, now) {
  if (state.cleanupExpiresAt) return false;
  state.cleanupExpiresAt = now + MAX_AGE_MS;
  state.expiresAt = state.cleanupExpiresAt + 10_000;
  state.deliveryRevision += 1;
  return true;
}

function deliverCleanup(state) {
  void deliver(state).catch(() => {});
}

function advanceLivenessEpoch(tabId, frameId, token) {
  for (const state of states.values()) {
    if (state.tabId === tabId && state.frameId === frameId && state.documentToken === token) {
      state.livenessEpoch = (state.livenessEpoch ?? 0) + 1;
    }
  }
}

async function probeCurrentDocument(tabId, frameId, documentToken, fieldNotification = true, preserveOnNavigation = false) {
  const probe = { tabId, frameId, preserveOnNavigation };
  pendingProbes.add(probe);
  try {
    const result = await withTimeout(browser.tabs.sendMessage(tabId, {
      action: fieldNotification
        ? MessageActions.FIELD_NOTIFICATION_SOURCE_PROBE
        : MessageActions.DOCUMENT_IDENTITY_PROBE,
    }, { frameId }));
    if (!pendingProbes.has(probe) || !result
        || typeof result.documentToken !== 'string' || !result.documentToken.length) return null;
    return result.documentToken === documentToken;
  } catch {
    return null;
  } finally {
    pendingProbes.delete(probe);
  }
}

function scheduleReconciliation() {
  if (reconciliationTimer || ![...states.values()].some(state =>
    !state.cleanupExpiresAt && state.data.kind !== 'dismiss' && state.displayExpiresAt > Date.now()
      && !suspendedDocuments.has(documentKey(state.tabId, state.frameId, state.documentToken)))) return;
  reconciliationTimer = setTimeout(() => {
    void reconcileActiveDocuments().finally(() => {
      reconciliationTimer = undefined;
      scheduleReconciliation();
    });
  }, RECONCILE_INTERVAL_MS);
}

async function reconcileActiveDocuments() {
  const active = [...states.entries()]
    .filter(([, state]) => !state.cleanupExpiresAt && state.data.kind !== 'dismiss'
      && state.displayExpiresAt > Date.now()
      && !suspendedDocuments.has(documentKey(state.tabId, state.frameId, state.documentToken)))
    .map(([stateKey, state]) => ({
      stateKey, state, revision: state.deliveryRevision, epoch: state.livenessEpoch ?? 0,
    }));
  const inventories = new Map();
  const getInventory = tabId => {
    if (!inventories.has(tabId)) inventories.set(tabId,
      withTimeout(browser.webNavigation.getAllFrames({ tabId })).catch(() => null));
    return inventories.get(tabId);
  };
  await Promise.all(active.map(async ({ stateKey, state, revision, epoch }) => {
    const currentState = states.get(stateKey);
    if (currentState !== state || state.deliveryRevision !== revision || (state.livenessEpoch ?? 0) !== epoch
        || state.displayExpiresAt <= Date.now()
        || suspendedDocuments.has(documentKey(state.tabId, state.frameId, state.documentToken))) return;
    const isCurrent = await probeCurrentDocument(state.tabId, state.frameId, state.documentToken);
    if (states.get(key(state.tabId, state.frameId, state.documentToken, state.data.operationId)) !== state
        || state.deliveryRevision !== revision || (state.livenessEpoch ?? 0) !== epoch
        || state.displayExpiresAt <= Date.now()
        || suspendedDocuments.has(documentKey(state.tabId, state.frameId, state.documentToken))) return;
    const inventory = isCurrent === null ? await getInventory(state.tabId) : null;
    if (states.get(stateKey) !== state || state.deliveryRevision !== revision || (state.livenessEpoch ?? 0) !== epoch
        || state.displayExpiresAt <= Date.now()
        || suspendedDocuments.has(documentKey(state.tabId, state.frameId, state.documentToken))) return;
    const missingFromCompleteInventory = isCurrent === null && Array.isArray(inventory)
      && inventory.some(frame => frame.frameId === 0)
      && !inventory.some(frame => frame.frameId === state.frameId);
    if (isCurrent === false || missingFromCompleteInventory) {
      clearState(state, Date.now());
      deliverCleanup(state);
    }
  }));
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
    const senderDocumentId = sender?.documentId;
    if (senderDocumentId === undefined) {
      if (typeof data.hostDocumentToken !== 'string' || !data.hostDocumentToken) {
        return { success: false, retryable: true };
      }
      const navigationEpoch = topNavigationEpochs.get(tabId) ?? 0;
      const isCurrentTopDocument = await probeCurrentDocument(tabId, 0, data.hostDocumentToken, false, true);
      if ((topNavigationEpochs.get(tabId) ?? 0) !== navigationEpoch) return { success: true, stale: true };
      if (isCurrentTopDocument === null) return { success: false, retryable: true };
      if (!isCurrentTopDocument) return { success: true, stale: true };
    }
    const expectedDocumentId = readyDocumentIds.get(tabId);
    if (senderDocumentId !== undefined && expectedDocumentId !== undefined
        && senderDocumentId !== expectedDocumentId) return { success: true, stale: true };
    if (senderDocumentId !== undefined && expectedDocumentId === undefined) {
      readyDocumentIds.set(tabId, senderDocumentId);
    }
    const topDocumentToken = data.hostDocumentToken ?? 'legacy';
    if (readyDocumentTokens.has(tabId) && readyDocumentTokens.get(tabId) !== topDocumentToken) {
      return { success: true, stale: true };
    }
    readyDocumentTokens.set(tabId, topDocumentToken);
    const current = activeReadyHosts.get(tabId);
    const hostId = data.hostId ?? 'legacy';
    const sameHost = current?.documentToken === topDocumentToken && current.hostId === hostId
      && current.generation === data.hostGeneration;
    if (current?.documentToken === topDocumentToken) {
      if (data.hostGeneration === undefined && current.generation !== undefined) {
        return { success: true, stale: true };
      }
      if (data.hostGeneration !== undefined && current.generation !== undefined
          && (data.hostGeneration < current.generation
            || (data.hostGeneration === current.generation && hostId !== current.hostId))) {
        return { success: true, stale: true };
      }
    }
    let owner = {
      documentToken: topDocumentToken, hostId, generation: data.hostGeneration,
    };
    if (sameHost) owner = current;
    activeReadyHosts.set(tabId, owner);
    const replayKey = `${tabId}:${topDocumentToken}:${hostId}:${data.hostGeneration ?? 'legacy'}`;
    if (readinessReplays.has(replayKey)) return readinessReplays.get(replayKey);
    let replay;
    replay = replayReadyNotifications(tabId, owner).finally(() => {
      if (readinessReplays.get(replayKey) === replay) readinessReplays.delete(replayKey);
    });
    readinessReplays.set(replayKey, replay);
    return replay;
  }
  if (frameId === 0) return { success: false };
  const docKey = documentKey(tabId, frameId, data.documentToken);
  if (data.kind === 'suspend') {
    if (!retiredDocuments.has(docKey)) suspendedDocuments.set(docKey, now + MAX_AGE_MS + 10_000);
    advanceLivenessEpoch(tabId, frameId, data.documentToken);
    return { success: true };
  }
  if (data.kind === 'teardown') {
    suspendedDocuments.delete(docKey);
    retiredDocuments.set(docKey, now + MAX_AGE_MS + 10_000);
    for (const state of states.values()) {
      if (state.tabId === tabId && state.frameId === frameId && state.documentToken === data.documentToken) {
        if (clearState(state, now)) deliverCleanup(state);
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
    advanceLivenessEpoch(tabId, frameId, data.documentToken);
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
    scheduleReconciliation();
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
  scheduleReconciliation();
  if (nextState.displayExpiresAt <= Date.now()) return { success: true, stale: true };
  if (nextState.delivered) return { success: true };

  try {
    await deliver(nextState);
  } catch {
    return { success: false, retryable: true };
  }
  return { success: true };
}

async function replayReadyNotifications(tabId, owner) {
  let retryable = false;
  const isActiveHost = () => activeReadyHosts.get(tabId) === owner;
  const inventories = new Map();
  const getInventory = () => {
    if (!inventories.has(tabId)) inventories.set(tabId,
      withTimeout(browser.webNavigation.getAllFrames({ tabId })).catch(() => null));
    return inventories.get(tabId);
  };
  const snapshot = [...states.entries()].map(([stateKey, state]) => ({
    stateKey, state, revision: state.deliveryRevision, epoch: state.livenessEpoch ?? 0,
  }));
  await Promise.all(snapshot.map(async ({ stateKey, state, revision: snapshotRevision, epoch: snapshotEpoch }) => {
      if (!isActiveHost()) return;
      if (states.get(stateKey) !== state || state.deliveryRevision !== snapshotRevision
          || (state.livenessEpoch ?? 0) !== snapshotEpoch) return;
      let expectedRevision = snapshotRevision;
      if (state.tabId !== tabId || (state.cleanupExpiresAt ?? state.displayExpiresAt) <= Date.now()) return;
      const sourceKey = documentKey(tabId, state.frameId, state.documentToken);
      if (!state.cleanupExpiresAt) {
        if (suspendedDocuments.has(sourceKey)) return;
        if (state.data.kind !== 'dismiss') {
           const revision = state.deliveryRevision;
           const isCurrent = await probeCurrentDocument(tabId, state.frameId, state.documentToken);
           if (!isActiveHost() || states.get(stateKey) !== state) return;
          if (state.deliveryRevision !== revision || (state.livenessEpoch ?? 0) !== snapshotEpoch
              || suspendedDocuments.has(sourceKey)) return;
          if (state.displayExpiresAt <= Date.now()) return;
          if (!state.cleanupExpiresAt && isCurrent === false) {
            clearState(state, Date.now());
            expectedRevision = state.deliveryRevision;
          }
          if (!state.cleanupExpiresAt && isCurrent === null) {
            const inventory = await getInventory();
            if (!isActiveHost() || states.get(stateKey) !== state
                || state.deliveryRevision !== revision || (state.livenessEpoch ?? 0) !== snapshotEpoch) return;
            const completeInventory = Array.isArray(inventory) && inventory.some(frame => frame.frameId === 0);
            const frameExists = completeInventory && inventory.some(frame => frame.frameId === state.frameId);
            if (completeInventory && !frameExists) {
              clearState(state, Date.now());
              expectedRevision = state.deliveryRevision;
            }
            else {
              retryable = true;
              return;
            }
          }
          if ((state.cleanupExpiresAt ?? state.displayExpiresAt) <= Date.now()) return;
        }
      }
      if (!isActiveHost() || states.get(stateKey) !== state || state.deliveryRevision !== expectedRevision
          || (state.livenessEpoch ?? 0) !== snapshotEpoch) return;
      try {
        const acknowledgement = await deliver(state, isActiveHost);
        if (!isActiveHost()) return;
        if (acknowledgement?.queued === true) retryable = true;
      } catch { retryable = true; }
  }));
  scheduleReconciliation();
  return retryable ? { success: false, retryable: true } : { success: true };
}

async function deliver(state, canAffectState = () => true) {
  const { documentToken, operationId, id } = state.data;
  const data = state.cleanupExpiresAt ? { kind: 'dismiss', documentToken, operationId, id } : state.data;
  const revision = state.deliveryRevision;
  const acknowledgement = await send(state.tabId, { ...data, revision },
    state.frameId, state.cleanupExpiresAt ?? state.displayExpiresAt);
  if (acknowledgement?.success !== true) throw new Error('Field notification was not acknowledged');
  if (canAffectState() && state.deliveryRevision === revision) state.delivered = true;
  return acknowledgement;
}

export function clearFieldNotificationFrame(tabId, frameId) {
  const matches = item => item.tabId === tabId && (frameId === 0
    ? !item.preserveOnNavigation : item.frameId === frameId);
  for (const probe of pendingProbes) if (matches(probe)) pendingProbes.delete(probe);
  const now = Date.now();
  for (const state of states.values()) {
    if (!matches(state)) continue;
    const docKey = documentKey(tabId, state.frameId, state.documentToken);
    if ((suspendedDocuments.get(docKey) ?? 0) > now) continue;
    // Keep the revision fence so a restored document can publish its next update.
    if (clearState(state, now)) deliverCleanup(state);
  }
}

browser.webNavigation?.onCommitted?.addListener(({ tabId, frameId, documentId }) => {
  clearFieldNotificationFrame(tabId, frameId);
  if (frameId === 0) {
    topNavigationEpochs.set(tabId, (topNavigationEpochs.get(tabId) ?? 0) + 1);
    activeReadyHosts.delete(tabId);
    readyDocumentTokens.delete(tabId);
    if (documentId === undefined) readyDocumentIds.delete(tabId);
    else readyDocumentIds.set(tabId, documentId);
    for (const replayKey of readinessReplays.keys()) {
      if (replayKey.startsWith(`${tabId}:`)) readinessReplays.delete(replayKey);
    }
  }
});
browser.webNavigation?.onErrorOccurred?.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) clearFieldNotificationFrame(tabId, frameId);
});
browser.tabs?.onRemoved?.addListener((tabId) => {
  activeReadyHosts.delete(tabId);
  readyDocumentTokens.delete(tabId);
  readyDocumentIds.delete(tabId);
  topNavigationEpochs.delete(tabId);
  for (const replayKey of readinessReplays.keys()) {
    if (replayKey.startsWith(`${tabId}:`)) readinessReplays.delete(replayKey);
  }
  for (const probe of pendingProbes) if (probe.tabId === tabId) pendingProbes.delete(probe);
  for (const [stateKey, state] of states) {
    if (state.tabId === tabId) states.delete(stateKey);
  }
  for (const [docKey] of retiredDocuments) if (docKey.startsWith(`${tabId}:`)) retiredDocuments.delete(docKey);
  for (const docKey of suspendedDocuments.keys()) if (docKey.startsWith(`${tabId}:`)) suspendedDocuments.delete(docKey);
});
