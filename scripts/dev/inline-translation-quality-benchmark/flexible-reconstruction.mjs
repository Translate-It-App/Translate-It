const rejected = reason => ({ applied: false, reason, fallbackEligible: true });
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function translatedTopology(items, byId) {
  return items.map(item => 'text' in item
    ? { kind: 'text', text: item.text }
    : { kind: 'element', id: item.id, tag: byId.get(item.id)?.tag, children: translatedTopology(item.children, byId) });
}

function elementIds(items, result = []) {
  for (const item of items) if (item.kind === 'element') {
    result.push(item.id);
    elementIds(item.children, result);
  }
  return result;
}

function textValue(text, protectedSlots, decodeEntities, allowProtected = true) {
  const exact = protectedSlots.find(slot => slot.token === text);
  if (exact) {
    if (!allowProtected) throw new Error('protected-insertion-boundary');
    return exact.original;
  }
  if (protectedSlots.some(slot => text.includes(slot.token))) throw new Error('modified-protected-boundary');
  return decodeEntities ? decodeSerializedText(text) : text;
}

function assertInsertionSafe(parent, protectedRoots) {
  if (parent?.nodeType !== 1 || voidTags.has(parent.localName)
      || protectedRoots.some(node => node === parent || node.contains(parent) || parent.contains(node))) {
    throw new Error('unsupported-insertion-context');
  }
}

function textRun(source, translated, mode, entries, protectedSet, protectedRoots, parent, before, protectedSlots, decodeEntities) {
  if (source.length === 0) {
    if (translated.length) {
      if (mode !== 'R2') throw new Error('r1-insertion-forbidden');
      assertInsertionSafe(parent, protectedRoots);
      entries.push(...translated.map(item => ({
        parent, before, value: textValue(item.text, protectedSlots, decodeEntities, false),
      })));
    }
    return;
  }
  if (mode === 'R1' && translated.length > source.length) throw new Error('r1-insertion-forbidden');
  if (mode === 'R2' && translated.length > source.length && source.some(item => protectedSet.has(item.node))) {
    throw new Error('protected-insertion-boundary');
  }
  const protectedByToken = new Map(protectedSlots.map(slot => [slot.token, slot]));
  const mapped = source.map((item, index) => {
    const result = translated[index] ?? { text: '' };
    const protectedSlot = protectedByToken.get(result.text);
    if (protectedSlot && protectedSlot.node !== item.node) throw new Error('protected-slot-mismatch');
    return textValue(result.text, protectedSlots, decodeEntities);
  });
  source.forEach((item, index) => {
    entries.push({ node: item.node, value: mapped[index] });
  });
  if (translated.length > source.length) assertInsertionSafe(source.at(-1).node.parentNode, protectedRoots);
  for (const item of translated.slice(source.length)) entries.push({
    parent: source.at(-1).node.parentNode,
    before,
    value: textValue(item.text, protectedSlots, decodeEntities, false),
  });
}

const decodeSerializedText = value => value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#\d+|#x[\da-f]+);/giu, entity => {
  const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': '\u00a0' };
  if (named[entity.toLowerCase()] !== undefined) return named[entity.toLowerCase()];
  const numeric = entity.match(/^&#(x[\da-f]+|\d+);$/iu)?.[1];
  if (!numeric) return entity;
  const point = numeric[0].toLowerCase() === 'x' ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
  return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
});

function planChildren(source, translated, mode, entries, protectedSet, protectedRoots, parent, protectedSlots, decodeEntities) {
  const sourceElements = source.filter(item => item.kind === 'element');
  const translatedElements = translated.filter(item => item.kind === 'element');
  if (sourceElements.length !== translatedElements.length
      || sourceElements.some((item, index) => item.id !== translatedElements[index].id || item.tag !== translatedElements[index].tag)) {
    throw new Error('element-topology-mismatch');
  }
  let sourceIndex = 0, translatedIndex = 0;
  for (let index = 0; index <= sourceElements.length; index++) {
    const sourceEnd = index === sourceElements.length ? source.length : source.indexOf(sourceElements[index], sourceIndex);
    const translatedEnd = index === translatedElements.length ? translated.length : translated.indexOf(translatedElements[index], translatedIndex);
    const sourceRun = source.slice(sourceIndex, sourceEnd);
    const translatedRun = translated.slice(translatedIndex, translatedEnd);
    if (sourceRun.some(item => item.kind !== 'text') || translatedRun.some(item => !('text' in item))) {
      throw new Error('ambiguous-text-placement');
    }
    textRun(sourceRun, translatedRun, mode, entries, protectedSet, protectedRoots, parent, sourceElements[index]?.node ?? null, protectedSlots, decodeEntities);
    if (index < sourceElements.length) {
      const elementStart = entries.length;
      planChildren(sourceElements[index].children, translatedElements[index].children, mode, entries, protectedSet, protectedRoots, sourceElements[index].node, protectedSlots, decodeEntities);
      if (hasMeaningfulSource(sourceElements[index].children)
          && !entries.slice(elementStart).some(entry => /\S/u.test(entry.value))) {
        throw new Error('lost-inline-content');
      }
      sourceIndex = sourceEnd + 1;
      translatedIndex = translatedEnd + 1;
    }
  }
}

function hasMeaningfulSource(items) {
  return items.some(item => item.kind === 'text'
    ? /\S/u.test(item.node.nodeValue)
    : hasMeaningfulSource(item.children));
}

function collectText(root) {
  const result = [];
  const walk = node => {
    for (const child of node.childNodes) child.nodeType === 3 ? result.push(child) : child.nodeType === 1 && walk(child);
  };
  walk(root);
  return result;
}

function topologyStillMatches(parent, expected) {
  const children = [...parent.childNodes];
  if (children.length !== expected.length) return false;
  return expected.every((item, index) => {
    const child = children[index];
    if (item.kind === 'text') return child === item.node && child.nodeType === 3;
    return child === item.node && child.nodeType === 1 && child.localName === item.tag
      && topologyStillMatches(child, item.children);
  });
}

export function applyFlexiblePolicy({ mode, validation, root, targets = [], protectedNodes = [], signal }) {
  if (signal?.aborted) return rejected('cancelled');
  if (!['R1', 'R2'].includes(mode)) return rejected('unknown-policy');
  const markerSafe = validation?.markerValid === true
    || (validation?.markerValid === undefined && validation?.valid === true);
  const textSlotOnly = (validation.errors ?? []).length > 0
    && validation.errors.every(error => ['whitespace-slot-changed', 'ambiguous-text-segmentation', 'text-slot-mismatch',
      'tag-text-slot-mismatch', 'tag-count-mismatch', 'tag-whitespace-mismatch'].includes(error));
  if (!markerSafe || !(validation?.valid || validation.structuralValidity || textSlotOnly || validation?.tree)
      || validation?.anchorValidation === 'unsafe' || validation?.anchorValidation === 'ambiguous'
      || validation?.errors?.includes('repeated-tag-association-ambiguity')
      || !root?.isConnected || !validation.expectedTopology || !validation.tree) {
    return rejected(validation?.errors?.includes('repeated-tag-association-ambiguity')
      ? 'repeated-tag-association-ambiguity' : 'invalid-validation-or-detached-root');
  }
  if (protectedNodes.some(({ node, original }) => !node?.isConnected || node.textContent !== original)) {
    return rejected('protected-content-changed');
  }
  if (!topologyStillMatches(root, validation.expectedTopology)) return rejected('changed-element-topology');
  const byId = new Map();
  const gather = items => items.forEach(item => {
    if (item.kind === 'element') { byId.set(item.id, item); gather(item.children); }
  });
  gather(validation.expectedTopology);
  const translated = translatedTopology(validation.tree.children, byId);
  const protectedSet = new Set(protectedNodes.flatMap(({ node }) => collectText(node)));
  const protectedRoots = protectedNodes.map(({ node }) => node);
  const entries = [];
  try {
    if (elementIds(validation.expectedTopology).join('|') !== elementIds(translated).join('|')) {
      throw new Error('element-association-mismatch');
    }
    planChildren(validation.expectedTopology, translated, mode, entries, protectedSet, protectedRoots, root,
      validation.protectedSlots ?? [], validation.decodeEntities);
    if (collectText(root).some(node => /\S/u.test(node.nodeValue))
        && !entries.some(entry => /\S/u.test(entry.value))) throw new Error('lost-translatable-content');
  } catch (error) { return rejected(error.message); }
  const originalText = collectText(root);
  if (originalText.length !== targets.length || originalText.some((node, i) =>
    node !== targets[i]?.node || !node.isConnected || node.nodeValue !== targets[i].original)) {
    return rejected('stale-target');
  }
  if (entries.filter(entry => entry.node).some(entry => protectedSet.has(entry.node) && entry.value !== entry.node.nodeValue)) {
    return rejected('protected-content-would-change');
  }
  const originals = originalText.map(node => node.nodeValue);
  const inserted = [];
  try {
    entries.filter(entry => entry.node).forEach(entry => { entry.node.nodeValue = entry.value; });
    for (const entry of entries.filter(entry => entry.parent).reverse()) {
      const node = root.ownerDocument.createTextNode(entry.value);
      entry.parent.insertBefore(node, entry.before);
      inserted.push(node);
    }
    const expectedText = entries.filter(entry => entry.node || entry.parent).map(entry => entry.value).join('');
    if (root.textContent !== expectedText) throw new Error('visible-text-mismatch');
  } catch (error) {
    inserted.forEach(node => node.remove());
    originalText.forEach((node, index) => { node.nodeValue = originals[index]; });
    return { ...rejected('write-failed-rolled-back'), error: error.message };
  }
  return { applied: true, targets: originalText, originals, inserted,
    mapping: entries.map(entry => ({ node: entry.node ?? null, value: entry.value, inserted: Boolean(entry.parent) })),
    fallbackEligible: false };
}

export function restoreFlexible(result) {
  if (!result?.applied || result.targets.length !== result.originals.length
      || [...result.targets, ...result.inserted].some(node => !node?.isConnected)) return { restored: false };
  try {
    result.inserted.forEach(node => node.remove());
    result.targets.forEach((node, index) => { node.nodeValue = result.originals[index]; });
    return { restored: result.targets.every((node, index) => node.nodeValue === result.originals[index])
      && result.inserted.every(node => !node.isConnected) };
  } catch { return { restored: false }; }
}
