import { iterateSelectRenderedElementAncestors, iterateSelectRenderedNodes } from '../utils/shadowDom.js';

function isSameRenderedPath(node, capturedPath) {
  let index = 0;
  for (const ancestor of iterateSelectRenderedElementAncestors(node)) {
    if (ancestor !== capturedPath[index]) return false;
    index += 1;
  }
  return index === capturedPath.length;
}

export function createSelectElementDirectionProtection(nodes, rootElement = null) {
  const ancestorsByNode = new Map();
  const renderedPathsByNode = new Map();
  const blockersByContainer = new Map();
  const committedDirectionsByContainer = new Map();
  const deferredFontTargets = new Map();
  const capturedNodes = new Set();
  const relevantSlotRoots = new Set();
  let ownershipValid = true;
  const observers = [];
  const observedRoots = new Set();

  for (const node of nodes) {
    if (node) capturedNodes.add(node);
    const renderedPath = [...iterateSelectRenderedElementAncestors(node)];
    renderedPathsByNode.set(node, renderedPath);
    const rootIndex = renderedPath.indexOf(rootElement);
    const ancestors = rootIndex >= 0 ? renderedPath.slice(0, rootIndex + 1) : renderedPath;
    ancestorsByNode.set(node, ancestors);
    for (const ancestor of renderedPath) capturedNodes.add(ancestor);
    for (const ancestor of ancestors) {
      if (!blockersByContainer.has(ancestor)) blockersByContainer.set(ancestor, new Set());
      blockersByContainer.get(ancestor).add(node);
    }
    for (let current = node?.parentNode; current; current = current.parentNode || current.host) {
      if ([Node.ELEMENT_NODE, Node.DOCUMENT_NODE, Node.DOCUMENT_FRAGMENT_NODE].includes(current.nodeType)) {
        capturedNodes.add(current);
      }
      if (current.nodeType === Node.ELEMENT_NODE && current.shadowRoot) {
        relevantSlotRoots.add(current.shadowRoot);
      }
    }
  }
  if (rootElement) {
    for (const node of iterateSelectRenderedNodes(rootElement)) {
      if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && node.host) relevantSlotRoots.add(node);
    }
  }

  const containsSlot = node => node.nodeType === Node.ELEMENT_NODE
    && (node.tagName === 'SLOT' || Boolean(node.querySelector('slot')));
  const containsMeaningfulText = node => (
    node.nodeType === Node.TEXT_NODE
      ? Boolean(node.nodeValue?.trim())
      : [...(node.childNodes || [])].some(containsMeaningfulText)
  );
  const isWithinFormattingContainer = target => {
    const start = target.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? target.host : target;
    for (const ancestor of iterateSelectRenderedElementAncestors(start)) {
      if (blockersByContainer.has(ancestor)) return true;
    }
    return false;
  };
  const affectsSlotOwnership = record => {
    const shadowRoot = record.target.nodeType === Node.DOCUMENT_FRAGMENT_NODE
      ? record.target
      : record.target.getRootNode?.();
    if (!relevantSlotRoots.has(shadowRoot)) return false;
    const slotStructureChanged = record.type === 'attributes'
      ? record.target.tagName === 'SLOT' && record.attributeName === 'name'
      : record.type === 'childList'
      && [...record.addedNodes, ...record.removedNodes].some(containsSlot);
    return slotStructureChanged
      && nodes.some(node => !isSameRenderedPath(node, renderedPathsByNode.get(node) || []));
  };

  const containsCapturedNode = changedNode => {
    for (const capturedNode of capturedNodes) {
      if (
        changedNode === capturedNode
        || (changedNode.nodeType === Node.ELEMENT_NODE && changedNode.contains(capturedNode))
      ) return true;
    }
    return false;
  };
  const affectsOwnership = record => {
    if (affectsSlotOwnership(record)) return true;
    if (record.type === 'attributes') return capturedNodes.has(record.target);
    if (record.type !== 'childList') return false;
    if (isWithinFormattingContainer(record.target)
      && [...record.addedNodes].some(containsMeaningfulText)) return true;
    return [...record.addedNodes, ...record.removedNodes].some(containsCapturedNode);
  };

  if (rootElement && typeof MutationObserver !== 'undefined') {
    const observe = (root, subtree = false) => {
      if (observedRoots.has(root)) return;
      observedRoots.add(root);
      const observer = new MutationObserver(records => {
        if (records.some(affectsOwnership)) ownershipValid = false;
      });
      observers.push(observer);
      observer.observe(root, {
        subtree,
        childList: true,
        attributes: true,
        attributeFilter: ['name', 'slot'],
      });
    };
    try {
      observe(rootElement, true);
      for (const ancestors of ancestorsByNode.values()) {
        for (const ancestor of ancestors) {
          const root = ancestor.getRootNode?.();
          if (root?.host) observe(root, true);
        }
      }
      for (const root of relevantSlotRoots) observe(root, true);
      for (const node of nodes) {
        for (let current = node; current; current = current.parentNode || current.host) {
          if ([Node.ELEMENT_NODE, Node.DOCUMENT_NODE, Node.DOCUMENT_FRAGMENT_NODE].includes(current.nodeType)) {
            observe(current);
          }
        }
      }
    } catch (error) {
      for (const observer of observers) observer.disconnect();
      throw error;
    }
  } else if (rootElement) {
    ownershipValid = false;
  }

  const isValid = () => {
    for (const observer of observers) {
      if (observer.takeRecords().some(affectsOwnership)) ownershipValid = false;
    }
    return ownershipValid;
  };

  return {
    prepareCommit(changedNodes, directionsByNode = new Map()) {
      const changedDirectionByContainer = new Map(committedDirectionsByContainer);
      const changedCountsByContainer = new Map();
      for (const node of changedNodes) {
        for (const ancestor of ancestorsByNode.get(node) || []) {
          changedCountsByContainer.set(
            ancestor,
            (changedCountsByContainer.get(ancestor) || 0) + 1
          );
          const direction = directionsByNode.get(node);
          if (direction) {
            const current = changedDirectionByContainer.get(ancestor);
            changedDirectionByContainer.set(
              ancestor,
              current === 'rtl' || direction === 'rtl' ? 'rtl' : 'ltr'
            );
          }
        }
      }

      return {
        canFormat(node) {
          if (!isValid() || !isSameRenderedPath(node, renderedPathsByNode.get(node) || [])) {
            ownershipValid = false;
            return false;
          }
          return true;
        },
        blockedContainersFor(node) {
          if (!this.canFormat(node)) return new Set();
          return new Set((ancestorsByNode.get(node) || []).filter(ancestor => (
            blockersByContainer.get(ancestor).size
              > (changedCountsByContainer.get(ancestor) || 0)
          )));
        },
        canMutateContainer(node, container) {
          if (!this.canFormat(node)) return false;
          const blockers = blockersByContainer.get(container);
          return Boolean(blockers)
            && blockers.size <= (changedCountsByContainer.get(container) || 0);
        },
        fontTargetsForCommit(requests = []) {
          const candidates = new Map(deferredFontTargets);
          for (const request of requests) candidates.set(request.target, request);
          return [...candidates.values()].filter(({ node, target }) => (
            this.canMutateContainer(node, target)
          ));
        },
        directionFor(container, fallback) {
          return changedDirectionByContainer.get(container) || fallback;
        },
        commit(fontRequests = [], appliedFontTargets = []) {
          if (!isValid()) return;
          for (const node of changedNodes) {
            for (const ancestor of ancestorsByNode.get(node) || []) {
              blockersByContainer.get(ancestor).delete(node);
            }
          }
          for (const [container, direction] of changedDirectionByContainer) {
            committedDirectionsByContainer.set(container, direction);
          }
          for (const request of fontRequests) {
            if (!appliedFontTargets.includes(request.target)) {
              deferredFontTargets.set(request.target, request);
            }
          }
          for (const target of appliedFontTargets) deferredFontTargets.delete(target);
        },
      };
    },
    dispose() {
      for (const observer of observers) observer.disconnect();
    },
  };
}
