import { observeControllerAbort } from '../e2e-firefox/controller-abort-observer.mjs';
import { CUSTOM_FIXTURE_ENDPOINT } from './custom-fixture.mjs';

export const cancellationProbeNames = Object.freeze(['stop', 'restore', 'replacement']);

export function selectCustomProviderRoot({ roots, operations, wireIds, texts, url, method }) {
  if (!Array.isArray(roots) || !Array.isArray(operations) || !Array.isArray(wireIds) || !wireIds.length
      || !Array.isArray(texts) || wireIds.length !== texts.length
      || new Set(wireIds).size !== wireIds.length || wireIds.some(id => typeof id !== 'string' || !id)
      || texts.some(text => typeof text !== 'string' || !text)
      || typeof url !== 'string' || !url || typeof method !== 'string' || !method) {
    return { root: null, matches: [], issues: ['Custom provider root identity is malformed'] };
  }
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const exactPhysical = operations.filter(operation => {
    if (operation?.kind !== 'provider.physical' || operation.url !== url || operation.method !== method
        || typeof operation.requestBody !== 'string') return false;
    try {
      const payload = JSON.parse(operation.requestBody);
      const users = payload?.messages?.filter(item => item?.role === 'user') ?? [];
      if (users.length !== 1 || typeof users[0].content !== 'string') return false;
      const request = JSON.parse(users[0].content);
      const translations = request?.translations;
      return Object.keys(request ?? {}).length === 1 && Array.isArray(translations)
        && same(translations.map(item => item?.id), wireIds)
        && same(translations.map(item => item?.text), texts);
    } catch { return false; }
  });
  const current = [];
  let invalid = false;
  for (const operation of exactPhysical) {
    if (typeof operation.sessionId !== 'string' || !operation.sessionId
        || typeof operation.messageId !== 'string' || !operation.messageId) {
      invalid = true;
      continue;
    }
    const owners = roots.filter(root => root?.sessionId === operation.sessionId && root?.messageId === operation.messageId);
    if (!owners.length) continue;
    const rootTexts = owners[0]?.texts ?? owners[0]?.operation?.texts;
    if (owners.length !== 1 || !Array.isArray(rootTexts) || !same(rootTexts, texts)
        || !['pending', 'fulfilled', 'rejected'].includes(owners[0]?.status)
        || !['pending', 'fulfilled', 'rejected'].includes(operation.status)) {
      invalid = true;
      continue;
    }
    current.push({ operation, root: owners[0] });
  }
  const pending = current.filter(item => item.operation.status === 'pending');
  const settled = current.filter(item => ['fulfilled', 'rejected'].includes(item.operation.status));
  const physical = !invalid && pending.length === 1 ? pending
    : !invalid && pending.length === 0 && settled.length === 1 ? settled : [];
  const selectedRoot = physical[0]?.root ?? null;
  const selectable = selectedRoot && ((selectedRoot.status === 'pending' && selectedRoot.controllerAborted === false)
    || selectedRoot.controllerAborted === true || ['fulfilled', 'rejected'].includes(selectedRoot.status));
  return {
    root: physical.length === 1 && selectable ? selectedRoot : null,
    matches: selectedRoot ? [selectedRoot] : [],
    issues: invalid ? ['Custom physical operation identity or lifecycle status is invalid']
      : physical.length !== 1 ? [`Custom physical operation match count ${pending.length || settled.length}`]
        : selectable ? [] : ['Custom provider root lifecycle evidence is invalid'],
  };
}

export function resolveCustomProviderRoot(selection, fallbackRoots) {
  return selection ? selection.root : fallbackRoots.length === 1 ? fallbackRoots[0] : null;
}

export function matchProviderPhysicalRoot({ url, body, sessionId, roots }) {
  if (typeof sessionId !== 'string' || !sessionId || typeof body !== 'string'
      || new TextEncoder().encode(body).byteLength > 64 * 1024 || !Array.isArray(roots)) return null;
  try {
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port || endpoint.hash) return null;
    if (endpoint.hostname === CUSTOM_FIXTURE_ENDPOINT.origin.replace(/^https:\/\//, '')
        && endpoint.pathname === CUSTOM_FIXTURE_ENDPOINT.pathname) {
      if (endpoint.search) return null;
      const payload = JSON.parse(body);
      const users = payload?.messages?.filter(item => item?.role === 'user') ?? [];
      if (!Array.isArray(payload?.messages) || users.length !== 1 || typeof users[0].content !== 'string') return null;
      const request = JSON.parse(users[0].content);
      const translations = request?.translations;
      if (Object.keys(request ?? {}).length !== 1 || !Array.isArray(translations) || !translations.length
          || translations.some(item => !item || typeof item.id !== 'string' || !item.id
            || typeof item.text !== 'string' || !item.text)
          || new Set(translations.map(item => item.id)).size !== translations.length) return null;
      const texts = translations.map(item => item.text);
      const matches = roots.filter(root => {
        const rootTexts = root?.texts ?? root?.operation?.texts;
        return root?.sessionId === sessionId && typeof root.messageId === 'string'
          && Array.isArray(rootTexts) && rootTexts.length === texts.length
          && rootTexts.every((text, index) => text === texts[index]);
      });
      return matches.length === 1 ? matches[0].messageId : null;
    }
    if (endpoint.hostname !== 'edge.microsoft.com' || endpoint.pathname !== '/translate/translatetext') return null;
  } catch { return null; }
  let parsed;
  try { parsed = JSON.parse(body); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 100) return null;
  const texts = parsed.map(item => typeof item === 'string' ? item : item && typeof item.text === 'string' ? item.text : null);
  if (texts.some(text => text === null)) return null;
  const matches = roots.filter(root => {
    const rootTexts = root?.texts ?? root?.operation?.texts;
    return root?.sessionId === sessionId && typeof root.messageId === 'string'
      && Array.isArray(rootTexts) && rootTexts.length === texts.length
      && rootTexts.every((text, index) => text === texts[index]);
  });
  return matches.length === 1 ? matches[0].messageId : null;
}

export function sessionIdForTranslationContext(contextOwners, context) {
  return contextOwners?.get(context) ?? null;
}

export function parseCancellationProbeSelection(value) {
  if (value == null || value.trim() === '') return [];
  const probes = value.split(',').map(name => name.trim()).filter(Boolean);
  if (new Set(probes).size !== probes.length) throw new TypeError('Duplicate cancellation probe name.');
  const unsupported = probes.filter(name => !cancellationProbeNames.includes(name));
  if (unsupported.length) throw new TypeError(`Unsupported cancellation probes: ${unsupported.join(',')}`);
  return probes;
}

export function createCancellationLedger() {
  let sequence = 0;
  const operations = [];
  return {
    operations,
    begin(kind, sessionId, detail = {}) {
      const operation = { sequence: ++sequence, kind, sessionId, status: 'pending', ...detail };
      operations.push(operation);
      return operation;
    },
    settle(operation, status, detail = {}) {
      if (!operation || operation.status !== 'pending') return false;
      Object.assign(operation, detail, { status, settledSequence: ++sequence });
      return true;
    },
    record(kind, sessionId, detail = {}) {
      const event = { sequence: ++sequence, kind, sessionId, ...detail };
      operations.push(event);
      return event;
    },
    snapshot(sessionId) {
      const selected = operations.filter(operation => sessionId === undefined || operation.sessionId === sessionId);
      return {
        sequence,
        operations: selected.map(operation => ({ ...operation })),
        pending: selected.filter(operation => operation.status === 'pending').length,
      };
    },
  };
}

export function ensureCancellationAbortObserver({ messageId, sessionId, controller, observers, ledger, context, sequence }) {
  if (typeof messageId !== 'string' || !messageId || typeof sessionId !== 'string' || !sessionId
      || !controller || !observers || !ledger) return null;
  const owner = { messageId, sessionId, context: context ?? null, cancelRequestSequence: sequence };
  let observer = observers.get(messageId);
  if (!observer) {
    observer = observeControllerAbort(controller, owner, evidence => {
      ledger.record('controller.abort', evidence.sessionId, evidence);
    });
    if (observer) observers.set(messageId, observer);
  }
  observer?.setOwner(owner);
  return observer ?? null;
}

export function installTrustedLifecycleObserver(target, method, observe) {
  const original = target?.[method];
  if (typeof original !== 'function') return false;
  const wrapped = function (...args) {
    const result = original.apply(this, args);
    const event = args[0] ?? {};
    const data = event.data ?? {};
    observe({
      action: event.action ?? null,
      sessionId: data.sessionId ?? null,
      accepted: result?.success === true && result?.ignored !== true,
      result,
    });
    return result;
  };
  target[method] = wrapped;
  return target[method] === wrapped;
}

export function promoteRequestDiagnostics(trial) {
  const observationErrors = Array.isArray(trial?.cancellation?.observationErrors) ? trial.cancellation.observationErrors : [];
  const transportErrors = Array.isArray(trial?.transportErrors) ? trial.transportErrors : [];
  if (!observationErrors.length && !transportErrors.length) return { ok: true, observationErrors, transportErrors };
  const diagnostics = { observationErrors: observationErrors.map(item => ({ ...item })), transportErrors: [...transportErrors] };
  if (trial.cancellation) trial.cancellation.diagnosticFailures = diagnostics;
  trial.status = 'failed';
  trial.error ??= { name: 'RequestHandlerDiagnosticsError', message: 'Request-handler diagnostics failed.' };
  if (!trial.error.cancellationDiagnostics) {
    trial.error.message = `${trial.error.message ?? 'Request-handler diagnostics failed.'} Observation errors: ${observationErrors.length}; transport errors: ${transportErrors.length}.`;
  }
  trial.error.cancellationDiagnostics = diagnostics;
  return { ok: false, ...diagnostics };
}

export function trackRequiredCancellationPromise(ledger, kind, sessionId, promise, detail = {}, onUnsupported = () => {}, operation = null) {
  const trackedOperation = operation ?? ledger.begin(kind, sessionId, detail);
  if (!promise || typeof promise.then !== 'function') {
    ledger.settle(trackedOperation, 'unsupported-non-promise', { returnedType: promise === null ? 'null' : typeof promise });
    onUnsupported(`${kind} expected a Promise result.`);
    return { supported: false, operation: trackedOperation };
  }
  promise.then(
    response => ledger.settle(trackedOperation, 'fulfilled', { response }),
    error => ledger.settle(trackedOperation, 'rejected', { errorName: error?.name ?? 'Error', error: error?.message ?? String(error) }),
  );
  return { supported: true, operation: trackedOperation };
}

export function installCancellationRuntimeMessageObserver(runtime, ledger, onUnsupported = () => {}) {
  const original = runtime?.sendMessage;
  if (typeof original !== 'function') return { installed: false, reason: 'runtime.sendMessage unavailable' };
  const wrapped = function (message, ...args) {
    const action = message?.action;
    const data = message?.data?.data ?? message?.data ?? {};
    const lifecycleAction = action === 'page-translation-frame-lifecycle' ? message?.data?.action ?? null : null;
    const sessionId = data?.sessionId ?? data?.messageId ?? null;
    const messageId = data?.messageId ?? null;
    const isLifecycle = action === 'page-translation-frame-lifecycle';
    const isCancellation = action === 'CANCEL_TRANSLATION' || action === 'CANCEL_SESSION';
    if (!isLifecycle && !isCancellation) return original.call(this, message, ...args);
    const kind = isLifecycle ? 'runtime.lifecycle.send'
      : action === 'CANCEL_TRANSLATION' ? 'runtime.cancel.send' : 'runtime.cancelSession.send';
    const detail = { action: lifecycleAction ?? action, messageId, targetSessionId: data?.sessionId ?? null };
    const operation = ledger.begin(kind, sessionId, detail);
    let result;
    try { result = original.call(this, message, ...args); }
    catch (error) {
      ledger.settle(operation, 'rejected', { errorName: error?.name ?? 'Error', error: error?.message ?? String(error) });
      throw error;
    }
    trackRequiredCancellationPromise(ledger, kind, sessionId, result, detail, onUnsupported, operation);
    return result;
  };
  try { runtime.sendMessage = wrapped; }
  catch (error) { return { installed: false, reason: error?.message ?? String(error) }; }
  return { installed: runtime.sendMessage === wrapped };
}

export function createCancellationRequestLifecycle(dispatchRelease) {
  const reservations = new Map();
  const handlerJobs = new Map();
  let nextId = 0;
  let closing = false;
  let drainStartedAt = null;
  let drainCompletedAt = null;

  const needsTeardownRelease = record => !record.releaseRequested && !record.requestRecord?.response;

  function reserve({ requestId, sessionId, networkId = null, requestRecord = null }) {
    const id = ++nextId;
    let resolveRelease;
    const releaseGate = new Promise(resolve => { resolveRelease = resolve; });
    const record = {
      id, requestId, sessionId, networkId, requestRecord,
      held: false, releaseRequested: false, releaseAction: null,
      releaseOutcome: null, releasePromise: null, handlerSettled: false,
      handlerError: null, releaseClassification: null, releaseGate,
      hold() {
        if (closing || record.releaseRequested) return false;
        record.held = true;
        return true;
      },
      waitForRelease: () => releaseGate,
      release(action, detail = {}) {
        if (record.releasePromise) return record.releasePromise;
        record.releaseRequested = true;
        record.releaseAction = action;
        resolveRelease({ action, detail });
        record.releasePromise = Promise.resolve().then(() => dispatchRelease(record, action, detail)).then(
          outcome => {
            record.releaseOutcome = outcome ?? { ok: true, action };
            return record.releaseOutcome;
          },
          error => {
            record.releaseOutcome = { ok: false, action, errorName: error?.name ?? 'Error', error: error?.message ?? String(error) };
            return record.releaseOutcome;
          },
        );
        return record.releasePromise;
      },
      classifyRelease(classification) {
        if (classification?.ok !== true) return false;
        record.releaseClassification = classification.classification;
        return true;
      },
    };
    reservations.set(id, record);
    if (closing && needsTeardownRelease(record)) record.release('fail', { reason: 'teardown' });
    return record;
  }

  function trackHandler(record, promise) {
    const jobId = record?.id ?? ++nextId;
    const job = Promise.resolve(promise);
    handlerJobs.set(jobId, { jobId, requestId: record?.requestId ?? null, job });
    if (record) record.handlerPromise = job;
    job.then(
      () => { handlerJobs.delete(jobId); if (record) record.handlerSettled = true; },
      error => {
        handlerJobs.delete(jobId);
        if (record) {
          record.handlerSettled = true;
          record.handlerError = { name: error?.name ?? 'Error', message: error?.message ?? String(error) };
        }
      },
    );
    return job;
  }

  async function closeAndDrain({ disableFetch, timeoutMs = 5_000 } = {}) {
    drainStartedAt = Date.now();
    closing = true;
    const errors = [];
    let timedOut = false;
    let deadlineTimer;
    const deadline = new Promise(resolve => {
      deadlineTimer = setTimeout(() => { timedOut = true; resolve({ timedOut: true }); }, timeoutMs);
      deadlineTimer.unref?.();
    });
    const withinDeadline = promise => Promise.race([
      Promise.resolve(promise).then(value => ({ value }), error => ({ error })),
      deadline,
    ]);

    // Close admission before settling held requests; Fetch.disable's acknowledgement is the event-stream barrier.
    const initialReleases = [...reservations.values()]
      .filter(needsTeardownRelease)
      .map(record => record.release('fail', { reason: 'teardown' }));
    if (disableFetch) {
      const disabled = await withinDeadline(Promise.resolve().then(disableFetch));
      if (disabled?.timedOut) errors.push(`Fetch.disable timed out after ${timeoutMs}ms.`);
      else if (disabled?.error) errors.push(`Fetch.disable failed: ${disabled.error.message}`);
    }

    while (handlerJobs.size && !timedOut) {
      const settled = await Promise.race([
        Promise.race([...handlerJobs.values()].map(entry => entry.job.then(() => true, () => true))),
        deadline,
      ]);
      if (settled?.timedOut) timedOut = true;
    }
    if (handlerJobs.size) {
      errors.push(`Request handlers did not drain before deadline: ${[...handlerJobs.values()].map(entry => entry.requestId ?? entry.jobId).join(',')}`);
    }

    const allReleases = [...reservations.values()]
      .filter(record => record.releaseRequested)
      .map(record => record.releasePromise);
    const releaseResult = await withinDeadline(Promise.all([...initialReleases, ...allReleases]));
    if (releaseResult?.timedOut) errors.push(`Fetch release commands did not settle before deadline: ${[...reservations.values()].filter(record => record.releaseOutcome === null).map(record => record.requestId).join(',')}`);
    else if (releaseResult?.error) errors.push(`Fetch release tracking failed: ${releaseResult.error.message}`);

    for (const record of reservations.values()) {
      if (record.releaseRequested && !record.releaseOutcome) errors.push(`Fetch ${record.requestId} release outcome unavailable`);
      else if (record.releaseRequested && record.releaseOutcome?.ok !== true && !record.releaseClassification) errors.push(`Fetch ${record.requestId} teardown release failed: ${record.releaseOutcome?.error ?? record.releaseOutcome?.action}`);
      if (!record.handlerSettled) errors.push(`Fetch ${record.requestId} handler did not settle`);
      if (record.handlerError) errors.push(`Fetch ${record.requestId} handler failed: ${record.handlerError.message}`);
    }
    drainCompletedAt = Date.now();
    clearTimeout(deadlineTimer);
    return {
      ok: errors.length === 0,
      closing,
      drainInterval: { startedAt: drainStartedAt, completedAt: drainCompletedAt },
      handlerCount: handlerJobs.size,
      reservationCount: reservations.size,
      reservations: [...reservations.values()].map(record => ({
        requestId: record.requestId, sessionId: record.sessionId, networkId: record.networkId,
        held: record.held, releaseRequested: record.releaseRequested,
        releaseAction: record.releaseAction, releaseOutcome: record.releaseOutcome,
        releaseClassification: record.releaseClassification,
        handlerSettled: record.handlerSettled, handlerError: record.handlerError,
      })),
      errors,
    };
  }

  return {
    reserve,
    trackHandler,
    closeAndDrain,
    get closing() { return closing; },
    get handlerCount() { return handlerJobs.size; },
    get reservations() { return [...reservations.values()]; },
  };
}

export function validateCancellationSetup({ sessionId, firstBatchIds, acceptedIds, heldBatchIds, heldControllerAborted, heldProviderRootStatus }) {
  const issues = [];
  if (typeof sessionId !== 'string' || !sessionId) issues.push('real translation session ID unavailable');
  if (!Array.isArray(firstBatchIds) || firstBatchIds.length !== 25 || new Set(firstBatchIds).size !== 25) {
    issues.push('first physical batch must contain 25 unique target IDs');
  }
  if (!Array.isArray(acceptedIds) || new Set(acceptedIds).size !== acceptedIds.length
      || !Array.isArray(firstBatchIds) || firstBatchIds.some(id => !acceptedIds.includes(id))) {
    issues.push('all first-batch targets must be uniquely accepted before cancellation');
  }
  if (!Array.isArray(heldBatchIds) || heldBatchIds.length === 0
      || !Array.isArray(firstBatchIds) || !heldBatchIds.some(id => !firstBatchIds.includes(id))) {
    issues.push('held physical request must map to a different scheduler batch');
  }
  if (heldControllerAborted !== false) issues.push('matched held-request controller was already aborted or unavailable');
  if (heldProviderRootStatus !== 'pending') issues.push('matched provider root promise was not pending at the hold barrier');
  return { ok: issues.length === 0, issues };
}

export function validateHeldRequests(requests, sessionId) {
  const issues = [];
  if (!Array.isArray(requests) || !requests.length) issues.push(`expected one or more held requests for ${sessionId}`);
  const ids = new Set();
  const messages = new Set();
  for (const request of Array.isArray(requests) ? requests : []) {
    if (request?.pageSessionId !== sessionId || typeof request.requestId !== 'string' || !request.requestId
        || typeof request.batchMessageId !== 'string' || !request.batchMessageId
        || typeof request.networkId !== 'string' || !request.networkId
        || typeof request.targetId !== 'string' || !request.targetId
        || !Array.isArray(request.targetIds) || !request.targetIds.length
        || request.targetIds.some(id => typeof id !== 'string' || !id)) {
      issues.push(`held request is not fully correlated to ${sessionId}`);
      continue;
    }
    if (ids.has(request.requestId)) issues.push(`duplicate held Fetch request ID ${request.requestId}`);
    if (messages.has(request.batchMessageId)) issues.push(`duplicate held provider message ID ${request.batchMessageId}`);
    ids.add(request.requestId);
    messages.add(request.batchMessageId);
  }
  return { ok: issues.length === 0, issues, requests: Array.isArray(requests) ? requests : [] };
}

export function validateCancellationQuiescence({
  sessionId, capturedSessionActive, discoveryCancelled, controllerAborted,
  pendingOperations, heldRequestReleased, providerRootSettled, cancelAcknowledged, cancelTargetSessionId = sessionId,
}) {
  const issues = [];
  if (typeof sessionId !== 'string' || !sessionId) issues.push('retired session ID unavailable');
  if (capturedSessionActive !== false) issues.push('captured session is still active or unavailable');
  if (discoveryCancelled !== true) issues.push('captured discovery is not cancelled');
  if (controllerAborted !== true) issues.push('matched provider controller abort was not observed');
  if (pendingOperations !== 0) issues.push(`producer operations remain unsettled: ${pendingOperations}`);
  if (heldRequestReleased !== true) issues.push('held Fetch request was not released and settled');
  if (providerRootSettled !== true) issues.push('provider root promise remains unsettled');
  if (cancelAcknowledged !== true) issues.push('production cancellation acknowledgement unavailable');
  if (cancelTargetSessionId !== sessionId) issues.push('cancellation targeted a different session');
  return { ok: issues.length === 0, issues };
}

export function validateMatchedCancellation({ sessionId, messageId, serviceCall, abortEvent, controller }) {
  const issues = [];
  if (serviceCall?.status !== 'fulfilled' || serviceCall.response?.handled !== true || serviceCall.response?.success !== true) {
    issues.push('service cancellation did not return a successful handled response');
  }
  if (serviceCall?.sessionId !== sessionId || serviceCall?.messageId !== messageId) issues.push('service cancellation matched a different session or batch message');
  if (serviceCall?.controllerMatched !== true || serviceCall.controllerAbortedBefore !== false || serviceCall.controllerAbortedAfter !== true) {
    issues.push('service cancellation did not abort the previously live matched controller');
  }
  if (abortEvent?.sessionId !== sessionId || abortEvent?.messageId !== messageId
      || !Number.isInteger(serviceCall?.sequence) || !Number.isInteger(abortEvent?.sequence)
      || abortEvent.sequence <= serviceCall.sequence) {
    issues.push('controller abort was not observed after the matching service cancellation began');
  }
  if (controller?.messageId !== messageId || controller?.sessionId !== sessionId || controller?.aborted !== true) {
    issues.push('matched lifecycle controller is not observed aborted');
  }
  return { ok: issues.length === 0, issues };
}

export function validateActiveReplacementCheckpoint({
  sessionId, activeManagerSessionId, capturedSessionActive, currentBridgeOwnsSession,
  schedulerSessionContextOwned, trustedStart, providerRoot, controller,
}) {
  const issues = [];
  if (!sessionId || activeManagerSessionId !== sessionId || capturedSessionActive !== true
      || currentBridgeOwnsSession !== true || schedulerSessionContextOwned !== true) {
    issues.push('replacement bridge/scheduler does not currently own the active session');
  }
  if (trustedStart?.sessionId !== sessionId || trustedStart?.action !== 'page-translate-start'
      || trustedStart?.accepted !== true) issues.push('trusted coordinator did not accept this session START');
  if (providerRoot?.sessionId !== sessionId || providerRoot?.status !== 'pending') issues.push('current session provider root is not pending');
  if (controller?.sessionId !== sessionId || controller?.messageId !== providerRoot?.messageId || controller?.aborted !== false) {
    issues.push('current session provider controller is missing, mismatched, or already aborted');
  }
  return { ok: issues.length === 0, issues };
}

export function validatePostInvalidationEvidence({ sessionId, invalidationSequence, operations, duplicateAcceptedIds = [], allowedMutationOwners = [] }) {
  const issues = [];
  if (typeof sessionId !== 'string' || !sessionId) issues.push('invalidated session ID unavailable');
  if (!Number.isInteger(invalidationSequence)) issues.push('actual session invalidation sequence unavailable');
  if (!Array.isArray(operations)) issues.push('origin-scoped operation ledger unavailable');
  const events = Array.isArray(operations) ? operations : [];
  const lateAcceptedSettlements = events.filter(operation => operation.kind === 'scheduler.settlement'
    && operation.sessionId === sessionId && operation.outcome === 'accepted'
    && operation.changed === true && operation.sequence > invalidationSequence);
  const lateOwnedMutations = events.filter(operation => operation.kind === 'dom.acceptedMutation'
    && operation.sequence > invalidationSequence);
  const allowedOwners = new Set(allowedMutationOwners);
  const invalidMutations = lateOwnedMutations.filter(operation => !operation.originTransitionCaptured
    || operation.sessionId === sessionId
    || !allowedOwners.has(operation.sessionId));
  if (lateAcceptedSettlements.length) issues.push(`invalidated session has accepted settlements after invalidation: ${lateAcceptedSettlements.map(operation => operation.id).join(',')}`);
  if (invalidMutations.length) issues.push(`post-invalidation DOM mutations lack allowed session ownership: ${invalidMutations.map(operation => `${operation.sessionId ?? 'unknown'}:${operation.id}`).join(',')}`);
  if (duplicateAcceptedIds.length) issues.push(`duplicate accepted DOM mutations observed: ${duplicateAcceptedIds.join(',')}`);
  return {
    ok: issues.length === 0,
    issues,
    lateAcceptedSettlements,
    lateOwnedMutations,
    invalidMutations,
    lateNodeContinuations: events.filter(operation => operation.kind === 'node.continuation'
      && operation.sessionId === sessionId && operation.settledSequence > invalidationSequence),
  };
}

export function classifyHeldFetchRelease({
  heldRequestId, matchedRequestId, releaseOutcome, networkCanceled,
  controllerAborted, cancelTargetMatched, providerRootStatus, physicalStatus,
  physicalControllerAborted, controllerAbortSequence, providerRootSettledSequence,
  physicalSettledSequence, requireExactCorrelation = false, correlation = null,
}) {
  const issues = [];
  if (releaseOutcome?.ok !== true && releaseOutcome?.error !== 'Invalid InterceptionId.') {
    issues.push(`unrecognized CDP release error: ${releaseOutcome?.error ?? 'missing raw error'}`);
  }
  if (releaseOutcome?.ok === true && networkCanceled !== true) {
    issues.push('acknowledged Fetch release lacks canceled Network evidence');
  }
  if (!heldRequestId || matchedRequestId !== heldRequestId) issues.push('CDP release error is not correlated to the held Fetch request ID');
  if (controllerAborted !== true || cancelTargetMatched !== true) issues.push('production cancellation did not abort the matched request controller');
  if (providerRootStatus !== 'rejected' || physicalStatus !== 'rejected') issues.push('provider root and physical request did not both reject after cancellation');
  if (physicalControllerAborted !== true) issues.push('physical provider request did not observe the aborted controller');
  if (!Number.isInteger(controllerAbortSequence)
      || !Number.isInteger(providerRootSettledSequence) || providerRootSettledSequence <= controllerAbortSequence
      || !Number.isInteger(physicalSettledSequence) || physicalSettledSequence <= controllerAbortSequence) {
    issues.push('provider promises did not settle after the observed controller abort');
  }
  if (requireExactCorrelation) {
    const exact = correlation?.fetchRequestId === heldRequestId
      && correlation?.fetchSessionId === correlation?.networkSessionId
      && typeof correlation?.fetchTargetId === 'string' && !!correlation.fetchTargetId
      && correlation?.networkTargetId === correlation.fetchTargetId
      && typeof correlation?.networkId === 'string' && !!correlation.networkId
      && typeof correlation?.pageSessionId === 'string' && !!correlation.pageSessionId
      && typeof correlation?.providerMessageId === 'string' && !!correlation.providerMessageId
      && correlation?.controllerSessionId === correlation.pageSessionId
      && correlation?.controllerMessageId === correlation.providerMessageId
      && correlation?.rootSessionId === correlation.pageSessionId
      && correlation?.rootMessageId === correlation.providerMessageId
      && correlation?.physicalSessionId === correlation.pageSessionId
      && correlation?.physicalMessageId === correlation.providerMessageId
      && correlation?.invalidationObserved === true
      && correlation?.networkEventMatched === true
      && correlation?.networkCanceled === true;
    if (!exact) issues.push('cancellation evidence is not exactly correlated across Fetch, Network, Page session, and provider message');
  }
  if (issues.length) return { ok: false, classification: 'unclassified-cdp-release-error', issues };
  return {
    ok: true,
    classification: networkCanceled
      ? 'network-loadingFailed-canceled-with-provider-settlement'
      : 'invalid-fetch-id-after-matched-abort-and-provider-root-plus-physical-rejection',
    issues: [],
  };
}

export function validateReplacementOwnership({ acceptedAIds, acceptedBIds, finalTranslatedIds, expectedIds }) {
  const issues = [];
  const aValues = Array.isArray(acceptedAIds) ? acceptedAIds : [];
  const bValues = Array.isArray(acceptedBIds) ? acceptedBIds : [];
  const a = new Set(aValues);
  const b = new Set(bValues);
  const final = new Set(finalTranslatedIds ?? []);
  const expected = new Set(expectedIds ?? []);
  if (!a.size || !b.size || !expected.size) issues.push('replacement ownership evidence is empty');
  if (aValues.length !== a.size) issues.push('duplicate successful A acceptance events');
  if (bValues.length !== b.size) issues.push('duplicate successful B acceptance events');
  if (aValues.length !== 25 || bValues.length !== 975) issues.push('successful acceptance event counts must be A=25 and B=975');
  for (const id of a) if (b.has(id)) issues.push(`replacement wrote an A-retained target: ${id}`);
  for (const id of expected) if (!a.has(id) && !b.has(id)) issues.push(`replacement omitted target ownership: ${id}`);
  for (const id of expected) if (!final.has(id)) issues.push(`replacement final DOM misses target: ${id}`);
  for (const id of final) if (!expected.has(id)) issues.push(`replacement final DOM has unexpected target: ${id}`);
  if (a.size !== 25 || b.size !== 975 || final.size !== 1000) issues.push('replacement target counts must be A=25, B=975, final=1000');
  return { ok: issues.length === 0, issues };
}
