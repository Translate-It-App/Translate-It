// usePageTranslation - Vue composable for page translation UI
// Provides reactive state and actions for whole page translation

import { ref, computed, onMounted, onUnmounted } from 'vue';
import { sendRegularMessage } from '@/shared/messaging/core/UnifiedMessaging.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { ActionReasons, MessageContexts } from '@/shared/messaging/core/MessagingCore.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import browser from 'webextension-polyfill';

import { useTranslationStore } from '@/features/translation/stores/translation.js';
import { getPageTranslationErrorPresentation } from '@/features/page-translation/utils/PageTranslationErrorPresenter.js';

// Broadcast lifecycle events that must carry the pending session id before
// they may mutate the UI of a pending request. The other lifecycle events
// (cancel, restore, auto-restore, error reset) may omit the session id and
// are correlated by tab identity and by the session id when they carry one.
const SESSION_BOUND_EVENTS = new Set([
  MessageActions.PAGE_TRANSLATE_PROGRESS,
  MessageActions.PAGE_TRANSLATE_IDLE,
  MessageActions.PAGE_TRANSLATE_COMPLETE,
  MessageActions.PAGE_TRANSLATE_ERROR,
]);

// Message shown while a translation request is admitted.
const TRANSLATING_START_MESSAGE = 'Starting translation...';

/**
 * Composable for page translation UI
 * @returns {Object} Page translation state and actions
 */
export function usePageTranslation() {
  const translationStore = useTranslationStore();
  
  // State
  const isTranslating = ref(false);
  const isTranslated = ref(false);
  const isAutoTranslating = ref(false); // Persistent state (NEW)
  const hasManualContinuity = ref(false);
  const manualContinuityGeneration = ref(-1);
  const translatedCount = ref(0);
  const failedCount = ref(0);
  const skippedCount = ref(0);
  const totalNodes = ref(0);
  const message = ref('');
  const error = ref(null);

  const progress = computed(() => {
    if (error.value && !isTranslating.value && !isAutoTranslating.value) return 0;
    if (!totalNodes.value || totalNodes.value === 0) return 0;
    const processed = translatedCount.value + failedCount.value + skippedCount.value;
    return Math.min(100, Math.round((processed / totalNodes.value) * 100));
  });

  // Event listeners
  let progressListener = null;
  let completeListener = null;
  let errorListener = null;
  let restoreCompleteListener = null;
  let autoRestoreCompleteListener = null; // Auto-restore event (NEW)
  let cancelledListener = null;
  let resetErrorListener = null;

  // Monotonic revision for asynchronous error presentation. A newer lifecycle
  // update invalidates an in-flight presentation so a stale error cannot revive
  // state that was already cleared.
  let errorPresentationRevision = 0;

  // The tab id that the most recent translatePage() request was issued against.
  // Completions and errors from other tabs must not supersede or suppress the
  // pending failure of this request.
  let lastTranslateTabId = null;

  // Session id of the translation request currently awaiting its terminal event.
  let pendingRequestSessionId = null;

  // Whether the current command response has resolved.
  let commandResponseReceived = false;

  // Whether a UI-initiated request is awaiting its terminal lifecycle event.
  let hasPendingRequest = false;

  // Lifecycle events that arrive before the command reply for a pending request.
  // They are correlated against the background's authoritative identity before
  // being applied.
  let pendingLifecycleEvents = [];
  let replayingFatalSessionId = null;

  // Ownership token of the translate request that is awaiting its response.
  // Restore, a tab change, or a newer request supersedes it; the request's own
  // START lifecycle does not.
  let translateRequestOwnership = 0;

  // Displayed UI tab, resolved from authoritative browser tab context.
  let activeTabId = null;
  let activeTabResolution = null;
  let activeTabVersion = 0;
  let statusRefreshToken = 0;
  let lifecycleStateRevision = 0;
  let refreshAfterTabResolution = false;
  let restrictedPageGeneration = null;
  let restrictedPageLatched = false;
  let restrictedPageTabId = null;
  let restrictedPageScope = null;
  let restrictedPageUrl = null;

  function applyManualContinuity(data) {
    const generation = data?.manualContinuityGeneration;
    if (!Number.isSafeInteger(generation) || generation < 0 || generation < manualContinuityGeneration.value) return;
    if (data.hasManualContinuity !== true && data.hasManualContinuity !== false) return;
    manualContinuityGeneration.value = generation;
    hasManualContinuity.value = data.hasManualContinuity;
  }

  // Aggregate revisions are ordered independently for each tab and document.
  const aggregateStreamsByTab = new Map();
  const pendingDocumentTransitions = new Map();
  const earlyDocumentCandidates = new Map();
  const retiredAggregateScopesByTab = new Map();
  const MAX_EARLY_DOCUMENT_EVENTS = 20;

  function applyStartEvent(data) {
    errorPresentationRevision++;
    applyManualContinuity(data);
    isTranslating.value = true;
    if (data?.isAggregated) {
      if (data.isTranslated !== undefined) isTranslated.value = !!data.isTranslated;
      else if (data.translatedCount !== undefined) isTranslated.value = data.translatedCount > 0;
      if (data.isAutoTranslating !== undefined) isAutoTranslating.value = !!data.isAutoTranslating;
      if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
      if (data.failedCount !== undefined) failedCount.value = data.failedCount;
      if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
      if (data.totalCount !== undefined) totalNodes.value = data.totalCount;
    } else {
      isTranslated.value = false;
      if (data?.isAutoTranslating !== undefined) isAutoTranslating.value = !!data.isAutoTranslating;
      translatedCount.value = 0;
      failedCount.value = 0;
      skippedCount.value = 0;
      totalNodes.value = 0;
    }
    error.value = null;
    message.value = TRANSLATING_START_MESSAGE;
  }

  // Explicitly terminated or superseded sessions cannot restore UI state.
  const suppressedSessionIds = new Set();
  const acceptedFatalSessionIds = new Set();
  function suppressSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    suppressedSessionIds.add(sessionId);
    while (suppressedSessionIds.size > 20) {
      suppressedSessionIds.delete(suppressedSessionIds.values().next().value);
    }
  }

  function rememberAcceptedFatalSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    acceptedFatalSessionIds.add(sessionId);
    while (acceptedFatalSessionIds.size > 20) {
      acceptedFatalSessionIds.delete(acceptedFatalSessionIds.values().next().value);
    }
  }

  // A delayed START for a settled session must not re-enter Translating, while
  // later lifecycle updates for that session may still carry final state.
  const settledSessionIds = new Set();
  function markSessionSettled(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    settledSessionIds.add(sessionId);
    while (settledSessionIds.size > 20) {
      settledSessionIds.delete(settledSessionIds.values().next().value);
    }
  }

  // Completed sessions can keep publishing lazy progress until explicitly superseded.
  const completedSessionIds = new Set();
  function supersedeCompletedSessions() {
    for (const sessionId of completedSessionIds) suppressSession(sessionId);
    completedSessionIds.clear();
  }

  let owningWindowId = null;
  let windowResolution = null;
  const queuedActivations = [];
  const MAX_QUEUED_ACTIVATIONS = 20;

  function applyTabChange(activeInfo) {
    translateRequestOwnership++;
    clearEarlyDocumentEvents();
    if (Number.isInteger(activeInfo?.tabId)) {
      if (activeInfo.tabId !== activeTabId) {
        hasManualContinuity.value = false;
        manualContinuityGeneration.value = -1;
        releaseRestrictedPage();
      }
      activeTabId = activeInfo.tabId;
      activeTabVersion++;
      const transition = pendingDocumentTransitions.get(activeInfo.tabId);
      if (transition
        && transition.priorScope === (aggregateStreamsByTab.get(activeInfo.tabId)?.scope ?? null)) {
        transition.confirmed = true;
      }
    }
    supersedeCompletedSessions();
    if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
    for (const event of pendingLifecycleEvents) {
      const id = event?.data?.sessionId;
      if (typeof id === 'string' && id) suppressSession(id);
    }
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;
    refreshStatus();
  }

  function resolveOwningWindow() {
    if (Number.isInteger(owningWindowId)) return Promise.resolve(owningWindowId);
    if (windowResolution) return windowResolution;
    windowResolution = browser.windows.getCurrent().then((currentWindow) => {
      if (!Number.isInteger(currentWindow?.id)) return null;
      owningWindowId = currentWindow.id;
      const latest = queuedActivations
        .filter(({ info }) => info.windowId === owningWindowId)
        .at(-1);
      queuedActivations.length = 0;
      if (latest?.ownership === translateRequestOwnership) {
        applyTabChange(latest.info);
      } else if (
        latest
        && activeTabVersion === latest.activeTabVersion
        && activeTabId === latest.priorActiveTabId
        && Number.isInteger(latest.info.tabId)
      ) {
        if (latest.info.tabId !== activeTabId) {
          hasManualContinuity.value = false;
          manualContinuityGeneration.value = -1;
          releaseRestrictedPage();
        }
        activeTabId = latest.info.tabId;
        activeTabVersion++;
      }
      return owningWindowId;
    }).catch(() => null).finally(() => {
      windowResolution = null;
    });
    return windowResolution;
  }

  async function resolveActiveTabId() {
    if (activeTabId !== null) return activeTabId;
    if (activeTabResolution) return activeTabResolution;
    const version = activeTabVersion;
    activeTabResolution = (async () => {
      try {
        const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (version === activeTabVersion && activeTabId === null && Number.isInteger(activeTab?.id)) {
          activeTabId = activeTab.id;
          if (refreshAfterTabResolution) {
            refreshAfterTabResolution = false;
            void refreshStatus();
          }
        }
      } catch {
        // Ignore; tab switches/mount resolution may retry.
      } finally {
        activeTabResolution = null;
      }
      return activeTabId;
    })();
    return activeTabResolution;
  }

  function applyRestrictedPageState(response) {
    const restrictedMessage = response?.message || 'Feature not available on this page';

    hasManualContinuity.value = false;
    const responseGeneration = response?.manualContinuityGeneration;
    if (Number.isSafeInteger(responseGeneration) && responseGeneration >= 0
      && responseGeneration >= manualContinuityGeneration.value) {
      manualContinuityGeneration.value = responseGeneration;
      hasManualContinuity.value = false;
    }
    restrictedPageGeneration = manualContinuityGeneration.value;
    restrictedPageLatched = true;
    restrictedPageTabId = Number.isInteger(response?.tabId) ? response.tabId : activeTabId;
    restrictedPageScope = typeof response?.aggregateScope === 'string'
      ? response.aggregateScope
      : aggregateStreamsByTab.get(restrictedPageTabId)?.scope ?? null;
    restrictedPageUrl = typeof response?.currentUrl === 'string'
      ? response.currentUrl
      : aggregateStreamsByTab.get(restrictedPageTabId)?.url ?? null;
    isTranslating.value = false;
    isTranslated.value = false;
    isAutoTranslating.value = false;
    translatedCount.value = 0;
    failedCount.value = 0;
    skippedCount.value = 0;
    totalNodes.value = 0;
    error.value = null;
    message.value = restrictedMessage;
  }

  function canApplyLifecycle(action, data) {
    const generation = data?.manualContinuityGeneration;
    if (Number.isSafeInteger(generation) && generation >= 0 && generation < manualContinuityGeneration.value) return false;
    if (!restrictedPageLatched) return true;
    if (action !== MessageActions.PAGE_TRANSLATE_START) return false;
    if (Number.isSafeInteger(generation)) return generation > restrictedPageGeneration;
    const tabId = Number.isInteger(data?.tabId) ? data.tabId : null;
    if (tabId === null) return false;
    if (tabId !== restrictedPageTabId) return tabId === activeTabId;
    const transition = pendingDocumentTransitions.get(tabId);
    return !!transition?.confirmed && transition.url === data.topLevelUrl;
  }

  function releaseRestrictedPage() {
    restrictedPageLatched = false;
    restrictedPageGeneration = null;
    restrictedPageTabId = null;
    restrictedPageScope = null;
    restrictedPageUrl = null;
  }


  /**
   * Fetch current translation status from the active tab
   */
  async function refreshStatus() {
    errorPresentationRevision++;
    const refreshToken = ++statusRefreshToken;
    const requestOwnership = translateRequestOwnership;
    const lifecycleRevision = lifecycleStateRevision;
    const tabVersion = activeTabVersion;
    const requestedTabId = activeTabId;
    const aggregateStreamsAtRequest = new Map(aggregateStreamsByTab);
    try {
      const result = await sendRegularMessage({
        action: MessageActions.PAGE_TRANSLATE_GET_STATUS,
        context: MessageContexts.PAGE_TRANSLATION_UI,
      });

      if (
        refreshToken !== statusRefreshToken
        || requestOwnership !== translateRequestOwnership
        || tabVersion !== activeTabVersion
        || lifecycleRevision !== lifecycleStateRevision
        || (requestedTabId !== null && requestedTabId !== activeTabId)
        || (requestedTabId !== null && Number.isInteger(result?.tabId) && result.tabId !== requestedTabId)
      ) return;

      if (result && result.success) {
        if (result.isAggregated && hasValidAggregateRevision(result)) {
          const tabId = Number.isInteger(result.tabId) ? result.tabId : requestedTabId ?? activeTabId;
          if (tabId === null) refreshAfterTabResolution = true;
          if (tabId !== null) {
            const current = aggregateStreamsByTab.get(tabId);
            if (current && current.scope !== result.aggregateScope && aggregateStreamsAtRequest.get(tabId) !== current) return;
            const transition = pendingDocumentTransitions.get(tabId);
            if (transition && result.currentUrl !== transition.url) return;
            if (current?.scope === result.aggregateScope && result.aggregateRevision < current.revision) return;
            aggregateStreamsByTab.set(tabId, current?.scope === result.aggregateScope
              ? {
                scope: current.scope,
                revision: Math.max(current.revision, result.aggregateRevision),
                url: typeof result.currentUrl === 'string' ? result.currentUrl : current.url,
              }
              : { scope: result.aggregateScope, revision: result.aggregateRevision, url: result.currentUrl });
            if (transition && result.currentUrl === transition.url) {
              pendingDocumentTransitions.delete(tabId);
            }
          }
        }
        if (!result.isAggregated || hasValidAggregateRevision(result)) {
          applyManualContinuity(result);
        }
        releaseRestrictedPage();
        isTranslated.value = result.isTranslated || false;
        isTranslating.value = result.isTranslating || false;
        isAutoTranslating.value = result.isAutoTranslating || false;
        
        // Update progress if available
        if (result.translatedCount !== undefined) {
          translatedCount.value = result.translatedCount;
        }
        if (result.failedCount !== undefined) {
          failedCount.value = result.failedCount;
        }
        if (result.skippedCount !== undefined) {
          skippedCount.value = result.skippedCount;
        }
        if (result.totalCount !== undefined) {
          totalNodes.value = result.totalCount;
        }
      } else if (result?.isRestrictedPage) {
        applyRestrictedPageState(result);
      } else {
        // Reset state if we can't get status (e.g. restricted page)
        isTranslated.value = false;
        isTranslating.value = false;
        isAutoTranslating.value = false;
      }
    } catch {
      if (
        refreshToken !== statusRefreshToken
        || requestOwnership !== translateRequestOwnership
        || tabVersion !== activeTabVersion
        || lifecycleRevision !== lifecycleStateRevision
        || (requestedTabId !== null && requestedTabId !== activeTabId)
      ) return;
      // Content script might not be injected or ready
      isTranslated.value = false;
      isTranslating.value = false;
      isAutoTranslating.value = false;
    }
  }

  /**
   * Translate the current page
   * @param {Object} data Optional data to pass to the translation message (e.g. { isAuto: true })
   */
  async function translatePage(data = {}) {
    if (isTranslating.value) {
      return;
    }

    // A new translation session invalidates any pending error presentation and
    // supersedes an older request that is still awaiting its response.
    errorPresentationRevision++;
    supersedeCompletedSessions();
    translateRequestOwnership++;
    clearEarlyDocumentEvents();
    const ownership = translateRequestOwnership;
    // A superseded request must not overwrite a newer request's tab identity or dispatch.
    if (ownership !== translateRequestOwnership) return;
    if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    commandResponseReceived = false;
    hasPendingRequest = true;
    pendingLifecycleEvents = [];

    try {
      // Determine synced provider if any
      const syncedProvider = translationStore.ephemeralSync.page && translationStore.selectedProvider
        ? translationStore.selectedProvider
        : null;

      const result = await sendRegularMessage({
        action: MessageActions.PAGE_TRANSLATE,
        data: { 
          ...data,
          provider: syncedProvider // اضافه کردن پرووایدرِ همگام‌سازی شده
        },
        context: MessageContexts.PAGE_TRANSLATION_UI,
      }, {
        returnFailureResponse: true,
      });

      // Verify ownership right after the response: a superseded request must not
      // change UI state and must not cancel a pending error of the current
      // session.
      if (ownership !== translateRequestOwnership) return;

      commandResponseReceived = true;

      if (Number.isInteger(result?.targetTabId)) {
        lastTranslateTabId = result.targetTabId;
      }
      const responseSessionId = typeof result?.messageId === 'string' && result.messageId.length > 0
        ? result.messageId
        : (typeof result?.sessionId === 'string' && result.sessionId.length > 0
          ? result.sessionId
          : (typeof result?.responses?.[0]?.messageId === 'string' && result.responses[0].messageId.length > 0
            ? result.responses[0].messageId
            : (typeof result?.responses?.[0]?.sessionId === 'string' && result.responses[0].sessionId.length > 0
              ? result.responses[0].sessionId
              : null)));
      if (responseSessionId) {
        if (pendingRequestSessionId && pendingRequestSessionId !== responseSessionId) {
          suppressSession(pendingRequestSessionId);
        }
        pendingRequestSessionId = responseSessionId;
      }

      // Every frame that settled silently must be marked, even when another
      // frame's failure is the canonical one: a delayed START for such a
      // session must not re-enter the Translating state, while a late IDLE for
      // the same session still reports the final counts and translated state.
      for (const frameResponse of result.responses || []) {
        if (frameResponse?.success === false && frameResponse?.reason === ActionReasons.SILENT_ERROR) {
          markSessionSettled(frameResponse.messageId);
        }
      }

      const events = pendingLifecycleEvents;
      pendingLifecycleEvents = [];
      // A UI that was already translating belongs to another session; only the
      // Translating state this request's own START admission introduces may be
      // settled by the command response.
      const translatingBeforeReplay = isTranslating.value;
      let replayedFatalError = false;
      for (const event of events) {
        const eventData = event.data || {};
        const eventSessionId = typeof eventData.sessionId === 'string' && eventData.sessionId.length > 0 ? eventData.sessionId : null;
        const suppressed = eventSessionId && suppressedSessionIds.has(eventSessionId);
        // Without an authoritative identity from the command response the
        // buffered events cannot be correlated with the pending request.
        const hasAuthoritativeIdentity = lastTranslateTabId !== null || pendingRequestSessionId !== null;
        if (suppressed || !hasAuthoritativeIdentity) continue;

        if (event.action === MessageActions.PAGE_TRANSLATE_START) {
          // START only changes translating state; terminal correlation is not
          // required for it.
          if (eventSessionId && settledSessionIds.has(eventSessionId)) continue;
          const eventTabId = Number.isInteger(eventData.tabId) ? eventData.tabId : null;
          const tabMatches = !Number.isInteger(eventTabId) || !lastTranslateTabId || eventTabId === lastTranslateTabId;
          const aggregateFrameStart = eventData.isAggregated === true
            && hasValidAggregateRevision(eventData)
            && eventTabId !== null
            && eventTabId === lastTranslateTabId
            && eventSessionId !== null;
          const sessionMatches = !pendingRequestSessionId
            || eventSessionId === pendingRequestSessionId
            || aggregateFrameStart;
          if (!tabMatches || !sessionMatches) continue;
          if (!acceptLifecycleRevision(eventData, event.action)) continue;
          applyStartEvent(eventData);
          continue;
        }

        if (evaluateEventOwnership(eventData, event.action) !== EVENT_APPLY) continue;
        if (!acceptLifecycleRevision(eventData, event.action)) continue;
        if (event.action === MessageActions.PAGE_TRANSLATE_ERROR && eventData.isFatal === true) {
          replayedFatalError = true;
        }
        replayingFatalSessionId = eventSessionId;
        try {
          applyLifecycleEvent(event.action, eventData);
        } finally {
          replayingFatalSessionId = null;
        }
      }

      if (result?.isRestrictedPage) {
        if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
        lastTranslateTabId = null;
        pendingRequestSessionId = null;
        hasPendingRequest = false;
        pendingLifecycleEvents = [];
        commandResponseReceived = false;
        applyRestrictedPageState(result);
        return;
      }

      if (result?.success === false) {
        if (replayedFatalError) return;

        if ([
          ActionReasons.USER_CANCELLED,
          ActionReasons.SILENT_ERROR,
          ActionReasons.BUSY_OR_DONE,
          ActionReasons.NOT_SUITABLE,
        ].includes(result.reason)) {
          const settledSessionId = pendingRequestSessionId;
          if (result.reason === ActionReasons.SILENT_ERROR) {
            // The request ended silently. Mark its session so a delayed START
            // cannot re-enter the Translating state, while a late IDLE for the
            // same session still reports the final counts and translated state.
            markSessionSettled(settledSessionId);
          } else if (settledSessionId) {
            suppressSession(settledSessionId);
          }
          lastTranslateTabId = null;
          pendingRequestSessionId = null;
          hasPendingRequest = false;
          pendingLifecycleEvents = [];
          commandResponseReceived = false;
          if (result.reason === ActionReasons.SILENT_ERROR && !translatingBeforeReplay) {
            // The request was admitted (a START was published) and then ended
            // silently. The IDLE that normally follows can be lost with the
            // frame-lifecycle relay, so the response settles the Translating
            // state this request introduced instead of relying on that event.
            isTranslating.value = false;
            if (message.value === TRANSLATING_START_MESSAGE) message.value = '';
          }
          return;
        }

        // The failure belongs to the current request: capture the revision now so
        // the request's own START lifecycle cannot suppress it.
        const revision = ++errorPresentationRevision;
        const displayError = await getPageTranslationErrorPresentation({
          error: result.error || result.message,
          errorDetails: result.errorDetails,
          errorType: result.errorType,
        });
        // The request must still own the lifecycle across the presentation await.
        if (ownership !== translateRequestOwnership) return;
        if (revision !== errorPresentationRevision) return;
        if (displayError) {
          error.value = displayError;
          message.value = `Error: ${displayError.message}`;
        }
        // Terminal after presentation (or silent path): keep ownership until the
        // async presentation boundary so foreign events cannot suppress it.
        if (ownership === translateRequestOwnership) {
          if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
          lastTranslateTabId = null;
          pendingRequestSessionId = null;
          hasPendingRequest = false;
          pendingLifecycleEvents = [];
          commandResponseReceived = false;
        }
        return;
      }

      if (!result?.success) throw new Error(result?.reason || 'Translation failed');
      releaseRestrictedPage();
    } catch (e) {
      // A superseded request must not change UI state and must not cancel a
      // pending error of the current session.
      if (ownership !== translateRequestOwnership) return;

      commandResponseReceived = true;
      if (Number.isInteger(e?.targetTabId)) {
        lastTranslateTabId = e.targetTabId;
      }
      // Replay buffered events if transport failure provided authoritative
      // target identity; a thrown transport failure does not mean the command
      // completed successfully.
      const events = pendingLifecycleEvents;
      pendingLifecycleEvents = [];
      const targetTabId = lastTranslateTabId;
      const correlatedStarts = new Set(events
        .filter(({ action, data }) => action === MessageActions.PAGE_TRANSLATE_START
          && Number.isInteger(targetTabId)
          && data?.tabId === targetTabId
          && typeof data?.sessionId === 'string'
          && !suppressedSessionIds.has(data.sessionId))
        .map(({ data }) => data.sessionId));
      let replayedError = false;
      if (Number.isInteger(targetTabId)) {
        let replayOwnership = ownership;
        try {
          for (const event of events) {
            if (translateRequestOwnership !== replayOwnership) return;
            const eventData = event.data || {};
            if (event.action === MessageActions.PAGE_TRANSLATE_START
              || eventData.tabId !== targetTabId
              || !correlatedStarts.has(eventData.sessionId)
              || suppressedSessionIds.has(eventData.sessionId)) continue;
            // The matching START is correlation evidence only; transport failure
            // must not admit a new translation session by itself.
            if (pendingRequestSessionId && pendingRequestSessionId !== eventData.sessionId) continue;
            pendingRequestSessionId = eventData.sessionId;
            replayingFatalSessionId = eventData.sessionId;
            if (evaluateEventOwnership(eventData, event.action) !== EVENT_APPLY) continue;
            if (!acceptLifecycleRevision(eventData, event.action)) continue;
            if (event.action === MessageActions.PAGE_TRANSLATE_ERROR) {
              replayedError = true;
              await applyLifecycleEvent(event.action, eventData);
            } else {
              applyLifecycleEvent(event.action, eventData);
            }
            // Fatal auto-restore is an internal ownership transition for this same session.
            if (event.action === MessageActions.PAGE_AUTO_RESTORE_COMPLETE
              && eventData.fatalErrorAutoRestore === true
              && replayingFatalSessionId === eventData.sessionId) {
              replayOwnership = translateRequestOwnership;
            }
            if (translateRequestOwnership !== replayOwnership) return;
          }
        } finally {
          replayingFatalSessionId = null;
        }
      }
      // Preserve lifecycle state; only update presentation for real failures.
      if (e.message !== 'silent_error' && !replayedError) {
        // The failure belongs to the current request: capture the revision now so
        // the request's own START lifecycle cannot suppress it.
        const revision = ++errorPresentationRevision;
        const displayError = await getPageTranslationErrorPresentation({ error: e });
        // The request must still own the lifecycle across the presentation await.
        if (ownership !== translateRequestOwnership) return;
        if (revision !== errorPresentationRevision) return;
        if (displayError) {
          error.value = displayError;
          message.value = `Error: ${displayError.message}`;
        }
      }
      // Terminal after presentation (or silent path): do not replay terminal
      // success ownership on transport failure.
      if (ownership === translateRequestOwnership) {
        if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
        lastTranslateTabId = null;
        pendingRequestSessionId = null;
        hasPendingRequest = false;
        pendingLifecycleEvents = [];
        commandResponseReceived = false;
      }
    }
  }

  /**
   * Restore original page content
   */
  async function restorePage() {
    // We don't set isTranslating = true here to avoid showing the loading spinner 
    // during the fast restoration process.
    errorPresentationRevision++;
    translateRequestOwnership++;
    clearEarlyDocumentEvents();
    supersedeCompletedSessions();
    if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;
    isAutoTranslating.value = false;
    message.value = 'Restoring original content...';
    error.value = null;

    try {
      const result = await sendRegularMessage({
        action: MessageActions.PAGE_RESTORE,
        context: MessageContexts.PAGE_TRANSLATION_UI,
      });

      if (result?.isRestrictedPage) {
        applyRestrictedPageState(result);
        return;
      }

      if (result.success) {
        releaseRestrictedPage();
        isTranslated.value = false;
        isAutoTranslating.value = false;
        message.value = `Restored ${result.restoredCount} elements`;
        translatedCount.value = 0;
        failedCount.value = 0;
        skippedCount.value = 0;
        totalNodes.value = 0;
      } else {
        throw new Error(result.reason || 'Restore failed');
      }
    } catch {
      error.value = 'Restore failed';
      message.value = 'Restore failed';
    }
  }

  /**
   * Stop auto-translation (persistence)
   */
  async function stopAutoTranslation() {
    // Stopping the session is a terminal lifecycle state: it supersedes a
    // still-pending request failure and invalidates a pending error presentation.
    translateRequestOwnership++;
    clearEarlyDocumentEvents();
    errorPresentationRevision++;
    supersedeCompletedSessions();
    if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;
    const stopOwnership = translateRequestOwnership;
    const lifecycleRevision = lifecycleStateRevision;
    try {
      const result = await sendRegularMessage({
        action: MessageActions.PAGE_TRANSLATE_STOP_AUTO,
        context: MessageContexts.PAGE_TRANSLATION_UI,
      });

      if (stopOwnership !== translateRequestOwnership || lifecycleRevision !== lifecycleStateRevision) return;
      if (result?.isRestrictedPage) {
        applyRestrictedPageState(result);
        return;
      }

      const revokedGeneration = result?.manualContinuityGeneration;
      const hasCommittedRevoke = result?.hasManualContinuity === false
        && Number.isSafeInteger(revokedGeneration)
        && revokedGeneration >= 0
        && revokedGeneration >= manualContinuityGeneration.value;
      if (hasCommittedRevoke) {
        releaseRestrictedPage();
        applyManualContinuity(result);
      } else if (result?.success !== true || revokedGeneration !== undefined || hasManualContinuity.value) {
        error.value = 'Unable to confirm that auto-translation was stopped';
        message.value = error.value;
        return;
      }

      if (result?.success === false && hasCommittedRevoke) {
        error.value = 'Stop committed, but cancellation delivery was incomplete';
        message.value = error.value;
        return;
      }

      if (result?.success === true) {
        const frames = Array.isArray(result.responses) ? result.responses : [];
        const deliveryComplete = !Array.isArray(result.frames)
          || (result.frames.length > 0 && result.frames.every((frame) => frame?.success === true));
        const aggregateValue = (field) => {
          if (result[field] !== undefined) return result[field];
          if (!deliveryComplete) return undefined;
          const values = frames.map((frame) => frame[field]).filter((value) => typeof value === 'number');
          return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
        };
        const frameTranslated = frames.some((frame) => frame.isTranslated === true)
          || frames.some((frame) => typeof frame.translatedCount === 'number' && frame.translatedCount > 0);
        const hasFrameTranslationState = deliveryComplete && frames.some((frame => frame.isTranslated !== undefined || frame.translatedCount !== undefined));
        const translated = aggregateValue('translatedCount');
        const failed = aggregateValue('failedCount');
        const skipped = aggregateValue('skippedCount');
        const reportedTranslation = result.isTranslated ?? (hasFrameTranslationState ? frameTranslated : undefined);
        const isStillTranslated = translated !== undefined ? translated > 0 || reportedTranslation === true : reportedTranslation;
        if (isStillTranslated !== undefined) isTranslated.value = !!isStillTranslated;
        if (translated !== undefined) translatedCount.value = translated;
        if (failed !== undefined) failedCount.value = failed;
        if (skipped !== undefined) skippedCount.value = skipped;
        if (deliveryComplete) {
          isAutoTranslating.value = false;
          isTranslating.value = false;
          message.value = 'Auto-translation stopped';
        } else {
          error.value = 'Stop committed, but cancellation delivery was incomplete';
          message.value = error.value;
        }
      } else {
        error.value = 'Unable to confirm that auto-translation was stopped';
        message.value = error.value;
      }
    } catch {
      if (stopOwnership !== translateRequestOwnership || lifecycleRevision !== lifecycleStateRevision) return;
      error.value = 'Unable to confirm that auto-translation was stopped';
      message.value = error.value;
    }
  }

  /**
   * Cancel ongoing translation
   */
  function cancelTranslation() {
    if (isTranslating.value || hasPendingRequest) {
      // A direct cancellation is a terminal lifecycle state: it supersedes a
      // still-pending request failure and invalidates a pending error
      // presentation.
      translateRequestOwnership++;
      clearEarlyDocumentEvents();
      errorPresentationRevision++;
      supersedeCompletedSessions();
      if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
      for (const event of pendingLifecycleEvents) {
        const id = event?.data?.sessionId;
        if (typeof id === 'string' && id) suppressSession(id);
      }
      lastTranslateTabId = null;
      pendingRequestSessionId = null;
      hasPendingRequest = false;
      pendingLifecycleEvents = [];
      commandResponseReceived = false;
      sendRegularMessage({
        action: MessageActions.PAGE_TRANSLATE,
        data: { cancel: true },
        context: MessageContexts.PAGE_TRANSLATION_UI,
      });
      isTranslating.value = false;
      isAutoTranslating.value = false;
      translatedCount.value = 0;
      failedCount.value = 0;
      skippedCount.value = 0;
      message.value = 'Translation cancelled';
    }
  }

  /**
   * Update progress
   */
  function updateProgress(data) {
    applyManualContinuity(data);
    if (data?.manualContinuityRevoked === true) return;
    // A newer accepted lifecycle update supersedes a pending error presentation.
    // Internal state-sync updates belong to the current error flow and must not
    // suppress their own error.
    if (!data?.isInternal) {
      errorPresentationRevision++;
    }

    if (data.status === 'error') {
      isTranslating.value = false;
      isAutoTranslating.value = false;
      return;
    }

    // IDLE means active processing stopped, but we might still be in Auto mode
    if (data.status === 'idle') {
      isTranslating.value = false;
      pendingRequestSessionId = null;
    }

    if (data.translated !== undefined) {
      translatedCount.value = data.translated;
    } else if (data.translatedCount !== undefined) {
      translatedCount.value = data.translatedCount;
    }

    if (data.failed !== undefined) {
      failedCount.value = data.failed;
    } else if (data.failedCount !== undefined) {
      failedCount.value = data.failedCount;
    }

    if (data.skipped !== undefined) {
      skippedCount.value = data.skipped;
    } else if (data.skippedCount !== undefined) {
      skippedCount.value = data.skippedCount;
    }

    if (data.total !== undefined) {
      totalNodes.value = data.total;
    } else if (data.totalCount !== undefined) {
      totalNodes.value = data.totalCount;
    }

    if (data.message !== undefined) {
      message.value = data.message;
    }
    
    // Update state flags if provided
    if (data.isTranslating !== undefined) {
      isTranslating.value = !!data.isTranslating;
    }
    if (data.isTranslated !== undefined) {
      isTranslated.value = !!data.isTranslated;
    }
    if (data.isAutoTranslating !== undefined) {
      isAutoTranslating.value = !!data.isAutoTranslating;
    }
  }

  /**
   * Handle translation complete
   */
  function handleComplete(data) {
    applyManualContinuity(data);
    errorPresentationRevision++;
    const isActiveAggregate = data?.isAggregated === true && (
      data.isTranslating === true || data.isAutoTranslating === true
    );
    const sessionId = typeof data?.sessionId === 'string'
      ? data.sessionId
      : (data?.isAggregated ? null : pendingRequestSessionId);
    if (sessionId) {
      markSessionSettled(sessionId);
      completedSessionIds.add(sessionId);
      while (completedSessionIds.size > 20) {
        completedSessionIds.delete(completedSessionIds.values().next().value);
      }
    }

    if (isActiveAggregate) {
      // A frame completed, but the aggregate still owns the page-wide request.
      if (data.isTranslating !== undefined) isTranslating.value = !!data.isTranslating;
      if (data.isTranslated !== undefined) isTranslated.value = !!data.isTranslated;
      else if (data.translatedCount !== undefined) isTranslated.value = data.translatedCount > 0;
      if (data.isAutoTranslating !== undefined) isAutoTranslating.value = !!data.isAutoTranslating;
      if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
      if (data.failedCount !== undefined) failedCount.value = data.failedCount;
      if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
      if (data.totalNodes !== undefined) totalNodes.value = data.totalNodes;
      else if (data.totalCount !== undefined) totalNodes.value = data.totalCount;
      return;
    }

    // An accepted completion is a terminal lifecycle state: it supersedes a
    // still-pending request failure.
    translateRequestOwnership++;
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;
    isTranslating.value = false;
    const isMainFrame = typeof window !== 'undefined' && window.self === window.top;

    // Skip empty/invalid messages - they might come from iframes or initialization
    // BUT: process if it is aggregated as it represents the whole page state
    // OR: if we are in the main frame/popup context
    if (!data.isAggregated && !isMainFrame && (!data || (data.translatedCount === 0 && data.failedCount === 0 && !data.skippedCount && !data.isTranslated))) {
      // Refresh status to get accurate state from content script
      refreshStatus().catch(() => {});
      return;
    }

    // Determine isTranslated from data
    if (data.isTranslated !== undefined) {
      isTranslated.value = !!data.isTranslated;
    } else if (data.translatedCount !== undefined) {
      isTranslated.value = data.translatedCount > 0;
    } else {
      // Backward compatibility: assume translation completed
      isTranslated.value = true;
    }

    // Only update isAutoTranslating if it's explicitly provided in the message
    if (data.isAutoTranslating !== undefined) {
      isAutoTranslating.value = !!data.isAutoTranslating;
    }

    if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
    if (data.failedCount !== undefined) failedCount.value = data.failedCount;
    if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
    if (data.totalNodes !== undefined) totalNodes.value = data.totalNodes;
    else if (data.totalCount !== undefined) totalNodes.value = data.totalCount;
  }

  /**
   * Handle translation error
   */
  async function handleError(data) {
    applyManualContinuity(data);
    const revision = ++errorPresentationRevision;
    const sessionId = typeof data?.sessionId === 'string'
      ? data.sessionId
      : (data?.isAggregated ? null : pendingRequestSessionId);
    const isActiveAggregate = data?.isAggregated === true && (
      data.isTranslating === true
      || data.isAutoTranslating === true
    );

    if (data?.isAggregated === true) {
      // Aggregate lifecycle state is authoritative even when a frame error is
      // only presentation-worthy and other frames remain active.
      if (data.isTranslating !== undefined) isTranslating.value = !!data.isTranslating;
      if (data.isAutoTranslating !== undefined) isAutoTranslating.value = !!data.isAutoTranslating;
      if (data.isTranslated !== undefined) isTranslated.value = !!data.isTranslated;
      else if (data.translatedCount !== undefined) isTranslated.value = data.translatedCount > 0;
      if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
      if (data.failedCount !== undefined) failedCount.value = data.failedCount;
      if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
      if (data.totalCount !== undefined) totalNodes.value = data.totalCount;
    }
    if (isActiveAggregate && data.isFatal === true && sessionId) suppressSession(sessionId);

    const displayError = await getPageTranslationErrorPresentation(data);
    if (revision !== errorPresentationRevision) return;
    if (!displayError) return;

    if (isActiveAggregate) {
      error.value = displayError;
      message.value = `Error: ${displayError.message}`;
      return;
    }

    // The error resolves the pending request: no pending identity remains.
    if (sessionId && (!isActiveAggregate || data.isFatal !== false)) suppressSession(sessionId);
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;

    isTranslating.value = false;
    isAutoTranslating.value = false;

    // Apply the stopped-state counts published by the error event so the UI
    // reflects partial translations without waiting for a status refresh.
    if (data.isTranslated !== undefined) {
      isTranslated.value = !!data.isTranslated;
    } else if (data.translatedCount !== undefined) {
      isTranslated.value = data.translatedCount > 0;
    }

    if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
    if (data.failedCount !== undefined) failedCount.value = data.failedCount;
    if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
    if (data.totalCount !== undefined) totalNodes.value = data.totalCount;

    error.value = displayError;
    message.value = `Error: ${displayError.message}`;
  }

  /**
   * Handle restore complete
   */
  function handleRestoreComplete(data) {
    errorPresentationRevision++;
    hasManualContinuity.value = false;
    translateRequestOwnership++;
    supersedeCompletedSessions();
    if (typeof data?.sessionId === 'string') suppressSession(data.sessionId);
    isTranslating.value = false;
    isTranslated.value = false;
    isAutoTranslating.value = false;
    translatedCount.value = 0;
    failedCount.value = 0;
    skippedCount.value = 0;
    totalNodes.value = 0;
    message.value = `Restore complete! ${data.restoredCount} elements restored`;
  }

  /**
   * Handle auto-restore complete (just stopped auto-translation)
   */
  function handleAutoRestoreComplete(data) {
    applyManualContinuity(data);
    const followsFatalError = data?.fatalErrorAutoRestore === true;
    if (!followsFatalError) errorPresentationRevision++;
    if (!followsFatalError && typeof data?.sessionId === 'string') suppressSession(data.sessionId);
    if (data?.isAggregated === true) {
      if (data.isAutoTranslating !== undefined) isAutoTranslating.value = !!data.isAutoTranslating;
      if (data.isTranslating !== undefined) isTranslating.value = !!data.isTranslating;
      if (data.isTranslated !== undefined) isTranslated.value = !!data.isTranslated;
      else if (data.translatedCount !== undefined || data.translated !== undefined) {
        isTranslated.value = (data.translatedCount ?? data.translated) > 0;
      }
      if (data.translated !== undefined) translatedCount.value = data.translated;
      else if (data.translatedCount !== undefined) translatedCount.value = data.translatedCount;
      if (data.failed !== undefined) failedCount.value = data.failed;
      else if (data.failedCount !== undefined) failedCount.value = data.failedCount;
      if (data.skipped !== undefined) skippedCount.value = data.skipped;
      else if (data.skippedCount !== undefined) skippedCount.value = data.skippedCount;
      if (data.total !== undefined) totalNodes.value = data.total;
      else if (data.totalNodes !== undefined) totalNodes.value = data.totalNodes;
      else if (data.totalCount !== undefined) totalNodes.value = data.totalCount;

      if (data.isAutoTranslating === false && data.isTranslating === false) {
        translateRequestOwnership++;
        if (!followsFatalError) supersedeCompletedSessions();
        if (!(followsFatalError && replayingFatalSessionId === data.sessionId)) {
          lastTranslateTabId = null;
          pendingRequestSessionId = null;
          hasPendingRequest = false;
          pendingLifecycleEvents = [];
          commandResponseReceived = false;
        }
      }
    } else {
      isAutoTranslating.value = false;
      isTranslating.value = false;
      if (data?.skipped !== undefined) skippedCount.value = data.skipped;
      else if (data?.skippedCount !== undefined) skippedCount.value = data.skippedCount;
    }
    const isMainFrame = typeof window !== 'undefined' && window.self === window.top;

    // Skip empty/invalid messages - they might come from empty frames
    // Only process messages with meaningful translation data
    // BUT: Allow if it's aggregated or from the main frame
    if (!data.isAggregated && !isMainFrame && (!data || (data.translatedCount === 0 && !data.skippedCount && !data.isTranslated))) {
      // If this is an invalid message, refresh status from content script to get accurate state
      refreshStatus().catch(() => {});
      return;
    }

    // Determine if the page remains translated
    // Priority: isTranslated flag > translatedCount
    if (data.isTranslated !== undefined) {
      isTranslated.value = !!data.isTranslated;
    } else if (data.translatedCount !== undefined) {
      isTranslated.value = data.translatedCount > 0;
    }

    const aggregateIsStopped = data?.isAggregated !== true
      || (data.isTranslating === false && data.isAutoTranslating === false);
    if (!followsFatalError && aggregateIsStopped) message.value = 'Auto-translation stopped';
  }

  /**
   * Handle translation cancelled
   */
  function handleCancelled(data) {
    applyManualContinuity(data);
    errorPresentationRevision++;
    translateRequestOwnership++;
    supersedeCompletedSessions();
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : pendingRequestSessionId;
    if (sessionId) suppressSession(sessionId);
    lastTranslateTabId = null;
    pendingRequestSessionId = null;
    hasPendingRequest = false;
    pendingLifecycleEvents = [];
    commandResponseReceived = false;
    isTranslating.value = false;
    isAutoTranslating.value = false;
    isTranslated.value = false; // Cancel usually implies restore
    message.value = 'Translation cancelled';
  }

  /**
   * Handle error reset
   */
  function handleResetError() {
    errorPresentationRevision++;
    error.value = null;
    if (message.value && message.value.includes('Error:')) {
      message.value = '';
    }
  }

  // Tab change handlers for Sidepanel sync
  const handleTabChange = (activeInfo) => {
    if (!Number.isInteger(owningWindowId)) {
      queuedActivations.push({
        info: activeInfo,
        ownership: translateRequestOwnership,
        activeTabVersion,
        priorActiveTabId: activeTabId,
      });
      if (queuedActivations.length > MAX_QUEUED_ACTIVATIONS) queuedActivations.shift();
      void resolveOwningWindow();
      return;
    }
    if (activeInfo?.windowId !== owningWindowId) return;
    applyTabChange(activeInfo);
  };

  const handleTabUpdate = async (tabId, changeInfo, tab) => {
    if (changeInfo?.status !== 'complete') return;

    const navigationUrl = typeof tab?.url === 'string' ? tab.url : changeInfo.url;
    let transition = null;
    if (typeof navigationUrl === 'string') {
      transition = {
        url: navigationUrl,
        previousUrl: aggregateStreamsByTab.get(tabId)?.url,
        confirmed: false,
        earlyEvents: [],
        earlyScope: null,
        earlyInvalid: false,
        priorScope: aggregateStreamsByTab.get(tabId)?.scope ?? null,
        ownership: translateRequestOwnership,
        tabVersion: activeTabVersion,
      };
      pendingDocumentTransitions.set(tabId, transition);
      const candidate = earlyDocumentCandidates.get(tabId);
      if (candidate) {
        earlyDocumentCandidates.delete(tabId);
        if (candidate.url === navigationUrl
          && candidate.ownership === translateRequestOwnership
          && candidate.tabVersion === activeTabVersion
          && candidate.priorScope === (aggregateStreamsByTab.get(tabId)?.scope ?? null)) {
          Object.assign(transition, {
            earlyEvents: candidate.events,
            earlyScope: candidate.scope,
            earlyInvalid: candidate.invalid,
          });
        }
      }
    }

    // Only the UI's active tab may supersede the current request: a background
    // tab completion must not hide a translation failure of the active tab.
    const ownership = translateRequestOwnership;

    try {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      const currentActiveTabId = Number.isInteger(activeTab?.id) ? activeTab.id : activeTabId;
      // A delayed lookup must not invalidate a newer request and must not
      // refresh another tab's state.
      if ((transition && pendingDocumentTransitions.get(tabId) !== transition)
        || currentActiveTabId !== tabId) {
        return;
      }
      if (transition?.confirmed) return;
      if (transition && (transition.ownership !== ownership
        || transition.tabVersion !== activeTabVersion
        || (aggregateStreamsByTab.get(tabId)?.scope ?? null) !== transition.priorScope)) {
        if (pendingDocumentTransitions.get(tabId) === transition && !transition.confirmed) {
          pendingDocumentTransitions.delete(tabId);
        }
        return;
      }
      if (ownership !== translateRequestOwnership) {
        if (transition) {
          transition.confirmed = true;
          activeTabId = tabId;
          activeTabVersion++;
        }
        return;
      }
      activeTabId = tabId;
      // A completed navigation replaces this tab's document identity.
      activeTabVersion++;
      lifecycleStateRevision++;

      // A tab change supersedes a pending translate request.
      translateRequestOwnership++;
      supersedeCompletedSessions();
      if (pendingRequestSessionId) suppressSession(pendingRequestSessionId);
      for (const event of pendingLifecycleEvents) {
        const id = event?.data?.sessionId;
        if (typeof id === 'string' && id) suppressSession(id);
      }
      lastTranslateTabId = null;
      pendingRequestSessionId = null;
      hasPendingRequest = false;
      pendingLifecycleEvents = [];
      commandResponseReceived = false;
      const verifiedTransition = pendingDocumentTransitions.get(tabId);
      if (verifiedTransition) verifiedTransition.confirmed = true;
      void refreshStatus();
      if (verifiedTransition && !verifiedTransition.earlyInvalid && verifiedTransition.earlyEvents.length) {
        const events = verifiedTransition.earlyEvents;
        verifiedTransition.earlyEvents = [];
        for (const event of events) handleRuntimeMessage(event);
      }
    } catch {
      // Without the active tab the update cannot be attributed to it.
    }
  };

  const EVENT_APPLY = 'apply';
  const EVENT_BUFFER = 'buffer';
  const EVENT_IGNORE = 'ignore';

  function acceptAggregateRevision(data, action) {
    if (!data?.isAggregated) {
      lifecycleStateRevision++;
      return true;
    }
    if (!hasValidAggregateRevision(data)) return false;

    const tabId = Number.isInteger(data.tabId) ? data.tabId : activeTabId;
    if (tabId === null) return false;
    const current = aggregateStreamsByTab.get(tabId);
    const transition = pendingDocumentTransitions.get(tabId);
    const topLevelUrl = data.topLevelUrl;
    if (transition && !transition.confirmed) return false;
    const retiredScopes = retiredAggregateScopesByTab.get(tabId);
    if (retiredScopes?.has(data.aggregateScope) && current?.scope !== data.aggregateScope) return false;
    let isSpaTransition = false;
    if (transition && current?.scope === data.aggregateScope) {
      isSpaTransition = transition.url !== transition.previousUrl && topLevelUrl === transition.url;
      if (!isSpaTransition) return false;
    }
    if (current?.scope === data.aggregateScope && data.aggregateRevision <= current.revision) return false;
    if (isSpaTransition) pendingDocumentTransitions.delete(tabId);
    if (current && current.scope !== data.aggregateScope) {
      if (action !== MessageActions.PAGE_TRANSLATE_START || !transition || topLevelUrl !== transition.url) return false;
      rememberRetiredScope(tabId, current.scope);
      pendingDocumentTransitions.delete(tabId);
    }
    if (transition && !current) {
      if (action !== MessageActions.PAGE_TRANSLATE_START || topLevelUrl !== transition.url) return false;
      pendingDocumentTransitions.delete(tabId);
    }

    aggregateStreamsByTab.set(tabId, {
      scope: data.aggregateScope,
      revision: data.aggregateRevision,
      url: typeof topLevelUrl === 'string' ? topLevelUrl : current?.url,
    });
    lifecycleStateRevision++;
    return true;
  }

  function acceptLifecycleRevision(data, action) {
    if (!canApplyLifecycle(action, data) || !acceptAggregateRevision(data, action)) return false;
    if (restrictedPageLatched && action === MessageActions.PAGE_TRANSLATE_START) {
      const generation = data?.manualContinuityGeneration;
      const tabId = Number.isInteger(data?.tabId) ? data.tabId : activeTabId;
      const current = aggregateStreamsByTab.get(tabId);
      const verifiedNewDocument = tabId !== null
        && tabId === activeTabId
        && (tabId !== restrictedPageTabId
          || (current && (current.scope !== restrictedPageScope || current.url !== restrictedPageUrl)));
      if ((Number.isSafeInteger(generation) && generation > restrictedPageGeneration) || verifiedNewDocument) {
        releaseRestrictedPage();
      } else {
        return false;
      }
    }
    return true;
  }

  function rememberRetiredScope(tabId, scope) {
    if (typeof scope !== 'string' || !scope) return;
    const retired = retiredAggregateScopesByTab.get(tabId) || new Set();
    retired.delete(scope);
    retired.add(scope);
    while (retired.size > 20) retired.delete(retired.values().next().value);
    retiredAggregateScopesByTab.set(tabId, retired);
  }

  function queueEarlyDocumentEvent(runtimeMessage) {
    const { action, data = {} } = runtimeMessage;
    if (![MessageActions.PAGE_TRANSLATE_START, MessageActions.PAGE_TRANSLATE_PROGRESS,
      MessageActions.PAGE_TRANSLATE_IDLE, MessageActions.PAGE_TRANSLATE_COMPLETE,
      MessageActions.PAGE_TRANSLATE_ERROR, MessageActions.PAGE_AUTO_RESTORE_COMPLETE].includes(action)) return false;
    const tabId = Number.isInteger(data.tabId) ? data.tabId : null;
    if (tabId === null || !hasValidAggregateRevision(data) || typeof data.topLevelUrl !== 'string') return false;
    if (hasPendingRequest || evaluateEventOwnership(data, action) !== EVENT_APPLY) return false;
    const transition = pendingDocumentTransitions.get(tabId);
    if (!transition) return queuePreTransitionCandidate(runtimeMessage, tabId);
    if (transition.confirmed || data.topLevelUrl !== transition.url) return false;
    if (transition.earlyInvalid) return true;

    const current = aggregateStreamsByTab.get(tabId);
    if (action === MessageActions.PAGE_TRANSLATE_START) {
      if (current?.scope === data.aggregateScope || retiredAggregateScopesByTab.get(tabId)?.has(data.aggregateScope)) return false;
      if (transition.earlyScope && transition.earlyScope !== data.aggregateScope) {
        transition.earlyEvents = [];
        transition.earlyScope = null;
        transition.earlyInvalid = true;
        return true;
      }
      transition.earlyScope = data.aggregateScope;
    } else if (transition.earlyScope !== data.aggregateScope) {
      return false;
    }

    if (!appendEarlyDocumentEvent(transition.earlyEvents, runtimeMessage)) transition.earlyInvalid = true;
    return true;
  }

  function queuePreTransitionCandidate(runtimeMessage, tabId) {
    const { action, data } = runtimeMessage;
    const current = aggregateStreamsByTab.get(tabId);
    if (tabId !== activeTabId || !current) return false;
    let candidate = earlyDocumentCandidates.get(tabId);
    if (action === MessageActions.PAGE_TRANSLATE_START) {
      if (current?.scope === data.aggregateScope || retiredAggregateScopesByTab.get(tabId)?.has(data.aggregateScope)) return false;
      if (candidate && (candidate.scope !== data.aggregateScope || candidate.url !== data.topLevelUrl)) {
        earlyDocumentCandidates.delete(tabId);
        return true;
      }
      if (!candidate) {
        candidate = {
          scope: data.aggregateScope,
          url: data.topLevelUrl,
          priorScope: current?.scope ?? null,
          ownership: translateRequestOwnership,
          tabVersion: activeTabVersion,
          events: [],
          invalid: false,
        };
        earlyDocumentCandidates.set(tabId, candidate);
      }
    } else if (!candidate || candidate.scope !== data.aggregateScope || candidate.url !== data.topLevelUrl) {
      return false;
    }
    if (candidate.invalid) return true;
    if (!appendEarlyDocumentEvent(candidate.events, runtimeMessage)) candidate.invalid = true;
    return true;
  }

  function appendEarlyDocumentEvent(events, runtimeMessage) {
    const { data = {} } = runtimeMessage;
    const isProgress = (event) => event.action === MessageActions.PAGE_TRANSLATE_PROGRESS
      || event.action === MessageActions.PAGE_TRANSLATE_IDLE;
    const tail = events.at(-1);
    const sameAggregateDocument = (event) => event.data?.tabId === data.tabId
      && event.data?.aggregateScope === data.aggregateScope
      && event.data?.topLevelUrl === data.topLevelUrl;
    if (isProgress(runtimeMessage)) {
      const highWaterRevision = events
        .filter(sameAggregateDocument)
        .reduce((revision, event) => Math.max(revision, event.data.aggregateRevision), -1);
      if (data.aggregateRevision <= highWaterRevision) return true;
    }

    if (isProgress(runtimeMessage) && tail && isProgress(tail)
      && tail.data?.tabId === data.tabId
      && tail.data?.aggregateScope === data.aggregateScope
      && tail.data?.topLevelUrl === data.topLevelUrl) {
      events[events.length - 1] = runtimeMessage;
      return true;
    }

    if (events.length >= MAX_EARLY_DOCUMENT_EVENTS) {
      const staleProgressIndex = events.findIndex(isProgress);
      if (staleProgressIndex < 0) return false;
      events.splice(staleProgressIndex, 1);
    }
    events.push(runtimeMessage);
    return true;
  }

  function clearEarlyDocumentEvents() {
    earlyDocumentCandidates.clear();
    for (const transition of pendingDocumentTransitions.values()) {
      transition.earlyEvents = [];
      transition.earlyScope = null;
      transition.earlyInvalid = true;
    }
  }

  function hasValidAggregateRevision(data) {
    return typeof data?.aggregateScope === 'string'
      && data.aggregateScope.trim().length > 0
      && Number.isSafeInteger(data.aggregateRevision)
      && data.aggregateRevision >= 0;
  }

  /**
   * Ownership decision for a broadcast lifecycle event.
   * - ignore: the event cannot be attributed to the pending request.
   * - buffer: the pending request has no authoritative identity yet, so the
   *   event is replayed once the command response resolves that identity.
   * - apply: the event may mutate the UI.
   */
  function evaluateEventOwnership(data, action) {
    const eventTabId = Number.isInteger(data?.tabId) ? data.tabId : null;
    const eventSessionId = typeof data?.sessionId === 'string' && data.sessionId.length > 0 ? data.sessionId : null;
    const eventTabKnown = eventTabId !== null;
    const eventSessionKnown = eventSessionId !== null;
    const pendingTabKnown = lastTranslateTabId !== null;
    const pendingSessionKnown = typeof pendingRequestSessionId === 'string' && pendingRequestSessionId.length > 0;
    const sessionlessAggregateProgress = action === MessageActions.PAGE_TRANSLATE_PROGRESS
      && data?.isAggregated === true
      && !eventSessionKnown
      && eventTabKnown
      && hasValidAggregateRevision(data);
    const aggregateFrameSession = data?.isAggregated === true
      && hasValidAggregateRevision(data)
      && eventTabKnown
      && eventSessionKnown
      && pendingTabKnown
      && eventTabId === lastTranslateTabId;
    const confirmedFatalRevocation = action === MessageActions.PAGE_TRANSLATE_PROGRESS
      && data?.manualContinuityRevoked === true
      && data?.hasManualContinuity === false
      && Number.isSafeInteger(data?.manualContinuityGeneration)
      && data.manualContinuityGeneration >= 0
      && eventSessionKnown
      && acceptedFatalSessionIds.has(eventSessionId)
      && suppressedSessionIds.has(eventSessionId)
      && !hasPendingRequest;

    if (data?.isAggregated === true && SESSION_BOUND_EVENTS.has(action) && !eventSessionKnown && !sessionlessAggregateProgress) {
      return EVENT_IGNORE;
    }

    // A session that ended silently must not be re-entered by a delayed START,
    // no matter which request is currently pending.
    if (action === MessageActions.PAGE_TRANSLATE_START && eventSessionKnown && settledSessionIds.has(eventSessionId)) {
      return EVENT_IGNORE;
    }

    if (!hasPendingRequest) {
      if (activeTabId === null) {
        void resolveActiveTabId();
        return EVENT_IGNORE;
      }
      if (eventTabId !== null && eventTabId !== activeTabId) return EVENT_IGNORE;
      if (eventSessionId && suppressedSessionIds.has(eventSessionId) && !confirmedFatalRevocation) return EVENT_IGNORE;
      return EVENT_APPLY;
    }

    // The authoritative target/session of the pending request is unknown until
    // the command response arrives: the event cannot be attributed yet.
    if (!commandResponseReceived) return EVENT_BUFFER;

    // The command response carried no authoritative tab or session identity
    // (e.g. a pre-fanout failure): the event cannot be attributed to this
    // request and must not mutate its state.
    if (!pendingTabKnown && !pendingSessionKnown) return EVENT_IGNORE;

    if (pendingTabKnown && eventTabKnown && eventTabId !== lastTranslateTabId) return EVENT_IGNORE;
    if (eventSessionKnown && suppressedSessionIds.has(eventSessionId)) return EVENT_IGNORE;
    if (pendingSessionKnown && eventSessionKnown && eventSessionId !== pendingRequestSessionId && !aggregateFrameSession) return EVENT_IGNORE;
    if (SESSION_BOUND_EVENTS.has(action) && pendingSessionKnown && !eventSessionKnown && !sessionlessAggregateProgress) return EVENT_IGNORE;
    if (pendingTabKnown && !eventTabKnown && !eventSessionKnown) return EVENT_IGNORE;
    if (sessionlessAggregateProgress && (!pendingTabKnown || eventTabId !== lastTranslateTabId)) return EVENT_IGNORE;
    return EVENT_APPLY;
  }

  /**
   * Apply a correlated broadcast lifecycle event to the UI state.
   */
  function applyLifecycleEvent(action, data) {
    switch (action) {
      case MessageActions.PAGE_TRANSLATE_PROGRESS:
      case MessageActions.PAGE_TRANSLATE_IDLE:
        updateProgress(data);
        break;
      case MessageActions.PAGE_TRANSLATE_COMPLETE:
        handleComplete(data);
        break;
      case MessageActions.PAGE_TRANSLATE_ERROR:
        if (data.isFatal === true) rememberAcceptedFatalSession(data.sessionId);
        return handleError(data);
      case MessageActions.PAGE_TRANSLATE_CANCELLED:
        handleCancelled(data);
        break;
      case MessageActions.PAGE_RESTORE_COMPLETE:
        handleRestoreComplete(data);
        break;
      case MessageActions.PAGE_AUTO_RESTORE_COMPLETE:
        handleAutoRestoreComplete(data);
        break;
      case MessageActions.PAGE_TRANSLATE_RESET_ERROR:
        handleResetError();
        break;
    }
  }

  /**
   * Handle incoming messages from other extension components (broadcasting)
   */
  const handleRuntimeMessage = (runtimeMessage) => {
    if (!runtimeMessage || !runtimeMessage.action) return;
    if (queueEarlyDocumentEvent(runtimeMessage)) return;

    // We only care about page translation events
    switch (runtimeMessage.action) {
      case MessageActions.PAGE_TRANSLATE_START: {
        const data = runtimeMessage.data || {};
        const eventTabId = Number.isInteger(data.tabId) ? data.tabId : null;
        const decision = evaluateEventOwnership(data, runtimeMessage.action);
        if (decision === EVENT_IGNORE) break;
        // A pending request without a resolved identity cannot attribute the
        // event yet: it is replayed once the command response resolves it.
        if (decision === EVENT_BUFFER) {
          pendingLifecycleEvents.push({ action: runtimeMessage.action, data });
          break;
        }
        if (!acceptLifecycleRevision(data, runtimeMessage.action)) break;
        if (eventTabId !== null) activeTabId = eventTabId;
        applyStartEvent(data);
        break;
      }
      case MessageActions.PAGE_TRANSLATE_PROGRESS:
      case MessageActions.PAGE_TRANSLATE_IDLE: {
        const data = runtimeMessage.data || {};
        const decision = evaluateEventOwnership(data, runtimeMessage.action);
        if (decision === EVENT_IGNORE) break;
        // A pending request without a resolved identity cannot attribute the
        // event yet: it is replayed once the command response resolves it.
        if (decision === EVENT_BUFFER) {
          pendingLifecycleEvents.push({ action: runtimeMessage.action, data });
          break;
        }
        if (!acceptLifecycleRevision(data, runtimeMessage.action)) break;
        updateProgress(data);
        break;
      }
      case MessageActions.PAGE_TRANSLATE_COMPLETE: {
        const data = runtimeMessage.data || {};
        const decision = evaluateEventOwnership(data, runtimeMessage.action);
        if (decision === EVENT_IGNORE) break;
        if (decision === EVENT_BUFFER) {
          pendingLifecycleEvents.push({ action: runtimeMessage.action, data });
          break;
        }
        if (!acceptLifecycleRevision(data, runtimeMessage.action)) break;
        handleComplete(data);
        break;
      }
      case MessageActions.PAGE_TRANSLATE_ERROR: {
        const data = runtimeMessage.data || {};
        const decision = evaluateEventOwnership(data, runtimeMessage.action);
        if (decision === EVENT_IGNORE) break;
        if (decision === EVENT_BUFFER) {
          pendingLifecycleEvents.push({ action: runtimeMessage.action, data });
          break;
        }
        if (!acceptLifecycleRevision(data, runtimeMessage.action)) break;
        applyLifecycleEvent(runtimeMessage.action, data);
        break;
      }
      case MessageActions.PAGE_TRANSLATE_CANCELLED:
      case MessageActions.PAGE_RESTORE_COMPLETE:
      case MessageActions.PAGE_AUTO_RESTORE_COMPLETE:
      case MessageActions.PAGE_TRANSLATE_RESET_ERROR: {
        const data = runtimeMessage.data || {};
        const decision = evaluateEventOwnership(data, runtimeMessage.action);
        if (decision === EVENT_IGNORE) break;
        if (decision === EVENT_BUFFER) {
          pendingLifecycleEvents.push({ action: runtimeMessage.action, data });
          break;
        }
        if (!acceptLifecycleRevision(data, runtimeMessage.action)) break;
        applyLifecycleEvent(runtimeMessage.action, data);
        break;
      }
    }
  };

  // Setup event listeners
  onMounted(() => {
    void resolveActiveTabId();
    void resolveOwningWindow();
    // Initial status fetch
    refreshStatus();

    // Tab awareness for sidepanel
    if (typeof browser !== 'undefined' && browser.tabs) {
      browser.tabs.onActivated.addListener(handleTabChange);
      browser.tabs.onUpdated.addListener(handleTabUpdate);
    }

    // Runtime message listener for cross-context broadcasting
    if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.onMessage) {
      browser.runtime.onMessage.addListener(handleRuntimeMessage);
    }

    // Progress updates
    progressListener = (data) => {
      const action = data?.status === 'idle'
        ? MessageActions.PAGE_TRANSLATE_IDLE
        : MessageActions.PAGE_TRANSLATE_PROGRESS;
      if (acceptLifecycleRevision(data, action)) updateProgress(data);
    };
    pageEventBus.on('page-translation-progress', progressListener);

    // Translation complete
    completeListener = (data) => {
      if (acceptLifecycleRevision(data, MessageActions.PAGE_TRANSLATE_COMPLETE)) handleComplete(data);
    };
    pageEventBus.on('page-translation-complete', completeListener);

    // Translation error
    errorListener = (data) => {
      if (acceptLifecycleRevision(data, MessageActions.PAGE_TRANSLATE_ERROR)) return handleError(data);
    };
    pageEventBus.on('page-translation-error', errorListener);

    // Restore complete
    restoreCompleteListener = (data) => {
      if (acceptLifecycleRevision(data, MessageActions.PAGE_RESTORE_COMPLETE)) handleRestoreComplete(data);
    };
    pageEventBus.on('page-restore-complete', restoreCompleteListener);

    // Auto restore complete
    autoRestoreCompleteListener = (data) => {
      if (acceptLifecycleRevision(data, MessageActions.PAGE_AUTO_RESTORE_COMPLETE)) handleAutoRestoreComplete(data);
    };
    pageEventBus.on(MessageActions.PAGE_AUTO_RESTORE_COMPLETE, autoRestoreCompleteListener);

    // Translation cancelled
    cancelledListener = (data) => {
      if (acceptLifecycleRevision(data, MessageActions.PAGE_TRANSLATE_CANCELLED)) handleCancelled(data);
    };
    pageEventBus.on('page-translation-cancelled', cancelledListener);

    // Error reset
    resetErrorListener = (data) => {
      if (acceptAggregateRevision(data, MessageActions.PAGE_TRANSLATE_RESET_ERROR)) handleResetError(data);
    };
    pageEventBus.on(MessageActions.PAGE_TRANSLATE_RESET_ERROR, resetErrorListener);
  });

  // Cleanup event listeners
  onUnmounted(() => {
    if (typeof browser !== 'undefined' && browser.tabs) {
      browser.tabs.onActivated.removeListener(handleTabChange);
      browser.tabs.onUpdated.removeListener(handleTabUpdate);
    }

    if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.onMessage) {
      browser.runtime.onMessage.removeListener(handleRuntimeMessage);
    }

    pageEventBus.off('page-translation-progress', progressListener);
    pageEventBus.off('page-translation-complete', completeListener);
    pageEventBus.off('page-translation-error', errorListener);
    pageEventBus.off('page-restore-complete', restoreCompleteListener);
    pageEventBus.off(MessageActions.PAGE_AUTO_RESTORE_COMPLETE, autoRestoreCompleteListener);
    pageEventBus.off('page-translation-cancelled', cancelledListener);
    pageEventBus.off(MessageActions.PAGE_TRANSLATE_RESET_ERROR, resetErrorListener);
  });

  return {
    // State
    isTranslating,
    isTranslated,
    isAutoTranslating,
    hasManualContinuity,
    manualContinuityGeneration,
    progress,
    translatedCount,
    failedCount,
    skippedCount,
    totalNodes,
    message,
    error,

    // Actions
    translatePage,
    restorePage,
    stopAutoTranslation,
    cancelTranslation,
    refreshStatus,

    // Computed
    canTranslate: computed(() => !isTranslating.value && !isAutoTranslating.value),
    canRestore: computed(() => isTranslated.value && !isTranslating.value),
    canCancel: computed(() => isTranslating.value),
    canStopAuto: computed(() => isAutoTranslating.value || hasManualContinuity.value),
    hasError: computed(() => error.value !== null),

    // Status
    status: computed(() => {
      if (error.value) return 'error';
      if (isTranslating.value || isAutoTranslating.value) return 'translating';
      if (isTranslated.value) return 'translated';
      return 'idle';
    }),
  };
}
