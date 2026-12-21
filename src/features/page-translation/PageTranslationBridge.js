import {
  DOMTranslator,
  NodesTranslator,
  PersistentDOMTranslator,
  IntersectionScheduler
} from 'domtranslator';
import { createNodesFilter } from 'domtranslator/utils/nodes';
import { applyNodeDirection, isRTL, restoreElementDirection, BIDI_MARKS } from '@/utils/dom/DomDirectionManager.js';
import { hoverPreviewLookup } from '@/features/shared/hover-preview/HoverPreviewLookup.js';
import { 
  PAGE_TRANSLATION_ATTRIBUTES, 
  PAGE_TRANSLATION_SELECTORS
} from './PageTranslationConstants.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { walkOpenShadowTree } from '@/utils/dom/walkOpenShadowTree.js';
import { getTranslationFontTarget, getSelectElementMixedFontTarget } from '@/shared/fonts/TranslationFontPolicy.js';
import {
  PAGE_TRANSLATION_SLICED_DISCOVERY,
  PAGE_TRANSLATION_VIEWPORT_FIRST_DISCOVERY,
  PAGE_TRANSLATION_DISCOVERY_SLICE_MAX_STEPS,
  PAGE_TRANSLATION_DISCOVERY_SLICE_BUDGET_MS,
  PAGE_TRANSLATION_VIEWPORT_WINDOW_ENUMERATION_STEPS,
  PAGE_TRANSLATION_VIEWPORT_WINDOW_MAX_CANDIDATES,
  PAGE_TRANSLATION_VIEWPORT_WINDOW_MAX_GEOMETRY_CHECKS,
} from './PageTranslationConstants.js';

const FORM_VALUE_TAGS = new Set(['INPUT', 'TEXTAREA', 'BUTTON']);

const getComposedParent = (node) => {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  if (node.parentNode?.nodeType === Node.ELEMENT_NODE) return node.parentNode;
  return node.parentNode?.host || null;
};

const isComposedDescendant = (root, node) => {
  let current = node;

  while (current) {
    if (current === root) return true;
    current = getComposedParent(current);
  }

  return false;
};

const getFilterElement = (node) => {
  if (node?.nodeType === Node.ELEMENT_NODE) return node;
  if (node?.nodeType === Node.ATTRIBUTE_NODE) return node.ownerElement;
  return getComposedParent(node);
};

const matchesAnySelector = (element, selectors) => selectors.some((selector) => {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
});

const isShadowRoot = (root) => Boolean(
  root
  && root.nodeType === Node.DOCUMENT_FRAGMENT_NODE
  && root.host
);

const isExcludedAcrossShadowHosts = (owner, selectors) => {
  let root = owner?.getRootNode?.();

  while (isShadowRoot(root)) {
    const host = root.host;
    let current = host;

    while (current) {
      if (matchesAnySelector(current, selectors)) return true;
      current = current.parentElement;
    }

    root = host.getRootNode?.();
  }

  return false;
};

const getEditableState = (element) => {
  let current = element;

  while (current) {
    // One ancestor walk instead of a getAttribute() call per level: the nearest
    // ancestor that declares `contenteditable` decides the editable state.
    const declared = current.closest?.('[contenteditable]');
    if (!declared) return false;
    const value = declared.getAttribute('contenteditable');
    const normalized = value.trim().toLowerCase();
    if (normalized === 'false') return false;
    if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') return true;
    // An unrecognized value (e.g. "inherit") does not decide the state, so the
    // search continues with the next ancestor.
    current = declared.parentElement;
  }

  return false;
};

const isMutableEditableNode = (node) => {
  if (!node) return false;

  if (node.nodeType === Node.TEXT_NODE) {
    const owner = node.parentElement;
    return Boolean(owner?.closest('textarea') || getEditableState(owner));
  }

  if (node.nodeType === Node.ATTRIBUTE_NODE) {
    const owner = node.ownerElement;
    return node.name.toLowerCase() === 'value' && FORM_VALUE_TAGS.has(owner?.tagName);
  }

  return false;
};

const FONT_FAMILY_PROPERTY = 'font-family';

const readInlineFontState = (element) => {
  const value = element.style.getPropertyValue(FONT_FAMILY_PROPERTY);
  return {
    present: value !== '',
    value,
    priority: element.style.getPropertyPriority(FONT_FAMILY_PROPERTY),
  };
};

const restoreInlineFontState = (element, state) => {
  if (state.present) element.style.setProperty(FONT_FAMILY_PROPERTY, state.value, state.priority);
  else element.style.removeProperty(FONT_FAMILY_PROPERTY);
};

const restoreSessionFontOwnership = (session, logger) => {
  if (!session?.fontOwnership?.size) return;

  try {
    for (const [element, ownership] of session.fontOwnership) {
      try {
        const current = readInlineFontState(element);
        const wasNotChangedExternally = current.present === ownership.appliedPresent
          && current.value === ownership.appliedValue
          && current.priority === ownership.appliedPriority;

        if (!wasNotChangedExternally) {
          logger.debug('Skipping externally changed Page Translation font');
          continue;
        }

        restoreInlineFontState(element, ownership.original);
      } catch (error) {
        logger.debug('Page Translation font restore skipped', error);
      }
    }
  } finally {
    session.fontOwnership.clear();
  }
};

export class PageTranslationBridge extends ResourceTracker {
  constructor() {
    super('page-translation-bridge');
    this.logger = getScopedLogger(LOG_COMPONENTS.PAGE_TRANSLATION, 'Bridge');
    this.session = null;
    this.showOriginalOnHover = true; // Initial default
    this.acceptedOriginals = new WeakMap();
    this.acceptedOriginalNodes = new Set();
    this.restorableOriginalCount = 0;
    this.acceptedOriginalFinalizer = new FinalizationRegistry(reference => {
      if (this.acceptedOriginalNodes.delete(reference)) {
        this.restorableOriginalCount = Math.max(0, this.restorableOriginalCount - 1);
      }
    });
  }

  get hasRestorableTranslations() {
    return this.restorableOriginalCount > 0;
  }

  _trackAcceptedOriginal(node, retained) {
    const previous = this.acceptedOriginals.get(node);
    if (previous) this._forgetAcceptedOriginal(node);
    const reference = new WeakRef(node);
    this.acceptedOriginals.set(node, { ...retained, reference });
    this.acceptedOriginalNodes.add(reference);
    this.restorableOriginalCount += 1;
    this.acceptedOriginalFinalizer.register(node, reference, reference);
  }

  _forgetAcceptedOriginal(node) {
    const retained = this.acceptedOriginals.get(node);
    if (!retained) return;
    this.acceptedOriginals.delete(node);
    this.acceptedOriginalFinalizer.unregister(retained.reference);
    if (this.acceptedOriginalNodes.delete(retained.reference)) {
      this.restorableOriginalCount = Math.max(0, this.restorableOriginalCount - 1);
    }
  }

  async initialize(settings, onTranslateCallback, sessionContext = null, {
    preserveAcceptedTranslations = false, onRetainedTranslation = null, settingsRevision = 0,
    onDiscoveryStateChange = null, onDiscoveryError = null, onInitialDiscoveryDrained = null,
  } = {}) {
    const bridge = this;
    const acceptedOriginals = this.acceptedOriginals;
    const previousDocument = this.session?.root?.ownerDocument;
    this.cleanup();
    
    // Explicitly set from settings (defaulted to true if undefined)
    this.showOriginalOnHover = settings.showOriginalOnHover ?? true;
    const isTargetRTL = isRTL(settings.targetLanguage);

    // Reset lookup for a new session
    hoverPreviewLookup.clear();

    // Single source of truth for translatable attribute names: the filter
    // allow-list and the discovery walk must agree on it.
    const translatableAttributeNames = new Set(settings.attributesToTranslate || ['title', 'alt', 'placeholder']);

    const currentSession = {
      intersectionScheduler: null,
      domTranslator: null,
      persistentTranslator: null,
      context: sessionContext,
      url: window.location.href,
      targetLanguage: settings.targetLanguage,
      translationApi: settings.translationApi,
      settingsRevision,
      root: null,
      active: true,
      shadowDiscoveryObserver: null,
      shadowRoots: new Map(),
      shadowMutatedNodes: new WeakSet(),
      shadowMovedNodes: new WeakSet(),
      shadowPersistenceStarted: false,
      translationFontFamily: settings.translationFontFamily || null,
      fontOwnership: new Map(),
      slicedDiscoveryEnabled: PAGE_TRANSLATION_SLICED_DISCOVERY,
      viewportFirstDiscoveryEnabled: PAGE_TRANSLATION_SLICED_DISCOVERY
        && PAGE_TRANSLATION_VIEWPORT_FIRST_DISCOVERY,
      // Single source of truth for translatable attribute names: the filter
      // allow-list and the discovery walk must agree on it.
      translatableAttributeNames,
      viewportAttributeNames: PAGE_TRANSLATION_SLICED_DISCOVERY && PAGE_TRANSLATION_VIEWPORT_FIRST_DISCOVERY
        ? translatableAttributeNames
        : null,
      viewportWindowRoot: null,
      viewportWindowStarted: false,
      admissionContext: null,
      admissionDisposers: PAGE_TRANSLATION_SLICED_DISCOVERY && PAGE_TRANSLATION_VIEWPORT_FIRST_DISCOVERY
        ? new Set() : null,
      discovery: null,
      onDiscoveryStateChange,
      onDiscoveryError,
      onInitialDiscoveryDrained,
    };
    const targetGenerations = new WeakMap();
    const applyDecisions = new WeakMap();
    // Session-scoped, weakly referenced tracking of unchanged same-language skipped nodes.
    // Kept strictly separate from acceptedOriginals / nodeStorage so skipped nodes never
    // acquire DOM writes or Restore eligibility, and fresh sessions re-evaluate them.
    const skippedSameLanguage = new WeakMap();

    const isUnchangedSkippedNode = (node, sourceValue = getCurrentNodeValue(node)) => (
      Boolean(node && skippedSameLanguage.has(node) && skippedSameLanguage.get(node) === sourceValue)
    );

    const clearSkippedNode = (node) => {
      if (node) skippedSameLanguage.delete(node);
    };

    const nextTargetGeneration = (node) => {
      const generation = (targetGenerations.get(node) || 0) + 1;
      targetGenerations.set(node, generation);
      return generation;
    };

    const getCurrentNodeValue = (node) => {
      if (!node) return '';
      if (node.nodeType === Node.ATTRIBUTE_NODE) return node.value ?? node.nodeValue ?? '';
      return node.nodeValue ?? '';
    };

    const setCurrentNodeValue = (node, value) => {
      if (node?.nodeType === Node.ATTRIBUTE_NODE) {
        node.value = value;
        return;
      }
      node.nodeValue = value;
    };

    const isFreshTarget = (node, sourceValue, generation) => {
      if (!currentSession.active || this.session !== currentSession || !node) return false;
      if (window.location.href !== currentSession.url) return false;

      const owner = node.nodeType === Node.ATTRIBUTE_NODE ? node.ownerElement : node;
      const root = currentSession.root;
      if (!isOwnedTarget(owner, root)) return false;

      if (node.nodeType === Node.ATTRIBUTE_NODE) {
        const currentAttribute = owner.getAttributeNode(node.name);
        if (currentAttribute !== node || getCurrentNodeValue(node) !== sourceValue) return false;
      } else if (!node.isConnected || node.nodeValue !== sourceValue) {
        return false;
      }

      return (generation === undefined || targetGenerations.get(node) === generation)
        && filter(node);
    };

    const recordApplyDecision = (
      node, generation, outcome, settlement = null, ownsStorage = false, sourceValue = null
    ) => {
      if (!node) return;
      let decisions = applyDecisions.get(node);
      if (!decisions) {
        decisions = new Map();
        applyDecisions.set(node, decisions);
      }
      decisions.set(generation, {
        generation,
        outcome,
        settlement,
        ownsStorage,
        sourceValue,
        session: currentSession,
      });
    };

    const getApplyDecision = (node, generation = targetGenerations.get(node)) => (
      applyDecisions.get(node)?.get(generation)
    );

    const forgetApplyDecision = (node, generation) => {
      const decisions = applyDecisions.get(node);
      if (!decisions) return;
      decisions.delete(generation);
      if (decisions.size === 0) applyDecisions.delete(node);
    };

    const isActiveTarget = (node) => {
      if (!currentSession.active || this.session !== currentSession || !node) return false;
      if (window.location.href !== currentSession.url) return false;
      const owner = node.nodeType === Node.ATTRIBUTE_NODE ? node.ownerElement : node;
      const root = currentSession.root;
      return isOwnedTarget(owner, root);
    };

    const isConnectedTarget = (node) => {
      if (!node) return false;
      const owner = node.nodeType === Node.ATTRIBUTE_NODE ? node.ownerElement : node;
      const root = currentSession.root;
      return isOwnedTarget(owner, root);
    };

    function isOwnedTarget(owner, root) {
      return Boolean(owner?.isConnected
        && (!root || (root.isConnected && isComposedDescendant(root, owner))));
    }

    const applyTranslationFont = (textNode) => {
      if (!currentSession.translationFontFamily || textNode?.nodeType !== Node.TEXT_NODE) return;

      let target = null;
      let original = null;
      try {
        target = getTranslationFontTarget(textNode);
        target ||= getSelectElementMixedFontTarget(textNode);
        if (!target) return;
        if (currentSession.fontOwnership.has(target)) return;

        original = readInlineFontState(target);
        target.style.setProperty(FONT_FAMILY_PROPERTY, currentSession.translationFontFamily);
        const applied = readInlineFontState(target);
        currentSession.fontOwnership.set(target, {
          original,
          appliedPresent: applied.present,
          appliedValue: applied.value,
          appliedPriority: applied.priority,
        });
      } catch (error) {
        if (target && original) {
          try {
            restoreInlineFontState(target, original);
          } catch {
            // Best-effort font presentation must not affect translation.
          }
        }
        this.logger.debug('Page Translation font enhancement skipped', error);
      }
    };


    if (settings.lazyLoading) {
      currentSession.intersectionScheduler = new IntersectionScheduler({ rootMargin: settings.rootMargin });
    }

    /**
     * Standard translator callback for domtranslator.
     * Note: In domtranslator 1.x, the constructor callback ONLY receives (text, score).
     * We synchronously capture the current node before any async work to prevent de-sync.
     */
    const translateWithContext = async (text, score) => {
      // CRITICAL: Capture the node IMMEDIATELY as the first line.
      // Since domtranslator's walk is synchronous, this is the only safe way 
      // to link the text to the node before the event loop yields.
      const node = nodesTranslator.currentNode;
      const sourceValue = getCurrentNodeValue(node);
      const generation = nodesTranslator.currentTaskGeneration;
      const ownsStorage = nodesTranslator.currentTaskOwnsStorage === true;

      if (!text || !text.trim()) {
        recordApplyDecision(node, generation, 'accepted-pending', null, ownsStorage, sourceValue);
        return text;
      }

      // 1. Capture original whitespace to preserve formatting
      const leadingMatch = text.match(/^(\s*)/);
      const trailingMatch = text.match(/(\s*)$/);
      const leadingWhitespace = leadingMatch ? leadingMatch[1] : '';
      const trailingWhitespace = trailingMatch ? trailingMatch[1] : '';
      const trimmedText = text.trim();

      // 2. Request translation for trimmed text
      // We pass the node as the 4th argument
      const settlement = await onTranslateCallback(
        trimmedText,
        sessionContext,
        score,
        node,
        () => isFreshTarget(node, sourceValue, generation)
      );
      const hasSettlement = settlement && settlement.__pageTranslationSettlement === true;
      const translated = hasSettlement ? settlement.text : settlement;

      // Validate before NodesTranslator receives provider output. Its own updateId
      // protects DOM writes, but cannot correct page-level settlement accounting.
      if (node && (!currentSession.active || this.session !== currentSession)) {
        settlement?.settle?.('cancelled');
        recordApplyDecision(node, generation, 'cancelled', settlement, ownsStorage, sourceValue);
        return getCurrentNodeValue(node);
      }

      if (node && hasSettlement && settlement.state !== 'pending') {
        recordApplyDecision(node, generation, settlement.state, settlement, ownsStorage, sourceValue);
        return getCurrentNodeValue(node);
      }

      if (node && !isFreshTarget(node, sourceValue, generation)) {
        settlement?.settle?.('stale');
        recordApplyDecision(node, generation, 'stale', settlement, ownsStorage, sourceValue);
        return getCurrentNodeValue(node);
      }

      recordApplyDecision(node, generation, 'accepted-pending', settlement, ownsStorage, sourceValue);

      
      // OPTIMIZATION: Preserve ZWNJ, Tatweel, Dashes and BiDi marks if the provider 
      // returned a "cleaned" version of the same text.
      // We ignore: ZWSP(\u200b), ZWNJ(\u200c), ZWJ(\u200d), LRM(\u200e), RLM(\u200f), BOM(\ufeff), Tatweel(\u0640), EnDash(\u2013), EmDash(\u2014)
      const normalizeForComparison = (s) => s ? s.replace(/[\u200b-\u200f\uFEFF\u0640\u2013\u2014]/g, '').replace(/\s+/g, ' ').trim() : '';
      const isFunctionallyIdentical = translated && 
        normalizeForComparison(translated) === normalizeForComparison(trimmedText);

      // FIX: Only apply marks if the text was actually translated (different from original)
      // and not just a ZWNJ-stripped version of the original.
      if (translated && translated !== trimmedText && !isFunctionallyIdentical) {
        // 3. Inject BiDi Isolation Mark (RLM/LRM) directly into the string.
        const mark = isTargetRTL ? BIDI_MARKS.RLM : BIDI_MARKS.LRM;
        
        return leadingWhitespace + mark + translated.trim() + trailingWhitespace;
      }
      
      // Use trimmedText if functionally identical to preserve ZWNJ
      return leadingWhitespace + (isFunctionallyIdentical ? trimmedText : (translated ? translated.trim() : trimmedText)) + trailingWhitespace;
    };

    class GuardedNodesTranslator extends NodesTranslator {
      translateNodeContent(node, callback) {
        const nodeData = this.nodeStorage.get(node);
        if (!nodeData) throw new Error('Node is not register');
        if (node.nodeValue === null) {
          finishAdmission(node, nodeData, nodeData.pageTranslationAdmission);
          return;
        }

        const nodeId = nodeData.id;
        const nodeContext = nodeData.updateId;
        const taskGeneration = this.currentTaskGeneration;
        const admissionRecord = currentSession.admissionContext?.node === node
          ? currentSession.admissionContext : nodeData.pageTranslationAdmission;
        const providerResult = this.translateCallback(node.nodeValue, nodeData.importanceScore);
        return providerResult.then((text) => {
          const actualNodeData = this.nodeStorage.get(node);
          const decision = getApplyDecision(node, taskGeneration);
          const isCurrentStorage = actualNodeData
            && nodeId === actualNodeData.id
            && nodeContext === actualNodeData.updateId;

          if (!isCurrentStorage) {
            if (decision?.settlement?.state === 'pending') {
              const outcome = decision.session === currentSession && currentSession.active
                ? 'stale'
                : 'cancelled';
              decision.settlement.settle(outcome);
            }
            if (decision) decision.outcome = decision.session === currentSession && currentSession.active
              ? 'stale'
              : 'cancelled';
            forgetApplyDecision(node, taskGeneration);
            finishAdmission(node, nodeData, admissionRecord);
            return;
          }

          const canPreserveProviderFailure = decision?.outcome === 'failed'
            && decision.session === currentSession
            && isActiveTarget(node)
            && decision.generation === targetGenerations.get(node)
            && decision.settlement?.state === 'failed';

          if (canPreserveProviderFailure) {
            const failedSource = getCurrentNodeValue(node);
            actualNodeData.originalText = failedSource;
            if (failedSource === text) setCurrentNodeValue(node, text);
            if (admissionRecord?.session === currentSession
                && currentSession.viewportFirstDiscoveryEnabled) {
              actualNodeData.pageTranslationFailure = {
                sourceValue: admissionRecord.sourceValue,
                updateId: actualNodeData.updateId,
              };
            }
            decision.outcome = 'failed-applied';
            try {
              if (callback) callback(node);
            } finally {
              forgetApplyDecision(node, taskGeneration);
              finishAdmission(node, nodeData, admissionRecord);
            }
            return;
          }

          if (decision?.outcome === 'skipped'
              && decision.session === currentSession
              && decision.settlement?.state === 'skipped') {
            // Same-language skipped items stay completely untouched in the DOM:
            // no node write, no acceptedTranslation, no restorable-original tracking.
            // Record the skip marker only when the node is still fresh in the active session
            // so stale/cancelled/mutated results never establish skip markers.
            const isCurrentGeneration = decision.generation === targetGenerations.get(node);
            const isCurrentSession = currentSession.active && bridge.session === currentSession;
            if (isFreshTarget(node, decision.sourceValue, decision.generation)) {
              skippedSameLanguage.set(node, decision.sourceValue);
            }
            if (decision.ownsStorage
                && isCurrentGeneration
                && this.nodeStorage.get(node) === nodeData) {
              this.nodeStorage.delete(node);
            } else if (isCurrentSession
                && isCurrentGeneration
                && this.nodeStorage.get(node) === nodeData) {
              const retained = acceptedOriginals.get(node);
              const accepted = actualNodeData.acceptedTranslation;
              if (accepted && accepted.text !== decision.sourceValue) {
                delete actualNodeData.acceptedTranslation;
              }
              if (retained && retained.text !== decision.sourceValue) {
                bridge._forgetAcceptedOriginal(node);
              }
              if (!actualNodeData.acceptedTranslation) {
                this.nodeStorage.delete(node);
              }
            }
            forgetApplyDecision(node, taskGeneration);
            finishAdmission(node, nodeData, admissionRecord);
            return;
          }

          const canApply = decision
            && decision.session === currentSession
            && isFreshTarget(node, decision.sourceValue, decision.generation)
            && decision.outcome === 'accepted-pending'
            && (!decision.settlement || decision.settlement.state === 'pending');

          if (!canApply) {
            if (decision?.settlement?.state === 'pending') {
              decision.settlement.settle(
                decision.session === currentSession && currentSession.active ? 'stale' : 'cancelled'
              );
            }
            if (decision?.ownsStorage
                && decision.generation === targetGenerations.get(node)
                && this.nodeStorage.get(node) === nodeData) {
              this.nodeStorage.delete(node);
            }
            if (!decision?.ownsStorage
                && (decision?.outcome === 'stale' || decision?.outcome === 'cancelled')
                && decision.generation === targetGenerations.get(node)
                && this.nodeStorage.get(node) === nodeData
                && isConnectedTarget(node)) {
              // Current-generation update owns restore baseline; obsolete updates do not.
              nodeData.originalText = getCurrentNodeValue(node);
            }
            if (decision) decision.outcome = decision.session === currentSession && currentSession.active
              ? 'stale'
              : 'cancelled';
            forgetApplyDecision(node, taskGeneration);
            finishAdmission(node, nodeData, admissionRecord);
            return;
          }

          try {
            clearSkippedNode(node);
            actualNodeData.originalText = getCurrentNodeValue(node);
            setCurrentNodeValue(node, text);
            delete actualNodeData.pageTranslationFailure;
            actualNodeData.acceptedTranslation = {
              originalText: actualNodeData.originalText,
              text: getCurrentNodeValue(node),
              updateId: actualNodeData.updateId,
            };
            bridge._trackAcceptedOriginal(node, {
              originalText: actualNodeData.originalText,
              text: getCurrentNodeValue(node),
              importanceScore: actualNodeData.importanceScore,
              document,
              targetLanguage: settings.targetLanguage,
              translationApi: settings.translationApi,
              settingsRevision,
            });
          } catch (error) {
            if (decision.settlement?.state === 'pending') {
              decision.settlement.settle(
                decision.session === currentSession && currentSession.active ? 'stale' : 'cancelled'
              );
            }
            decision.outcome = decision.session === currentSession && currentSession.active
              ? 'stale'
              : 'cancelled';
            forgetApplyDecision(node, taskGeneration);
            finishAdmission(node, nodeData, admissionRecord);
            throw error;
          }
          decision.outcome = 'applied';
          decision.settlement?.settle?.('accepted');
          try {
            if (callback) callback(node);
          } finally {
            forgetApplyDecision(node, taskGeneration);
            finishAdmission(node, nodeData, admissionRecord);
          }
        }, error => {
          const actualNodeData = this.nodeStorage.get(node);
          if (admissionRecord?.session === currentSession
              && currentSession.viewportFirstDiscoveryEnabled
              && actualNodeData === nodeData
              && actualNodeData.id === nodeId
              && actualNodeData.updateId === nodeContext
              && targetGenerations.get(node) === admissionRecord.generation) {
            actualNodeData.pageTranslationFailure = {
              sourceValue: admissionRecord.sourceValue,
              updateId: actualNodeData.updateId,
            };
          }
          finishAdmission(node, nodeData, admissionRecord);
          throw error;
        });
      }

      restore(node, callback) {
        const nodeData = this.nodeStorage.get(node);
        const retained = acceptedOriginals.get(node);
        if (!nodeData && retained) {
          const isSameOwnedValue = node.ownerDocument === document
            && getCurrentNodeValue(node) === retained.text
            && (node.nodeType !== Node.ATTRIBUTE_NODE
              || node.ownerElement?.getAttributeNode(node.name) === node)
            && isConnectedTarget(node);
          if (isSameOwnedValue) setCurrentNodeValue(node, retained.originalText);
          bridge._forgetAcceptedOriginal(node);
          callback?.(node);
          return;
        }
        const accepted = nodeData?.acceptedTranslation;
        retireAdmission(nodeData?.pageTranslationAdmission, { removeObserver: true });
        if (nodeData?.pageTranslationAdmission) delete nodeData.pageTranslationAdmission;
        // The library restores the whole tree, so this runs for every text node
        // and attribute in the document. Cheap storage, accepted-translation and
        // generation checks therefore run first, and the DOM ownership checks
        // (connectivity walk, attribute identity) only for nodes that can
        // actually be restored.
        if (!accepted
            || nodeData.updateId !== accepted.updateId
            || node.ownerDocument !== document
            || getCurrentNodeValue(node) !== accepted.text
            || (node.nodeType === Node.ATTRIBUTE_NODE
              && node.ownerElement?.getAttributeNode(node.name) !== node)
            // Detached targets are retired by active shadow observers; only stopped owners require connectivity.
            || (!currentSession.active && !isConnectedTarget(node))) {
          this.nodeStorage.delete(node);
          if (accepted) {
            bridge._forgetAcceptedOriginal(node);
          }
          callback?.(node);
          return;
        }
        if (node?.nodeType === Node.ATTRIBUTE_NODE && nodeData) {
          if (nodeData.originalText !== null) setCurrentNodeValue(node, nodeData.originalText);
          bridge._forgetAcceptedOriginal(node);
          this.nodeStorage.delete(node);
          callback?.(node);
          return;
        }
        bridge._forgetAcceptedOriginal(node);
        super.restore(node);
        callback?.(node);
      }
    }

    const nodesTranslator = new GuardedNodesTranslator(translateWithContext);
    const retainAcceptedTranslation = (node) => {
      if (nodesTranslator.has(node) || !isActiveTarget(node)) return false;
      const retained = acceptedOriginals.get(node);
      if (!retained) return false;
      if (getCurrentNodeValue(node) !== retained.text) {
        bridge._forgetAcceptedOriginal(node);
        return false;
      }
      const compatible = preserveAcceptedTranslations
        && previousDocument === document
        && retained.document === document
        && retained.targetLanguage === settings.targetLanguage
        && retained.translationApi === settings.translationApi
        && retained.settingsRevision === settingsRevision;
      if (!compatible) {
        if (retained.originalText !== retained.text) {
          const root = getFilterElement(node)?.getRootNode?.();
          if (isShadowRoot(root)) {
            if (currentSession.shadowRoots.has(root)) currentSession.shadowMutatedNodes.add(node);
          } else if (currentSession.persistentTranslator?.observedNodesStorage?.size) {
            currentSession.persistentTranslator.mutatedNodes.add(node);
          }
          setCurrentNodeValue(node, retained.originalText);
        }
        bridge._forgetAcceptedOriginal(node);
        return false;
      }
      nodesTranslator.nodeStorage.set(node, {
        id: nodesTranslator.idCounter++, updateId: 1, originalText: retained.originalText,
        importanceScore: retained.importanceScore,
        acceptedTranslation: { originalText: retained.originalText, text: retained.text, updateId: 1 },
      });
      if (settings.showOriginalOnHover) hoverPreviewLookup.add(node, retained.originalText, retained.text);
      applyTranslationFont(node);
      onRetainedTranslation?.();
      return true;
    };

    const clearAdmissionCallbacks = (record) => {
      if (!record) return;
      record.retired = true;
      record.phase = 'terminal';
      record.callbackGroups.clear();
      record.directCallbacks.clear();
      if (record.nodeData?.pageTranslationAdmission === record) {
        delete record.nodeData.pageTranslationAdmission;
      }
      record.nodeData = null;
      record.node = null;
      record.owner = null;
      record.domAction = null;
      if (record.dispose) currentSession.admissionDisposers?.delete(record.dispose);
      record.dispose = null;
    };

    const removeLazyAdmission = (record) => {
      if (!record) return;
      const observer = currentSession.intersectionScheduler?.intersectionObserver;
      if (!observer) return;
      const action = observer.nodeCallbacksMap?.get(record.node);
      if (action?.pageTranslationAdmission === record) observer.nodeCallbacksMap.delete(record.node);
      const ownedNodes = observer.elementNodesMap?.get(record.owner);
      if (!ownedNodes?.delete(record.node)) return;
      if (ownedNodes.size === 0) {
        observer.elementNodesMap.delete(record.owner);
        observer.intersectionObserver?.unobserve(record.owner);
      }
    };

    const retireAdmission = (record, { removeObserver = false } = {}) => {
      if (!record) return;
      if (removeObserver) removeLazyAdmission(record);
      clearAdmissionCallbacks(record);
    };

    const finishAdmission = (node, nodeData, record) => {
      if (nodeData?.pageTranslationAdmission === record) {
        delete nodeData.pageTranslationAdmission;
      }
      retireAdmission(record);
    };

    if (currentSession.intersectionScheduler) {
      const originalAdd = currentSession.intersectionScheduler.add;
      currentSession.intersectionScheduler.add = function(node, callback) {
        // Restore ownership must survive even when visibility defers translation.
        if (retainAcceptedTranslation(node)) return;
        if (isUnchangedSkippedNode(node)) return;
        if (!currentSession.slicedDiscoveryEnabled) return originalAdd.call(this, node, callback);
        const record = currentSession.admissionContext?.node === node
          ? currentSession.admissionContext : null;
        const sourceValue = record?.sourceValue ?? getCurrentNodeValue(node);
        const generation = record?.generation ?? targetGenerations.get(node);
        const owner = getFilterElement(node);
        if (record) {
          record.owner = owner;
          record.phase = 'intersection';
          record.domAction = callback;
        }
        const action = (target) => {
          if (record?.retired || !isFreshTarget(target, sourceValue, generation)
              || targetGenerations.get(target) !== generation || !filter(target)
              || isUnchangedSkippedNode(target, sourceValue)) {
            if (record) retireAdmission(record);
            return;
          }
          const previousAdmission = currentSession.admissionContext;
          if (record) {
            record.phase = 'provider';
            currentSession.admissionContext = record;
          }
          try {
            callback(target);
          } finally {
            currentSession.admissionContext = previousAdmission;
          }
        };
        if (record) action.pageTranslationAdmission = record;
        return originalAdd.call(this, node, action);
      };
    }

    /**
     * MONKEY-PATCH: Capture the node being processed by NodesTranslator.
     * This allows us to pass the node to the scheduler for visibility checks.
     * We set it directly on the instance as the walk is synchronous.
     */
    const originalTranslate = nodesTranslator.translate;
    nodesTranslator.translate = function(node, callback) {
      retainAcceptedTranslation(node);
      if (this.has(node)) return originalTranslate.call(this, node, callback);
      if (isUnchangedSkippedNode(node)) return;
      clearSkippedNode(node);
      const admission = currentSession.admissionContext?.node === node
        ? currentSession.admissionContext : null;
      this.currentNode = node;
      this.currentTaskGeneration = admission?.generation ?? nextTargetGeneration(node);
      if (admission) admission.generation = this.currentTaskGeneration;
      this.currentTaskOwnsStorage = typeof this.has === 'function' ? !this.has(node) : true;
      const result = originalTranslate.call(this, node, callback);
      const nodeData = this.nodeStorage?.get?.(node);
      if (admission && nodeData) {
        nodeData.pageTranslationAdmission = admission;
        admission.nodeData = nodeData;
        admission.phase = 'provider';
      }
      return result;
    };

    const originalUpdate = nodesTranslator.update;
    nodesTranslator.update = function(node, callback) {
      if (isUnchangedSkippedNode(node)) return;
      clearSkippedNode(node);
      const admission = currentSession.admissionContext?.node === node
        ? currentSession.admissionContext : null;
      this.currentNode = node;
      this.currentTaskGeneration = admission?.generation ?? nextTargetGeneration(node);
      if (admission) admission.generation = this.currentTaskGeneration;
      this.currentTaskOwnsStorage = false;
      const result = originalUpdate.call(this, node, callback);
      const nodeData = this.nodeStorage?.get?.(node);
      if (admission && nodeData) {
        nodeData.pageTranslationAdmission = admission;
        admission.nodeData = nodeData;
        admission.phase = 'provider';
      }
      return result;
    };

    /**
     * FIX: Since domtranslator doesn't pass the node to the constructor's callback,
     * we wrap its core methods (translate and update) to intercept the processed node.
     * This allows us to apply container-level direction (CSS) after text is swapped.
     */
    const wrapWithDirection = (originalFn) => {
      const bridge = this;
      return function(node, callback) {
        const originalValue = node?.nodeType === Node.ATTRIBUTE_NODE
          ? node.value
          : node?.textContent;

        // Wrap the processed node callback
        const wrappedCallback = (processedNode) => {
          const decision = getApplyDecision(node);
          const isAcceptedCurrent = decision?.session === currentSession
            && currentSession.active
            && decision.generation === targetGenerations.get(node)
            && decision.outcome === 'applied';
          const shouldPostProcess = !decision || isAcceptedCurrent;

          if (!shouldPostProcess) {
            // PersistentDOMTranslator uses callback to mark its own write as handled.
            // Keep that internal bookkeeping, but suppress semantic page effects.
            if (callback) callback(processedNode);
            return;
          }

          if (processedNode) {
            const { TRANSLATED_MARKER, HAS_ORIGINAL } = PAGE_TRANSLATION_ATTRIBUTES;

            if (bridge.showOriginalOnHover) {
              hoverPreviewLookup.add(
                processedNode,
                originalValue,
                getCurrentNodeValue(processedNode)
              );
            }
            
            // Determine if it was actually translated by checking for the BiDi mark
            const textContent = processedNode.nodeType === Node.TEXT_NODE ? processedNode.textContent : processedNode.value;
            const hasMark = textContent && (textContent.includes(BIDI_MARKS.RLM) || textContent.includes(BIDI_MARKS.LRM));

            if (processedNode.nodeType === Node.TEXT_NODE) {
              try {
                if (hasMark) {
                  // 1. Apply directional logic (Unicode marks + container alignment) only for RTL targets
                  if (isTargetRTL) {
                    applyNodeDirection(processedNode, settings.targetLanguage);
                  }
                  
                  // 2. Mark the parent for tooltip display regardless of target direction
                  const parent = processedNode.parentElement;
                  if (parent) {
                    parent.setAttribute(TRANSLATED_MARKER, 'true');
                    if (bridge.showOriginalOnHover) {
                      parent.setAttribute(HAS_ORIGINAL, 'true');
                    }
                  }
                  if (isAcceptedCurrent) applyTranslationFont(processedNode);
                }
              } catch (e) {
                bridge.logger.warn('Failed to apply direction/marking to node', e);
              }
            } else if (processedNode.nodeType === Node.ATTRIBUTE_NODE) {
              // For attributes, we mark the owner element only if translated
              if (hasMark && bridge.showOriginalOnHover && processedNode.ownerElement) {
                processedNode.ownerElement.setAttribute(HAS_ORIGINAL, 'true');
                processedNode.ownerElement.setAttribute(TRANSLATED_MARKER, 'true');
              }
            }
          }
          
          // Call original callback if provided (e.g., from PersistentDOMTranslator)
          if (callback) {
            currentSession.shadowMutatedNodes.add(processedNode);
            callback(processedNode);
          }
        };
        
        try {
          return originalFn.call(this, node, wrappedCallback);
        } catch (e) {
          if (e.message && e.message.includes('already been translated')) {
            bridge.logger.debug('Node already translated, skipping.', node);
            return; // Silently ignore this specific error
          }
          throw e;
        }
      };
    };

    // Intercept both initial translations and dynamic updates
    nodesTranslator.translate = wrapWithDirection(nodesTranslator.translate);
    nodesTranslator.update = wrapWithDirection(nodesTranslator.update);

    const composedExcludedSelectors = [
      ...(settings.excludedSelectors || []),
      `#${PAGE_TRANSLATION_SELECTORS.UI_HOST_MAIN}`,
      `#${PAGE_TRANSLATION_SELECTORS.UI_HOST_IFRAME}`,
      `#${PAGE_TRANSLATION_SELECTORS.TOOLTIP_ID}`,
      `.${PAGE_TRANSLATION_SELECTORS.INTERNAL_IGNORE_CLASS}`,
      `.${PAGE_TRANSLATION_SELECTORS.STANDARD_NO_TRANSLATE_CLASS}`,
      `[translate='${PAGE_TRANSLATION_SELECTORS.TRANSLATE_NO_VALUE}']`
    ];
    const nodeTypeFilter = createNodesFilter({
      // Eligibility by node type and attribute name only. The exclusion rules
      // are evaluated separately with a single ancestor walk per selector.
      ignoredSelectors: [],
      attributesList: currentSession.translatableAttributeNames,
    });
    const isExcludedElement = (element) => composedExcludedSelectors.some((selector) => {
      try {
        // `closest()` already matches the element itself, so no extra
        // `matches()` call is needed for the same selector.
        return Boolean(element.closest(selector));
      } catch {
        return false;
      }
    });
    const filter = (node) => {
      if (!nodeTypeFilter(node) || isMutableEditableNode(node)) return false;

      const owner = getFilterElement(node);
      if (!owner || isExcludedElement(owner)) return false;
      const root = owner.getRootNode?.();
      return !isShadowRoot(root) || !isExcludedAcrossShadowHosts(owner, composedExcludedSelectors);
    };

    currentSession.nodesTranslator = nodesTranslator;
    currentSession.filter = filter;
    currentSession.autoTranslateOnDOMChanges = settings.autoTranslateOnDOMChanges ?? true;

    currentSession.domTranslator = new DOMTranslator(nodesTranslator, {
      scheduler: currentSession.intersectionScheduler,
      filter: filter
    });

    const restoreDomNode = currentSession.domTranslator.restore.bind(currentSession.domTranslator);
    currentSession.domTranslator.restore = (node, callback) => {
      if (currentSession.shadowMovedNodes.has(node)) return;
      return restoreDomNode(node, callback);
    };

    const originalDomTranslate = currentSession.domTranslator.translate;
    const originalDomUpdate = currentSession.domTranslator.update;
    const getPendingAdmission = (node) => {
      const nodeData = nodesTranslator.nodeStorage.get(node);
      if (nodeData?.pageTranslationAdmission) return nodeData.pageTranslationAdmission;
      const observer = currentSession.intersectionScheduler?.intersectionObserver;
      return observer?.nodeCallbacksMap?.get(node)?.pageTranslationAdmission || null;
    };

    const mergeAdmissionCallbacks = (record, callbacks) => {
      if (callbacks instanceof Set) record.callbackGroups.add(callbacks);
      else if (typeof callbacks === 'function') record.directCallbacks.add(callbacks);
      else callbacks?.forEach?.(callback => {
        if (typeof callback === 'function') record.directCallbacks.add(callback);
      });
    };

    const makeAdmissionCallback = (record) => (node) => {
      if (record.retired || !currentSession.active || this.session !== currentSession) return;
      let firstError = null;
      const callbacks = new Set(record.directCallbacks);
      for (const group of record.callbackGroups) {
        for (const callback of group) callbacks.add(callback);
      }
      for (const callback of callbacks) {
        try {
          callback(node);
        } catch (error) {
          firstError ||= error;
        }
      }
      if (firstError) throw firstError;
    };

    const reobserveAdmission = (record, owner) => {
      removeLazyAdmission(record);
      record.owner = owner;
      const previousAdmission = currentSession.admissionContext;
      currentSession.admissionContext = record;
      try {
        currentSession.intersectionScheduler.add(record.node, record.domAction);
      } finally {
        currentSession.admissionContext = previousAdmission;
      }
    };

    const admitPrimitive = (node, callbacks = null) => {
      const owner = getFilterElement(node);
      if (!currentSession.active || this.session !== currentSession
          || window.location.href !== currentSession.url
          || !isOwnedTarget(owner, currentSession.root)
          || (node.nodeType === Node.ATTRIBUTE_NODE
            && owner.getAttributeNode(node.name) !== node)
          || (node.nodeType === Node.TEXT_NODE && !node.isConnected)
          || !filter(node)) return;
      retainAcceptedTranslation(node);
      const sourceValue = getCurrentNodeValue(node);
      const nodeData = nodesTranslator.nodeStorage.get(node);
      const accepted = nodeData?.acceptedTranslation;
      const retained = acceptedOriginals.get(node);
      if ((retained && sourceValue !== retained.text)
          || (accepted && sourceValue !== accepted.text)) {
        bridge._forgetAcceptedOriginal(node);
      }
      if (!sourceValue.trim()) return;
      if (isUnchangedSkippedNode(node, sourceValue)) return;
      clearSkippedNode(node);
      if (accepted && nodeData.updateId === accepted.updateId && accepted.text === sourceValue) return;
      const failed = nodeData?.pageTranslationFailure;
      if (failed && failed.updateId === nodeData.updateId && failed.sourceValue === sourceValue) return;
      if (failed) delete nodeData.pageTranslationFailure;

      let existing = getPendingAdmission(node);
      if (existing && !existing.retired && existing.sourceValue === sourceValue
          && existing.session === currentSession) {
        mergeAdmissionCallbacks(existing, callbacks);
        if (existing.owner !== owner) {
          if (nodeData) existing.owner = owner;
          else reobserveAdmission(existing, owner);
        }
        return;
      }
      if (existing) retireAdmission(existing, { removeObserver: existing.owner !== owner });

      const record = {
        node,
        owner,
        sourceValue,
        generation: nextTargetGeneration(node),
        session: currentSession,
        phase: 'created',
        callbackGroups: new Set(),
        directCallbacks: new Set(),
        retired: false,
      };
      mergeAdmissionCallbacks(record, callbacks);
      record.dispose = () => {
        if (record.phase === 'intersection') removeLazyAdmission(record);
        retireAdmission(record);
      };
      record.dispose.record = record;
      currentSession.admissionDisposers?.add(record.dispose);
      const previousAdmission = currentSession.admissionContext;
      currentSession.admissionContext = record;
      try {
        const completion = makeAdmissionCallback(record);
        if (nodeData && nodesTranslator.has(node)) {
          originalDomUpdate.call(currentSession.domTranslator, node, completion);
        } else {
          originalDomTranslate.call(currentSession.domTranslator, node, completion);
        }
      } catch (error) {
        retireAdmission(record);
        throw error;
      } finally {
        currentSession.admissionContext = previousAdmission;
      }
    };

    // Mirrors DOMTranslator.translate() for a single primitive node, without its
    // filter call. Discovery validates every node with `filter` in the same
    // synchronous step, so re-running the exclusion rules there only doubles
    // the selector work for every discovered node.
    const translateValidatedPrimitive = (node, callback) => {
      if (isUnchangedSkippedNode(node)) return;
      clearSkippedNode(node);
      const scheduler = currentSession.intersectionScheduler;
      if (scheduler && node.getRootNode() !== node) {
        scheduler.add(node, (target) => {
          nodesTranslator.translate(target, callback);
        });
        return;
      }
      nodesTranslator.translate(node, callback);
    };

    const translateDiscoveredPrimitive = (node, callbacks) => {
      if (currentSession.viewportFirstDiscoveryEnabled) return admitPrimitive(node, callbacks);
      const callback = callbacks instanceof Set
        ? (callbacks.size
          ? processedNode => callbacks.forEach(notify => notify?.(processedNode))
          : undefined)
        : callbacks;
      return translateValidatedPrimitive(node, callback);
    };

    currentSession.domTranslator.update = (node, callback) => {
      if (!currentSession.active || this.session !== currentSession) return;
      const retained = acceptedOriginals.get(node);
      const nodeData = nodesTranslator.nodeStorage.get(node);
      const accepted = nodeData?.acceptedTranslation;
      const currentValue = getCurrentNodeValue(node);
      if ((retained && currentValue !== retained.text)
          || (accepted && currentValue !== accepted.text)) {
        bridge._forgetAcceptedOriginal(node);
      }
      if (isUnchangedSkippedNode(node, currentValue)) return;
      clearSkippedNode(node);
      if (!isActiveTarget(node) || !filter(node)) {
        if (nodeData && accepted && currentValue !== accepted.text) {
          delete nodeData.acceptedTranslation;
        }
        return;
      }
      if (currentSession.viewportFirstDiscoveryEnabled) return admitPrimitive(node, callback);
      return originalDomUpdate.call(currentSession.domTranslator, node, callback);
    };

    if (currentSession.slicedDiscoveryEnabled) {
      const discovery = {
        queue: [],
        head: 0,
        queuedRoots: new WeakMap(),
        timer: null,
        pending: false,
        running: false,
        starting: false,
        cancelled: false,
        failed: false,
        initialTraversalStarted: false,
        initialDrainReported: false,
      };
      currentSession.discovery = discovery;

      const setDiscoveryPending = (pending) => {
        if (discovery.pending === pending) return;
        discovery.pending = pending;
        if (this.session !== currentSession) return;
        try {
          currentSession.onDiscoveryStateChange?.(pending);
        } catch (error) {
          this.logger.warn('Page Translation discovery state callback failed', error);
        }
      };

      const isCurrentDiscoveryTarget = (node) => {
        if (discovery.cancelled || discovery.failed
            || !currentSession.active || this.session !== currentSession
            || window.location.href !== currentSession.url || !node) return false;
        const owner = getFilterElement(node);
        if (!isOwnedTarget(owner, currentSession.root)) return false;
        if (node.nodeType === Node.ATTRIBUTE_NODE) {
          return owner.getAttributeNode(node.name) === node;
        }
        return node.nodeType !== Node.TEXT_NODE || node.isConnected;
      };

      const isCurrentDiscoverySession = () => !discovery.cancelled && !discovery.failed
        && currentSession.active
        && this.session === currentSession
        && window.location.href === currentSession.url;

      const createFrame = (root) => ({
        root,
        shadowRoot: isShadowRoot(root),
        iterator: document.createNodeIterator(root, NodeFilter.SHOW_ALL),
        attributeNames: null,
        attributeOwner: null,
      });

      const createViewportWindow = () => ({
        phase: 'collect',
        enumerationSteps: 0,
        candidates: [],
        geometryIndex: 0,
        visibleCandidates: [],
        otherCandidates: [],
        partitionIndex: 0,
        visibleAdmissionIndex: 0,
        otherAdmissionIndex: 0,
        canonicalDone: false,
      });

      // A text node whose value is only whitespace can never become a
      // translation target: NodesTranslator rejects it before any provider
      // request. Skipping such nodes removes both discovery steps and
      // IntersectionObserver registrations, but only when mutation handling is
      // active, because that is what guarantees that a node which later gains
      // text is rediscovered.
      const MAX_WHITESPACE_SKIPS_PER_STEP = 32;
      const isWhitespaceOnlyText = (node) => {
        const value = node.nodeValue;
        return value === null || !/\S/.test(value);
      };

      const nextDiscoveryStep = (task) => {
        if (task.rootPrimitive && !task.rootPrimitiveDone) {
          task.rootPrimitiveDone = true;
          return { node: task.rootPrimitive };
        }
        if (task.rootPrimitiveDone) return { done: true };
        let skippedWhitespace = 0;
        while (task.frames.length) {
          const frame = task.frames.at(-1);
          if (frame.attributeNames) {
            const { value: name, done } = frame.attributeNames.next();
            if (done) {
              frame.attributeNames = null;
              frame.attributeOwner = null;
            } else {
              const attribute = frame.attributeOwner.getAttributeNode(name);
              // A missing attribute is not a discovery step.
              if (attribute) return { node: attribute };
              continue;
            }
          }
          const node = frame.iterator.nextNode();
          if (!node) {
            task.frames.pop();
            return { node: null };
          }
          if (node.nodeType !== Node.ELEMENT_NODE) {
            const isUnsupportedDirectShadowText = frame.shadowRoot
              && node.nodeType === Node.TEXT_NODE
              && node.parentNode === frame.root;
            if (node.nodeType === Node.TEXT_NODE && !isUnsupportedDirectShadowText
                && currentSession.autoTranslateOnDOMChanges && isWhitespaceOnlyText(node)) {
              // The skip is bounded so a long run of whitespace nodes yields
              // back to the slice budget instead of monopolizing the thread.
              if (skippedWhitespace >= MAX_WHITESPACE_SKIPS_PER_STEP) return { node: null };
              skippedWhitespace++;
              continue;
            }
            return { node: node.nodeType === Node.TEXT_NODE && !isUnsupportedDirectShadowText ? node : null };
          }

          frame.attributeNames = currentSession.viewportFirstDiscoveryEnabled
            ? currentSession.viewportAttributeNames.values()
            : currentSession.translatableAttributeNames.values();
          frame.attributeOwner = node;
          if (node.shadowRoot && currentSession.autoTranslateOnDOMChanges
              && isCurrentDiscoverySession()) {
            registerShadowRoot(node.shadowRoot, node);
          }
          if (node.shadowRoot) task.frames.push(createFrame(node.shadowRoot));
          return { node: null };
        }
        return { done: true };
      };

      const notifyDiscoveryError = (error) => {
        discovery.failed = true;
        discovery.cancelled = true;
        if (discovery.timer !== null) {
          this.clearTimer(discovery.timer);
          discovery.timer = null;
        }
        for (const dispose of currentSession.admissionDisposers || []) dispose();
        for (const task of discovery.queue) {
          if (!task) continue;
          task.backlog.length = 0;
          task.viewportWindow = null;
        }
        discovery.queue.length = 0;
        discovery.head = 0;
        discovery.queuedRoots = new WeakMap();
        try {
          currentSession.onDiscoveryError?.(error);
        } catch (callbackError) {
          this.logger.warn('Page Translation discovery error callback failed', callbackError);
        }
        discovery.pending = false;
      };

      const scheduleDiscoverySlice = () => {
        if (discovery.timer !== null || discovery.cancelled || discovery.failed) return;
        discovery.timer = this.trackTimeout(() => {
          discovery.timer = null;
          runDiscoverySlice();
        }, 0);
      };

      const runDiscoverySlice = () => {
        if (discovery.running || discovery.cancelled || discovery.failed) return;
        if (!isCurrentDiscoverySession()) {
          currentSession.cancelDiscovery();
          return;
        }
        discovery.running = true;
        const started = Date.now();
        let steps = 0;
        try {
          while (discovery.head < discovery.queue.length
              && steps < PAGE_TRANSLATION_DISCOVERY_SLICE_MAX_STEPS
              && Date.now() - started < PAGE_TRANSLATION_DISCOVERY_SLICE_BUDGET_MS) {
            if (!isCurrentDiscoverySession()) {
              currentSession.cancelDiscovery();
              break;
            }
            const task = discovery.queue[discovery.head];
            if (!task) {
              discovery.head++;
              continue;
            }
            const viewportWindow = task.viewportWindow;
            if (task.translateNodes && viewportWindow?.phase === 'collect') {
              if (viewportWindow.enumerationSteps >= PAGE_TRANSLATION_VIEWPORT_WINDOW_ENUMERATION_STEPS
                  || viewportWindow.candidates.length >= PAGE_TRANSLATION_VIEWPORT_WINDOW_MAX_CANDIDATES) {
                viewportWindow.phase = 'geometry';
                steps++;
                continue;
              }
              const step = nextDiscoveryStep(task);
              steps++;
              viewportWindow.enumerationSteps++;
              if (step.done) {
                viewportWindow.canonicalDone = true;
                viewportWindow.phase = 'geometry';
              } else if (step.node && isCurrentDiscoveryTarget(step.node) && filter(step.node)
                  && !isUnchangedSkippedNode(step.node)) {
                viewportWindow.candidates.push({ node: step.node, visible: false });
              }
              continue;
            }

            if (task.translateNodes && viewportWindow?.phase === 'geometry') {
              if (viewportWindow.geometryIndex >= viewportWindow.candidates.length
                  || viewportWindow.geometryIndex >= PAGE_TRANSLATION_VIEWPORT_WINDOW_MAX_GEOMETRY_CHECKS) {
                viewportWindow.phase = 'partition';
                steps++;
                continue;
              }
              const candidate = viewportWindow.candidates[viewportWindow.geometryIndex++];
              steps++;
              const owner = candidate && getFilterElement(candidate.node);
              if (candidate && isCurrentDiscoveryTarget(candidate.node) && filter(candidate.node) && owner) {
                try {
                  const rect = owner.getBoundingClientRect();
                  candidate.visible = rect.bottom > 0 && rect.right > 0
                    && rect.top < (window.innerHeight || document.documentElement.clientHeight)
                    && rect.left < (window.innerWidth || document.documentElement.clientWidth);
                } catch {
                  candidate.visible = false;
                }
              }
              continue;
            }

            if (task.translateNodes && viewportWindow?.phase === 'partition') {
              if (viewportWindow.partitionIndex >= viewportWindow.candidates.length) {
                viewportWindow.phase = 'admit';
                steps++;
                continue;
              }
              const candidate = viewportWindow.candidates[viewportWindow.partitionIndex++];
              steps++;
              if (candidate) {
                (candidate.visible ? viewportWindow.visibleCandidates : viewportWindow.otherCandidates).push(candidate);
              } else {
                viewportWindow.visibleCandidates.push(null);
              }
              continue;
            }

            if (task.translateNodes && viewportWindow?.phase === 'admit') {
              if (viewportWindow.visibleAdmissionIndex < viewportWindow.visibleCandidates.length) {
                const candidate = viewportWindow.visibleCandidates[viewportWindow.visibleAdmissionIndex++];
                steps++;
                if (candidate && isCurrentDiscoveryTarget(candidate.node) && filter(candidate.node)) {
                  translateDiscoveredPrimitive(candidate.node, task.callbacks);
                }
                continue;
              }
              viewportWindow.phase = 'admit-rest';
              steps++;
              continue;
            }

            if (task.translateNodes && viewportWindow?.phase === 'admit-rest') {
              if (viewportWindow.otherAdmissionIndex >= viewportWindow.otherCandidates.length) {
                task.viewportWindow = null;
                steps++;
                continue;
              }
              const candidate = viewportWindow.otherCandidates[viewportWindow.otherAdmissionIndex++];
              steps++;
              if (candidate && isCurrentDiscoveryTarget(candidate.node) && filter(candidate.node)) {
                translateDiscoveredPrimitive(candidate.node, task.callbacks);
              }
              continue;
            }

            let step;
            if (task.translateNodes && task.backlogIndex < task.backlog.length) {
              step = { node: task.backlog[task.backlogIndex++] };
            } else {
              step = nextDiscoveryStep(task);
            }
            if (step.done) {
              task.backlog.length = 0;
              task.backlogIndex = 0;
              task.viewportWindow = null;
              discovery.queue[discovery.head++] = null;
              discovery.queuedRoots.delete(task.root);
              continue;
            }
            steps++;
            const node = step.node;
            if (!node || !isCurrentDiscoveryTarget(node) || !filter(node)) continue;
            if (!task.translateNodes) {
              task.backlog.push(node);
              continue;
            }
            translateDiscoveredPrimitive(node, task.callbacks);
          }
        } catch (error) {
          notifyDiscoveryError(error);
        } finally {
          discovery.running = false;
        }

        if (discovery.cancelled || discovery.failed) return;
        if (!isCurrentDiscoverySession()) {
          currentSession.cancelDiscovery();
          return;
        }
        if (discovery.head < discovery.queue.length) scheduleDiscoverySlice();
        else {
          discovery.queue.length = 0;
          discovery.head = 0;
          setDiscoveryPending(false);
          if (discovery.initialTraversalStarted && !discovery.initialDrainReported
              && this.session === currentSession && currentSession.active) {
            discovery.initialDrainReported = true;
            try {
              currentSession.onInitialDiscoveryDrained?.();
            } catch (error) {
              this.logger.warn('Initial discovery drain callback failed', error);
            }
          }
        }
      };

      const enqueueDiscovery = (root, callback, { translateNodes = true } = {}) => {
        if (!root || discovery.cancelled || discovery.failed
            || !isCurrentDiscoverySession()) return;
        if (translateNodes
            && [Node.TEXT_NODE, Node.ATTRIBUTE_NODE].includes(root.nodeType)) {
          try {
            if (!isCurrentDiscoveryTarget(root) || !filter(root)) return;
            translateDiscoveredPrimitive(root, callback);
          } catch (error) {
            notifyDiscoveryError(error);
          }
          return;
        }
        let task = discovery.queuedRoots.get(root);
        if (task) {
          task.translateNodes ||= translateNodes;
          if (callback) task.callbacks.add(callback);
          return;
        }
        try {
          const isInitialViewportRoot = currentSession.viewportFirstDiscoveryEnabled
            && currentSession.viewportWindowRoot === root
            && !currentSession.viewportWindowStarted;
          if (isInitialViewportRoot) {
            currentSession.viewportWindowStarted = true;
            currentSession.viewportWindowRoot = null;
          }
          task = {
            root,
            rootPrimitive: [Node.TEXT_NODE, Node.ATTRIBUTE_NODE].includes(root.nodeType) ? root : null,
            rootPrimitiveDone: false,
            frames: [Node.TEXT_NODE, Node.ATTRIBUTE_NODE].includes(root.nodeType) ? [] : [createFrame(root)],
            translateNodes,
            backlog: [],
            backlogIndex: 0,
            viewportWindow: isInitialViewportRoot ? createViewportWindow() : null,
            callbacks: new Set(callback ? [callback] : []),
          };
        } catch (error) {
          notifyDiscoveryError(error);
          return;
        }
        discovery.queuedRoots.set(root, task);
        discovery.queue.push(task);
        if (!discovery.pending) {
          discovery.starting = true;
          setDiscoveryPending(true);
          discovery.starting = false;
        }
        if (!discovery.running && !discovery.starting && discovery.timer === null) runDiscoverySlice();
      };

      currentSession.enqueueDiscovery = enqueueDiscovery;
      currentSession.cancelDiscovery = () => {
        if (discovery.cancelled) return;
        discovery.cancelled = true;
        if (discovery.timer !== null) {
          this.clearTimer(discovery.timer);
          discovery.timer = null;
        }
        for (const dispose of currentSession.admissionDisposers || []) dispose();
        for (const task of discovery.queue) {
          if (!task) continue;
          task.backlog.length = 0;
          task.viewportWindow = null;
          task.callbacks.clear();
        }
        discovery.queue.length = 0;
        discovery.head = 0;
        discovery.queuedRoots = new WeakMap();
        setDiscoveryPending(false);
      };
      currentSession.cancelDiscoveryUnder = (subtree) => {
        let hasPendingTask = false;
        for (const dispose of currentSession.admissionDisposers || []) {
          if (isComposedDescendant(subtree, dispose.record?.owner)) dispose();
        }
        for (let index = discovery.head; index < discovery.queue.length; index++) {
          const task = discovery.queue[index];
          if (!task) continue;
          if (!isComposedDescendant(subtree, task.root)) {
            if (task.viewportWindow) {
              const retireCandidatesUnderSubtree = (candidates) => {
                for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
                  const candidate = candidates[candidateIndex];
                  if (!candidate) continue;
                  const owner = candidate.node.nodeType === Node.ATTRIBUTE_NODE
                    ? candidate.node.ownerElement : getComposedParent(candidate.node);
                  if (isComposedDescendant(subtree, owner)) candidates[candidateIndex] = null;
                }
              };
              retireCandidatesUnderSubtree(task.viewportWindow.candidates);
              retireCandidatesUnderSubtree(task.viewportWindow.visibleCandidates);
              retireCandidatesUnderSubtree(task.viewportWindow.otherCandidates);
            }
            hasPendingTask = true;
            continue;
          }
          task.backlog.length = 0;
          task.backlogIndex = 0;
          task.viewportWindow = null;
          task.callbacks.clear();
          discovery.queue[index] = null;
          discovery.queuedRoots.delete(task.root);
        }
        if (!hasPendingTask) {
          discovery.queue.length = 0;
          discovery.head = 0;
          if (discovery.timer !== null) {
            this.clearTimer(discovery.timer);
            discovery.timer = null;
          }
          setDiscoveryPending(false);
        }
      };
      currentSession.domTranslator.translate = (node, callback) => {
        discovery.initialTraversalStarted = true;
        enqueueDiscovery(node, callback);
      };
    }

    const markShadowMutation = (node) => currentSession.shadowMutatedNodes.add(node);

    const unregisterShadowRoot = (shadowRoot) => {
      const registration = currentSession.shadowRoots.get(shadowRoot);
      if (!registration) return;
      registration.observer.disconnect();
      currentSession.shadowRoots.delete(shadowRoot);
    };

    const unregisterShadowRootsUnder = (subtree) => {
      currentSession.cancelDiscoveryUnder?.(subtree);
      for (const [shadowRoot, registration] of currentSession.shadowRoots) {
        if (isComposedDescendant(subtree, registration.host)) {
          unregisterShadowRoot(shadowRoot);
        }
      }
    };

    const discoverShadowRoots = (subtree) => {
      if (currentSession.slicedDiscoveryEnabled) {
        currentSession.enqueueDiscovery(subtree, null, { translateNodes: false });
        return;
      }
      walkOpenShadowTree(subtree, (element) => {
        if (element.shadowRoot) registerShadowRoot(element.shadowRoot, element);
      });
    };

    const translateAddedNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.parentElement) return;
        if (currentSession.domTranslator.has(node) || isUnchangedSkippedNode(node)) return;
      } else if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      currentSession.domTranslator.translate(node, markShadowMutation);
    };

    const restoreRemovedNode = (node) => {
      if (isOwnedTarget(node, currentSession.root)) return;
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) return;
      currentSession.domTranslator.restore(node);
      unregisterShadowRootsUnder(node);
    };

    const processShadowMutations = (shadowRoot, mutations) => {
      const registration = currentSession.shadowRoots.get(shadowRoot);
      if (!registration) return;
      if (!currentSession.active
          || this.session !== currentSession
          || !isOwnedTarget(registration.host, currentSession.root)) {
        unregisterShadowRoot(shadowRoot);
        return;
      }

      const childChanges = new Map();
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          if (currentSession.shadowMutatedNodes.has(mutation.target)) {
            currentSession.shadowMutatedNodes.delete(mutation.target);
          } else if (currentSession.domTranslator.has(mutation.target)) {
            currentSession.domTranslator.update(mutation.target, markShadowMutation);
          } else if (mutation.target.parentElement) {
            currentSession.domTranslator.translate(mutation.target, markShadowMutation);
          }
          continue;
        }

        if (mutation.type === 'attributes') {
          const attribute = mutation.target.attributes.getNamedItem(mutation.attributeName);
          if (!attribute) continue;
          if (currentSession.shadowMutatedNodes.has(attribute)) {
            currentSession.shadowMutatedNodes.delete(attribute);
          } else if (currentSession.domTranslator.has(attribute)) {
            currentSession.domTranslator.update(attribute, markShadowMutation);
          } else {
            currentSession.domTranslator.translate(attribute, markShadowMutation);
          }
          continue;
        }

        if (mutation.type !== 'childList') continue;
        for (const node of mutation.addedNodes) {
          const change = childChanges.get(node) || { added: 0, removed: 0 };
          change.added++;
          childChanges.set(node, change);
        }
        for (const node of mutation.removedNodes) {
          const change = childChanges.get(node) || { added: 0, removed: 0 };
          change.removed++;
          childChanges.set(node, change);
        }
      }

      for (const [node, change] of childChanges) {
        if (change.added > change.removed) {
          translateAddedNode(node);
          discoverShadowRoots(node);
        } else if (change.removed > change.added) {
          restoreRemovedNode(node);
        }
      }
    };

    const registerShadowRoot = (shadowRoot, host) => {
      if (currentSession.shadowRoots.has(shadowRoot)
          || !currentSession.active
          || this.session !== currentSession
          || window.location.href !== currentSession.url
          || !isOwnedTarget(host, currentSession.root)) return;

      const observer = new MutationObserver((mutations) => {
        processShadowMutations(shadowRoot, mutations);
      });
      currentSession.shadowRoots.set(shadowRoot, { host, observer });
      observer.observe(shadowRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    };

    const processDiscoveryMutations = (mutations) => {
      if (!currentSession.active || this.session !== currentSession) return;
      const childChanges = new Map();
      for (const mutation of mutations) {
        if (mutation.type !== 'childList') continue;
        for (const node of mutation.addedNodes) {
          const change = childChanges.get(node) || { added: 0, removed: 0 };
          change.added++;
          childChanges.set(node, change);
        }
        for (const node of mutation.removedNodes) {
          const change = childChanges.get(node) || { added: 0, removed: 0 };
          change.removed++;
          childChanges.set(node, change);
        }
      }
      for (const [node, change] of childChanges) {
        if (change.added > change.removed) discoverShadowRoots(node);
        else if (change.removed > change.added) {
          if (isOwnedTarget(node, currentSession.root)) {
            currentSession.shadowMovedNodes.add(node);
            queueMicrotask(() => currentSession.shadowMovedNodes.delete(node));
          } else {
            unregisterShadowRootsUnder(node);
          }
        }
      }
    };

    currentSession.startShadowPersistence = (root) => {
      if (currentSession.shadowPersistenceStarted) return;
      currentSession.shadowPersistenceStarted = true;
      currentSession.shadowDiscoveryObserver = new MutationObserver(processDiscoveryMutations);
      currentSession.shadowDiscoveryObserver.observe(root, { childList: true, subtree: true });
      if (!currentSession.slicedDiscoveryEnabled) discoverShadowRoots(root);
    };

    currentSession.stopShadowPersistence = () => {
      currentSession.shadowDiscoveryObserver?.disconnect();
      currentSession.shadowDiscoveryObserver = null;
      for (const registration of currentSession.shadowRoots.values()) {
        registration.observer.disconnect();
      }
      currentSession.shadowRoots.clear();
      currentSession.shadowPersistenceStarted = false;
    };

    // We always wrap in PersistentDOMTranslator to handle dynamic content consistently
    currentSession.persistentTranslator = new PersistentDOMTranslator(currentSession.domTranslator);

    this.session = currentSession;
  }

  translate(element) {
    if (!this.session?.active || window.location.href !== this.session.url) return;
    this.session.root = element;
    
    // Respect auto-translate setting: 
    // Use persistentTranslator (MutationObserver) only if enabled.
    // Otherwise, use basic domTranslator for a single-pass translation.
    if (this.session.autoTranslateOnDOMChanges && this.session.persistentTranslator) {
      this.logger.debug('Starting persistent translation (Auto-translate enabled)');
      this.session.startShadowPersistence?.(element);
      if (this.session.viewportFirstDiscoveryEnabled && !this.session.viewportWindowStarted) {
        this.session.viewportWindowRoot = element;
      }
      this.session.persistentTranslator.translate(element);
    } else if (this.session.domTranslator) {
      this.logger.debug('Starting single-pass translation (Auto-translate disabled)');
      if (this.session.viewportFirstDiscoveryEnabled && !this.session.viewportWindowStarted) {
        this.session.viewportWindowRoot = element;
      }
      this.session.domTranslator.translate(element);
    }
  }

  getTranslationRoot() {
    return this.session?.root || null;
  }

  stopPersistence() {
    // Retain restore storage, but invalidate pending writers and lazy callbacks.
    if (this.session) {
      this.session.active = false;
      this.session.cancelDiscovery?.();
    }
    if (this.session && this.session.persistentTranslator) {
      try {
        this.session.stopShadowPersistence?.();
        this.session.intersectionScheduler?.intersectionObserver?.intersectionObserver?.disconnect();
        const pt = this.session.persistentTranslator;
        // Search for the observer in observedNodesStorage (it's a Map of node -> XMutationObserver)
        if (pt.observedNodesStorage) {
          for (const observer of pt.observedNodesStorage.values()) {
            observer.disconnect();
          }
          // Do NOT clear storage, so PersistentDOMTranslator.restore can still find the node if called later
        }
      } catch (e) {
        this.logger.warn('Failed to stop persistence:', e.message);
      }
    }
  }

  restore(element) {
    if (!this.session) {
      const ownerDocument = element?.nodeType === Node.DOCUMENT_NODE ? element : element?.ownerDocument;
      for (const reference of this.acceptedOriginalNodes) {
        const node = reference.deref();
        if (!node) continue;
        const retained = this.acceptedOriginals.get(node);
        const isSameOwnedValue = retained
          && retained.document === ownerDocument
          && (node.nodeType === Node.ATTRIBUTE_NODE
            ? node.ownerElement?.getAttributeNode(node.name) === node
              && node.value === retained.text
              && node.ownerElement?.isConnected
            : node.nodeValue === retained.text && node.isConnected);
        if (isSameOwnedValue) {
          if (node.nodeType === Node.ATTRIBUTE_NODE) node.value = retained.originalText;
          else node.nodeValue = retained.originalText;
        }
        this._forgetAcceptedOriginal(node);
      }
      this.acceptedOriginalNodes.clear();
      this.restorableOriginalCount = 0;
      this.acceptedOriginals = new WeakMap();
      return;
    }

    const currentSession = this.session;
    currentSession.cancelDiscovery?.();
    try {
      const ownedRoot = currentSession.root || element;
      restoreSessionFontOwnership(currentSession, this.logger);
      currentSession.stopShadowPersistence?.();

      // 1. Surgical Restore: Revert all direction and alignment changes
      restoreElementDirection(ownedRoot, { shadowAware: true });

      const pt = currentSession.persistentTranslator;
      const dt = currentSession.domTranslator;

      // 2. Check if the node is still actively observed
      const isObserved = pt && pt.observedNodesStorage && pt.observedNodesStorage.has(element);

      if (isObserved) {
        pt.restore(ownedRoot);
      } else if (dt) {
        // Fallback to direct DOM restore if persistence was stopped or node is not in observer storage
        dt.restore(ownedRoot);
      }
    } catch (e) {
      this.logger.warn('[Bridge] Restore failed:', e.message);
      // Last resort fallback directly on domTranslator
      if (currentSession.domTranslator) {
        try { currentSession.domTranslator.restore(currentSession.root || element); } catch {
          // Silent fallback
        }
      }
    } finally {
      this.cleanup();
      this.acceptedOriginalNodes.clear();
      this.restorableOriginalCount = 0;
      this.acceptedOriginals = new WeakMap();
    }
  }

  cleanup() {
    if (!this.session) return;

    const currentSession = this.session;
    currentSession.active = false;
    currentSession.cancelDiscovery?.();
    this.clearAllTimers();

    try {
      currentSession.stopShadowPersistence?.();
    } catch (e) {
      this.logger.error('Bridge Cleanup failed', e);
    }

    try {
      restoreSessionFontOwnership(currentSession, this.logger);
    } catch (e) {
      this.logger.debug('Page Translation font cleanup restore skipped', e);
    }

    try {
      // 1. Manually disconnect all internal observers just in case
      const pt = currentSession.persistentTranslator;
      if (pt && pt.observedNodesStorage) {
        for (const observer of pt.observedNodesStorage.values()) {
          observer.disconnect();
        }
        pt.observedNodesStorage.clear();
      }

      const is = currentSession.intersectionScheduler;
      if (is && is.intersectionObserver && is.intersectionObserver.intersectionObserver) {
        is.intersectionObserver.intersectionObserver.disconnect();
      }
    } catch (e) {
      this.logger.error('Bridge Cleanup failed', e);
    } finally {
      this.session = null;
    }
  }
}
