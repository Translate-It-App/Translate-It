const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

export function inspectPairedOutput(output, markerIds, namespace, style = 'paired', literalMarkup = []) {
  const expected = markerIds.map(String);
  const text = String(output ?? '');
  const errors = [];
  const spans = new Map();
  const foundIds = new Set();
  const markerTokens = [];
  const edges = new Map(expected.map(id => [id, { OPEN: 0, CLOSE: 0 }]));
  const openedIds = new Set();
  const stack = [];
  let previous = -1;
  const withoutKnownLiterals = literalMarkup.reduce((value, literal) => value.replaceAll(literal, ''), text);
  if (/<\/?[a-z][^>]*>/iu.test(withoutKnownLiterals)) errors.push('unexpected-html');
  const pattern = style === 'placeholder'
    ? new RegExp(`__(END)?${escapeRegExp(namespace)}TAG(\\d+)__`, 'gu')
    : new RegExp(`\\[\\[(${escapeRegExp(namespace)}):(\\d+):(OPEN|CLOSE)\\]\\]`, 'gu');
  const markerLike = [...text.matchAll(style === 'placeholder' ? /__.*?__/gu : /\[\[.*?\]\]/gu)].filter(match => match[0].includes(namespace));
  const recognized = [...text.matchAll(pattern)];
  if (markerLike.length !== recognized.length) errors.push('modified-markers');
  for (const match of text.matchAll(pattern)) {
    markerTokens.push(match[0]);
    const id = style === 'placeholder' ? match[2] : match[2];
    const edge = style === 'placeholder' ? (match[1] ? 'CLOSE' : 'OPEN') : match[3];
    const position = expected.indexOf(id);
    if (position < 0) { errors.push('unexpected-marker'); continue; }
    edges.get(id)[edge] += 1;
    foundIds.add(id);
    if (edge === 'OPEN') {
      if (position < previous) errors.push('reordered-markers');
      previous = position;
      if (openedIds.has(id)) errors.push('duplicate-marker');
      openedIds.add(id);
      stack.push({ id, start: match.index + match[0].length });
    } else {
      const open = stack.pop();
      if (!open || open.id !== id) errors.push('invalid-nesting');
      else spans.set(id, text.slice(open.start, match.index));
    }
  }
  if (stack.length) errors.push('missing-close-marker');
  for (const id of expected) if (!foundIds.has(id) || !spans.has(id)) errors.push('missing-marker');
  if (errors.includes('missing-close-marker') || markerTokens.length !== expected.length * 2) errors.push('malformed-markers');
  if (errors.includes('missing-marker') || errors.includes('duplicate-marker')) errors.push('missing-or-duplicate-markers');
  if (errors.includes('unexpected-marker')) errors.push('unknown-markers');
  if (errors.includes('invalid-nesting')) errors.push('malformed-or-nested-markers');
  const unique = [...new Set(errors)];
  const survival = expected.length ? expected.every(id => edges.get(id).OPEN === 1 && edges.get(id).CLOSE === 1)
    && markerTokens.length === expected.length * 2 && !errors.includes('unexpected-marker') && !errors.includes('modified-markers') : null;
  return {
    valid: unique.length === 0, errors: unique, spans, markerTokens,
    markerSurvival: survival, markerEdges: Object.fromEntries(edges), structuralValidity: unique.length === 0, expectedIds: expected, style,
    pattern: style === 'placeholder'
      ? new RegExp(`__(END)?${escapeRegExp(namespace)}TAG(\\d+)__`, 'gu')
      : new RegExp(`\\[\\[(${escapeRegExp(namespace)}):(\\d+):(OPEN|CLOSE)\\]\\]`, 'gu'),
  };
}

export function inspectTagOutput(output, root, protectedSlots = []) {
  const text = String(output ?? '');
  const errors = [];
  let expected;
  try { expected = topology(root); } catch { return { valid: false, errors: ['unsupported-original-topology'], markerSurvival: null }; }
  const tags = [...text.matchAll(/<\/?([a-z][a-z0-9-]*)\s*\/?>/giu)];
  const stripped = text.replace(/<\/?([a-z][a-z0-9-]*)\s*\/?>/giu, '');
  if (/<[^>]*>/u.test(stripped)) errors.push('malformed-or-attributed-tag');
  const tree = { children: [] };
  const stack = [tree];
  let cursor = 0;
  for (const match of tags) {
    if (match.index > cursor) stack.at(-1).children.push({ text: text.slice(cursor, match.index) });
    const closing = match[0].startsWith('</');
    const tag = match[1].toLowerCase();
    if (!closing) {
      const node = { tag, children: [] };
      stack.at(-1).children.push(node);
      if (!voidTags.has(tag) && !/\/\s*>$/u.test(match[0])) stack.push(node);
    } else if (stack.length < 2 || stack.at(-1).tag !== tag) errors.push('invalid-tag-nesting');
    else stack.pop();
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) stack.at(-1).children.push({ text: text.slice(cursor) });
  if (stack.length !== 1) errors.push('missing-close-tag');
  const check = (source, result) => {
    if (source.length !== result.length) { errors.push('tag-count-mismatch'); return; }
    source.forEach((entry, index) => {
      const found = result[index];
      if (entry.kind === 'text') {
        if (!found || !('text' in found)) errors.push('tag-text-slot-mismatch');
        else if (!/^\s*$/u.test(entry.node.nodeValue) && /^\s*$/u.test(found.text)) errors.push('lost-translatable-content');
        else if (/^\s*$/u.test(entry.node.nodeValue) !== /^\s*$/u.test(found.text)) errors.push('tag-whitespace-mismatch');
        else if (protectedSlots.some(slot => slot.token === entry.node.nodeValue) && found.text !== entry.node.nodeValue) errors.push('modified-protected-boundary');
      } else if (!found || found.tag !== entry.tag) errors.push('tag-topology-mismatch');
      else {
        found.id = entry.id;
        check(entry.children, found.children);
      }
    });
  };
  check(expected.children, tree.children);
  const unique = [...new Set(errors)];
  return { valid: unique.length === 0, errors: unique, tree, markerSurvival: null, structuralValidity: unique.length === 0 };
}

function invalid(reason) { return { applied: false, reason, fallbackEligible: true }; }

function parseMarkedTree(output, validation) {
  const tokens = [];
  const tokenPattern = validation.pattern;
  if (!tokenPattern) return null;
  tokenPattern.lastIndex = 0;
  let offset = 0;
  for (const match of output.matchAll(tokenPattern)) {
    if (match.index > offset) tokens.push({ text: output.slice(offset, match.index) });
    tokens.push({ id: match[2], edge: validation.style === 'placeholder' ? (match[1] ? 'close' : 'open') : match[3].toLowerCase() });
    offset = match.index + match[0].length;
  }
  if (offset < output.length) tokens.push({ text: output.slice(offset) });
  const root = { children: [] };
  const stack = [root];
  for (const token of tokens) {
    if ('text' in token) stack.at(-1).children.push(token);
    else if (token.edge === 'open') {
      const item = { id: token.id, children: [] };
      stack.at(-1).children.push(item);
      stack.push(item);
    } else {
      if (stack.length < 2 || stack.at(-1).id !== token.id) return null;
      stack.pop();
    }
  }
  return stack.length === 1 ? root : null;
}

function topology(root) {
  let next = 0;
  const elements = [];
  const describe = node => [...node.childNodes].map(child => {
    if (child.nodeType === 3) return { kind: 'text', node: child };
    if (child.nodeType !== 1) throw new Error('unsupported-node');
    const id = String(++next);
    elements.push({ id, node: child, tag: child.localName });
    return { kind: 'element', id, node: child, tag: child.localName, children: describe(child) };
  });
  return { children: describe(root), elements };
}

const decodeSerializedText = value => value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#\d+|#x[\da-f]+);/giu, entity => {
  const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': '\u00a0' };
  if (named[entity.toLowerCase()] !== undefined) return named[entity.toLowerCase()];
  const numeric = entity.match(/^&#(x[\da-f]+|\d+);$/iu)?.[1];
  if (!numeric) return entity;
  const codePoint = numeric[0].toLowerCase() === 'x' ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
  return Number.isFinite(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
});

function planChildren(expected, translated, protectedSlots = [], decodeEntities = false) {
  if (expected.length !== translated.length) throw new Error('ambiguous-text-segmentation');
  const protectedByNode = new Map(protectedSlots.map(slot => [slot.node, slot]));
  const plan = [];
  for (let index = 0; index < expected.length; index++) {
    const source = expected[index];
    const result = translated[index];
    if (source.kind === 'text') {
      if (!('text' in result)) throw new Error('text-slot-mismatch');
      const protectedSlot = protectedByNode.get(source.node);
      if (protectedSlot && result.text !== protectedSlot.token) throw new Error('modified-protected-boundary');
      const value = protectedSlot ? protectedSlot.original : decodeEntities ? decodeSerializedText(result.text) : result.text;
      const before = source.node.nodeValue;
      if (!protectedSlot && !/^\s*$/u.test(before) && /^\s*$/u.test(value)) throw new Error('lost-translatable-content');
      if (!protectedSlot && ((/^\s*$/u.test(before) && !/^\s*$/u.test(value))
          || (/^\s/u.test(before) && !/^\s/u.test(value))
          || (/\s$/u.test(before) && !/\s$/u.test(value)))) throw new Error('whitespace-slot-changed');
      plan.push({ node: source.node, value, protected: Boolean(protectedSlot) });
    } else {
      if (result.id !== source.id) throw new Error('marker-association-mismatch');
      plan.push(...planChildren(source.children, result.children, protectedSlots, decodeEntities));
    }
  }
  return plan;
}

export function validateAnchorTopology(expected, translated) {
  if (!Array.isArray(expected) || !Array.isArray(translated)) return false;
  const sourceElements = expected.filter(item => item.kind === 'element');
  const translatedElements = translated.filter(item => !('text' in item));
  return sourceElements.length === translatedElements.length
    && sourceElements.every((source, index) => source.id === translatedElements[index].id
      && (!translatedElements[index].tag || source.tag === translatedElements[index].tag)
      && validateAnchorTopology(source.children, translatedElements[index].children));
}

export function validateMarkedTopology({ validation, output, root, protectedSlots = [] }) {
  if (!validation?.valid) return { ...validation, valid: false, structuralValidity: false };
  let original;
  let tree;
  try {
    original = topology(root);
    tree = validation.tree ?? parseMarkedTree(String(output ?? ''), validation);
    const anchorSafe = Boolean(tree && validateAnchorTopology(original.children, tree.children)
      && original.elements.length === validation.expectedIds.length);
    if (!tree || !anchorSafe) throw new Error('marker-topology-mismatch');
    planChildren(original.children, tree.children, protectedSlots, validation.decodeEntities);
    return { ...validation, valid: true, structuralValidity: true, parsedTreeAvailable: true,
      anchorValidation: 'safe', tree, protectedSlots, expectedTopology: original.children };
  } catch (error) {
    const anchorSafe = Boolean(tree && original && validateAnchorTopology(original.children, tree.children)
      && original.elements.length === validation.expectedIds.length);
    return {
      ...validation,
      valid: false,
      structuralValidity: false,
      parsedTreeAvailable: Boolean(tree),
      anchorValidation: anchorSafe ? 'safe' : 'unsafe',
      tree,
      protectedSlots,
      expectedTopology: original?.children ?? (() => { try { return topology(root).children; } catch { return null; } })(),
      errors: [...new Set([...(validation.errors ?? []), error.message])],
    };
  }
}

/** Rebuilds text in trusted existing text nodes; provider output is never parsed as HTML. */
export function reconstructValidatedOutput({ validation, output, root, targets, protectedNodes = [], signal }) {
  if (signal?.aborted) return invalid('cancelled');
  if (!validation?.valid) return invalid('invalid-marker-output');
  if (!root?.isConnected) return invalid('target-map-mismatch');
  let original;
  try { original = topology(root); } catch { return invalid('unsupported-original-topology'); }
  const textTargets = targets ?? [];
  const allOriginalText = [];
  const collectOriginal = node => { for (const child of node.childNodes) child.nodeType === 3 ? allOriginalText.push(child) : collectOriginal(child); };
  collectOriginal(root);
  if (textTargets.length !== allOriginalText.length
      || textTargets.some(({ node, original: value }, index) => node !== allOriginalText[index] || !node.isConnected || node.nodeValue !== value)) return invalid('stale-target');
  if (protectedNodes.some(({ node, original: value }) => !node?.isConnected || node.textContent !== value)) return invalid('protected-content-changed');
  const tree = validation.tree ?? parseMarkedTree(String(output ?? ''), validation);
  if (!tree) return invalid('malformed-marked-tree');
  let plan;
  try {
    if (validation.expectedIds && original.elements.length !== validation.expectedIds.length) throw new Error('marker-topology-mismatch');
    plan = planChildren(original.children, tree.children, validation.protectedSlots ?? [], validation.decodeEntities);
  } catch (error) { return invalid(error.message); }
  const protectedTextNodes = new Set();
  protectedNodes.forEach(({ node }) => {
    const visit = current => {
      for (const child of current.childNodes ?? []) child.nodeType === 3 ? protectedTextNodes.add(child) : visit(child);
    };
    visit(node);
  });
  if (plan.some(({ node, value }) => protectedTextNodes.has(node) && value !== node.nodeValue)) return invalid('protected-content-would-change');
  const allNodes = [];
  const collect = node => { for (const child of node.childNodes) child.nodeType === 3 ? allNodes.push(child) : collect(child); };
  collect(root);
  if (allNodes.length !== plan.length || plan.some((entry, index) => entry.node !== allNodes[index])) return invalid('unsupported-text-node-mapping');
  const originals = plan.map(entry => entry.node.nodeValue);
  try {
    plan.forEach(entry => { entry.node.nodeValue = entry.value; });
    const visible = plan.map(entry => entry.value).join('');
    if (root.textContent !== visible) throw new Error('visible-text-mismatch');
  } catch (error) {
    plan.forEach((entry, index) => { entry.node.nodeValue = originals[index]; });
    return { ...invalid('write-failed-rolled-back'), error: error.message };
  }
  return { applied: true, targets: plan.map(({ node }) => ({ node })), originals, translatedText: root.textContent, fallbackEligible: false };
}

export function evaluateLiveReconstruction({ record, validation, output, root, targets, protectedNodes = [], signal }) {
  record.reconstructionAttempted = false;
  if (!validation?.valid) {
    record.reconstructionStatus = 'rejected-structural-validation';
    record.fallbackStatus = 'eligible';
    return { attempted: false, status: record.reconstructionStatus, fallbackEligible: true };
  }
  record.reconstructionAttempted = true;
  const result = reconstructValidatedOutput({ validation, output, root, targets, protectedNodes, signal });
  record.reconstructionStatus = result.applied ? 'success' : `rejected-${result.reason}`;
  record.fallbackStatus = result.fallbackEligible ? 'eligible' : 'not-required';
  return {
    attempted: true,
    status: record.reconstructionStatus,
    fallbackEligible: result.fallbackEligible,
    result,
  };
}

export function applyValidatedSpans({ validation, targets }) {
  if (!validation?.valid) return invalid('invalid-marker-output');
  if (!Array.isArray(targets) || targets.length !== validation.spans.size) return invalid('target-map-mismatch');
  const byId = new Map(targets.map(target => [String(target.id), target]));
  if (byId.size !== targets.length) return invalid('duplicate-target-id');
  for (const [id, value] of validation.spans) {
    const target = byId.get(id);
    if (!target?.node || target.node.nodeType !== 3 || !target.node.isConnected || target.node.nodeValue !== target.original || !value.trim()) {
      return invalid('stale-empty-or-invalid-target');
    }
  }
  const originals = targets.map(({ node }) => node.nodeValue);
  try {
    targets.forEach(target => { target.node.nodeValue = validation.spans.get(String(target.id)); });
  } catch (error) {
    targets.forEach((target, index) => { target.node.nodeValue = originals[index]; });
    return { ...invalid('write-failed-rolled-back'), error: error.message };
  }
  return { applied: true, originals, fallbackEligible: false };
}

export function restoreValidatedSpans(targets, originals) {
  if (!Array.isArray(targets) || !Array.isArray(originals) || targets.length !== originals.length || targets.some(({ node }) => !node?.isConnected)) {
    return { restored: false, reason: 'restore-target-invalid' };
  }
  try {
    targets.forEach(({ node }, index) => { node.nodeValue = originals[index]; });
    return { restored: targets.every(({ node }, index) => node.nodeValue === originals[index]) };
  } catch {
    return { restored: false, reason: 'restore-write-failed' };
  }
}
