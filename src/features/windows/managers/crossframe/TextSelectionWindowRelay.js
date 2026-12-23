// src/features/windows/managers/crossframe/TextSelectionWindowRelay.js
// Single-owner relay for cross-frame TEXT_SELECTION_WINDOW_REQUEST routing.
//
// Ownership: WindowsManager and every bootstrap installs the relay at most once
// per frame, so each frame's postMessage listener receives every request exactly
// once. Leaf frames forward upward (accumulating child iframe offsets); the top
// frame hands the request to the registered sink, which owns window creation.
//
// Sink readiness: the top frame's windows feature is lazy-loaded, so a request
// can arrive before any sink is registered. The relay buffers a single request
// (the latest selection supersedes earlier ones) and owns exactly one in-flight
// activation attempt via the bootstrap-registered callback. When the attempt
// settles, setSink() flushes the buffered request; if the attempt settles
// WITHOUT a sink (excluded, context invalid, partial init), the pending request
// is dropped so a later request can retry with a fresh activation attempt.

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { WindowsConfig } from '../core/WindowsConfig.js';
import { adjustForDirectChild } from './coordinateUtils.js';
import { isChildFrame } from '@/utils/messaging/frameSource.js';

const logger = getScopedLogger(LOG_COMPONENTS.WINDOWS, 'TextSelectionWindowRelay');

let relayInstance = null;

function createSourceGuard(port) {
  let sequence = 0;
  let released = false;
  const pendingChecks = new Set();
  const guard = () => new Promise((resolve) => {
    if (released) {
      resolve(false);
      return;
    }
    const id = ++sequence;
    const finish = (allowed) => {
      clearTimeout(timer);
      port.removeEventListener('message', onReply);
      pendingChecks.delete(finish);
      resolve(allowed);
    };
    const onReply = ({ data }) => {
      if (data?.id === id) finish(data.allowed === true);
    };
    const timer = setTimeout(() => finish(false), 1000);
    pendingChecks.add(finish);
    try {
      port.addEventListener('message', onReply);
      port.start();
      port.postMessage(id);
    } catch {
      finish(false);
    }
  });
  guard.release = () => {
    if (released) return;
    released = true;
    pendingChecks.forEach((finish) => finish(false));
    releaseSourceGuardPort(port);
  };
  return guard;
}

function releaseSourceGuardPort(port) {
  if (!port) return;
  try {
    port.postMessage({ release: true });
  } catch {
    // The peer may already have been closed.
  }
  port.close();
}

export class TextSelectionWindowRelay {
  constructor() {
    this._isTopFrame = window === window.top;
    this._sink = null;
    this._pendingRequest = null;
    this._ensureActive = null;
    this._activationPromise = null;
    this._sourcePorts = new Set();
    this._boundHandleMessage = this._handleMessage.bind(this);
    window.addEventListener('message', this._boundHandleMessage);
    logger.debug('TextSelectionWindowRelay installed', { isTopFrame: this._isTopFrame });
  }

  static getInstance() {
    if (!relayInstance) relayInstance = new TextSelectionWindowRelay();
    return relayInstance;
  }

  /**
   * Registers the callback that ensures the windows feature is loaded when a
   * request arrives before a sink is ready (top frame only). Registered once by
   * the bootstrap; never adds a message listener.
   */
  setEnsureActive(callback) {
    this._ensureActive = callback;
  }

  /**
   * Registers the sink that owns window creation. Delivers a single buffered
   * request (if any) that arrived before this sink was ready. This flush is the
   * authoritative delivery path for an activation that is in flight: it runs
   * before the activation promise settles, so the settle-time drop check below
   * never races it.
   */
  setSink(sink) {
    this._sink = sink;
    if (sink && this._pendingRequest) {
      const pending = this._pendingRequest;
      this._pendingRequest = null;
      this._deliver(pending.data, pending.source, pending.port);
    }
  }

  /**
   * Ownership-aware sink removal: only clears when the supplied sink is still
   * the registered one, so a stale cleanup never unregisters a replacement sink.
   */
  clearSink(sink) {
    if (this._sink === sink) {
      this._sink = null;
      this._clearPendingRequest();
    }
  }

  _clearPendingRequest() {
    releaseSourceGuardPort(this._pendingRequest?.port);
    this._pendingRequest = null;
  }

  _deliver(data, source, port) {
    const guard = port ? createSourceGuard(port) : null;
    try {
      const delivery = guard
        ? this._sink(data, source, guard)
        : this._sink(data, source);
      if (guard && delivery === false) {
        guard.release();
        return false;
      } else if (guard && delivery && typeof delivery.then === 'function') {
        return delivery.then((accepted) => {
          if (accepted === false) guard.release();
        }, () => guard.release());
      }
      return delivery;
    } catch (error) {
      guard?.release();
      logger.warn('Text selection window sink delivery failed:', error.message);
      return false;
    }
  }

  postSelectionRequest(message, canSubmitSelection) {
    if (window.parent === window || (canSubmitSelection && canSubmitSelection() !== true)) return false;
    if (!canSubmitSelection) {
      window.parent.postMessage(message, '*');
      return true;
    }
    const { port1, port2 } = new MessageChannel();
    this._sourcePorts.add(port1);
    // The field stays in its source frame; only a fresh allow/deny is relayed.
    port1.onmessage = ({ data: id }) => {
      if (id?.release === true) {
        port1.close();
        this._sourcePorts.delete(port1);
        return;
      }
      if (Number.isSafeInteger(id)) port1.postMessage({ id, allowed: canSubmitSelection() === true });
    };
    try {
      window.parent.postMessage({ ...message, requiresSourceGuard: true }, '*', [port2]);
    } catch (error) {
      port1.close();
      port2.close();
      this._sourcePorts.delete(port1);
      throw error;
    }
    return true;
  }

  /**
   * Starts exactly one activation attempt. No-op while one is already in flight,
   * so concurrent requests never duplicate activation. Normalizes the callback
   * through Promise semantics: a synchronous throw or a rejection is consumed
   * (never escaping _handleMessage), the in-flight state always clears, and a
   * settle without a sink drops the pending request for a future retry.
   */
  _ensureActivation() {
    if (this._activationPromise) return;

    this._activationPromise = Promise.resolve()
      .then(() => (this._ensureActive ? this._ensureActive() : null))
      .catch((error) => {
        logger.warn('Windows feature activation attempt failed', error?.message);
      })
      .finally(() => {
        this._activationPromise = null;
        // Single-flight + atomic finalizer make stale cleanup impossible: a new
        // activation cannot start until this finalizer has run, and setSink()
        // flushes before this promise settles.
        if (!this._sink && this._pendingRequest) {
          this._clearPendingRequest();
        }
      });
  }

  _handleMessage(event) {
    const data = event.data;

    if (!data || typeof data !== 'object') return;

    if (data.type !== WindowsConfig.CROSS_FRAME.TEXT_SELECTION_WINDOW_REQUEST) {
      return;
    }
    if (!isChildFrame(event.source)) return;
    const port = data.requiresSourceGuard ? event.ports?.[0] : null;
    if (data.requiresSourceGuard && !port) return;

    const hasFragmentPosition = Number.isFinite(data.toolbarPosition?.x) &&
      Number.isFinite(data.toolbarPosition?.y);
    if (!data.selectedText || (!data.position && !(data.position === null && hasFragmentPosition))) {
      releaseSourceGuardPort(port);
      logger.warn('Invalid text selection window request', data);
      return;
    }

    if (this._isTopFrame) {
      if (this._sink) {
        this._deliver(data, event.source, port);
      } else {
        // Single-slot buffer: latest selection wins while the windows feature
        // activates. Cleared on delivery, destroy, or settle-without-sink.
        this._clearPendingRequest();
        this._pendingRequest = { data, source: event.source, port };
        this._ensureActivation();
      }
      return;
    }

    const adjustedPosition = data.position === null
      ? null
      : adjustForDirectChild(event.source, data.position);
    if (data.position && !adjustedPosition) {
      releaseSourceGuardPort(port);
      logger.debug('Dropping text selection window request: unmatched child iframe source');
      return;
    }

    const adjustedToolbarPosition = data.toolbarPosition
      ? adjustForDirectChild(event.source, data.toolbarPosition)
      : null;
    if (!data.position && !adjustedToolbarPosition) {
      releaseSourceGuardPort(port);
      logger.debug('Dropping fragment-only request: unmatched child iframe source');
      return;
    }
    const forwarded = {
      ...data,
      position: adjustedPosition,
      ...(adjustedToolbarPosition ? { toolbarPosition: adjustedToolbarPosition } : {})
    };
    try {
      if (port) window.parent.postMessage(forwarded, '*', [port]);
      else window.parent.postMessage(forwarded, '*');
      logger.debug('Forwarded text selection window request to parent frame');
    } catch (error) {
      releaseSourceGuardPort(port);
      logger.warn('Unable to forward text selection window request:', error.message);
    }
  }

  destroy() {
    window.removeEventListener('message', this._boundHandleMessage);
    this._sink = null;
    this._clearPendingRequest();
    this._sourcePorts.forEach((port) => port.close());
    this._sourcePorts.clear();
    this._ensureActive = null;
    this._activationPromise = null;
    relayInstance = null;
  }
}

export function getTextSelectionWindowRelay() {
  return TextSelectionWindowRelay.getInstance();
}

/**
 * Bootstrap wiring for the top frame: installs the relay and registers the
 * activation callback on the canonical contentScriptCore.loadFeature path. This
 * is the lifecycle/reactivation-capable path (its lazy-feature cache is cleared
 * by notifyFeatureDeactivated), used by every feature-loading consumer
 * (MainFrameCoordinator, InteractionCoordinator).
 *
 * The callback MUST return the loadFeature result: _ensureActivation() awaits it,
 * so activation stays in-flight until windowsManager is actually loaded. Without
 * the returned promise the activation settles immediately and its finally() drops
 * the buffered request while the feature is still loading.
 */
export function installTextSelectionWindowRelay(contentScriptCore) {
  const relay = getTextSelectionWindowRelay();
  relay.setEnsureActive(() => contentScriptCore?.loadFeature?.('windowsManager') ?? null);
  return relay;
}
