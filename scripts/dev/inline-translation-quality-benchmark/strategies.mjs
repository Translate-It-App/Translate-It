import { collectTextNodes } from '../../../src/features/element-selection/core/DomTranslatorUtils.js';
import { inspectPairedOutput, inspectTagOutput, validateAnchorTopology, validateMarkedTopology } from './reconstruction.mjs';

const escapeText = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function withoutAttributes(node, protectedByNode) {
  if (node.nodeType === 3) return protectedByNode.get(node)?.token ?? escapeText(node.nodeValue);
  if (node.nodeType !== 1) return '';
  const tag = node.localName.toLowerCase();
  return voidTags.has(tag) ? `<${tag}>` : `<${tag}>${[...node.childNodes].map(child => withoutAttributes(child, protectedByNode)).join('')}</${tag}>`;
}

function markerTokens(source, style) {
  let nonce = 'BENCH';
  while (source.includes(nonce)) nonce += '_X';
  return {
    nonce,
    open: id => style === 'paired' ? `[[${nonce}:${id}:OPEN]]` : `__${nonce}TAG${id}__`,
    close: id => style === 'paired' ? `[[${nonce}:${id}:CLOSE]]` : `__END${nonce}TAG${id}__`,
  };
}

function markedContent(paragraph, style, protectedByNode) {
  const source = eligibleSource(paragraph);
  const tokens = markerTokens(source, style);
  const markers = [];
  let next = 0;
  const render = node => {
    if (node.nodeType === 3) return protectedByNode.get(node)?.token ?? (style === 'placeholder' ? node.nodeValue : escapeText(node.nodeValue));
    if (node.nodeType !== 1) return '';
    const id = ++next;
    markers.push(id);
    const inside = [...node.childNodes].map(render).join('');
    return `${tokens.open(id)}${inside}${tokens.close(id)}`;
  };
  return { input: [...paragraph.childNodes].map(render).join(''), markers, nonce: tokens.nonce };
}

function protectedTextSlots(paragraph) {
  let nonce = 'BENCHOPAQUE';
  while ((paragraph.textContent ?? '').includes(nonce)) nonce += '_X';
  const slots = [];
  const visit = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.parentElement?.closest('code,[translate="no"]')) {
        const token = `§§${nonce}_${slots.length + 1}§§`;
        slots.push({ node: child, original: child.nodeValue, token });
      } else if (child.nodeType === Node.ELEMENT_NODE) visit(child);
    }
  };
  visit(paragraph);
  return slots;
}

function validationClone(paragraph, protectedSlots) {
  const clone = paragraph.cloneNode(true);
  const sourceTexts = [];
  const cloneTexts = [];
  const walk = (node, target) => {
    for (let index = 0; index < node.childNodes.length; index++) {
      const child = node.childNodes[index];
      const targetChild = target.childNodes[index];
      if (child.nodeType === Node.TEXT_NODE) {
        sourceTexts.push(child);
        cloneTexts.push(targetChild);
      } else walk(child, targetChild);
    }
  };
  walk(paragraph, clone);
  for (const slot of protectedSlots) {
    const index = sourceTexts.indexOf(slot.node);
    if (index >= 0) cloneTexts[index].nodeValue = slot.token;
  }
  return clone;
}

function eligibleSource(paragraph) {
  const clone = paragraph.cloneNode(true);
  clone.querySelectorAll('code,[translate="no"]').forEach(node => node.remove());
  return clone.textContent ?? '';
}

export function createStrategyInput(strategy, root, paragraph) {
  if (!['A', 'C', 'D', 'E', 'F'].includes(strategy)) throw new TypeError(`Unknown strategy: ${strategy}`);
  if (!root || !paragraph || (root !== paragraph && !root.contains?.(paragraph))) throw new TypeError('paragraph must belong to root');
  const source = eligibleSource(paragraph);
  if (strategy === 'A') return { strategy, input: source, markers: [], source, units: [source] };
  if (strategy === 'C') {
    const units = collectTextNodes(paragraph).map(item => item.text);
    return { strategy, input: units.join('\n'), markers: [], source, units };
  }
  if (strategy === 'D') {
    const protectedSlots = protectedTextSlots(paragraph);
    const protectedByNode = new Map(protectedSlots.map(slot => [slot.node, slot]));
    const input = [...paragraph.childNodes].map(node => withoutAttributes(node, protectedByNode)).join('');
    return {
      strategy, input, markers: [], source, target: paragraph,
      validationTarget: validationClone(paragraph, protectedSlots), protectedSlots,
    };
  }
  const protectedSlots = protectedTextSlots(paragraph);
  const protectedByNode = new Map(protectedSlots.map(slot => [slot.node, slot]));
  const marked = markedContent(paragraph, strategy === 'E' ? 'paired' : 'placeholder', protectedByNode);
  const literalMarkup = [...source.matchAll(/<\/?[a-z][^>]*>/giu)].map(match => match[0]);
  return { strategy, input: marked.input, markers: marked.markers, nonce: marked.nonce, source, target: paragraph, protectedSlots, literalMarkup };
}

export function parseStrategyOutput(strategyInput, output) {
  const { strategy, markers = [], nonce } = strategyInput;
  if (strategy === 'D') {
    const result = inspectTagOutput(output, strategyInput.validationTarget, strategyInput.protectedSlots);
    const describe = node => [...node.childNodes].map(child => child.nodeType === 3
      ? { kind: 'text', node: child }
      : { kind: 'element', id: child.getAttribute('data-benchmark-id'), tag: child.localName,
        node: child, children: describe(child) });
    let next = 0;
    const bind = (source, parsed) => {
      const sourceElements = source.filter(item => item.kind === 'element');
      const parsedElements = parsed.filter(item => item.tag);
      sourceElements.forEach((item, index) => {
        const found = parsedElements[index];
        if (found && found.tag === item.tag) {
          item.id = String(++next);
          found.id = item.id;
          bind(item.children, found.children);
        }
      });
    };
    const expectedTopology = describe(strategyInput.target);
    bind(expectedTopology, result.tree?.children ?? []);
    const repeatedTagAssociation = items => {
      const tags = items.filter(item => item.kind === 'element').map(item => item.tag);
      return new Set(tags).size !== tags.length || items.filter(item => item.kind === 'element').some(item => repeatedTagAssociation(item.children));
    };
    const hasRepeatedTagAssociation = repeatedTagAssociation(expectedTopology);
    const errors = hasRepeatedTagAssociation
      ? [...result.errors, 'repeated-tag-association-ambiguity'] : result.errors;
    const anchorValidation = hasRepeatedTagAssociation ? 'ambiguous'
      : result.tree && validateAnchorTopology(expectedTopology, result.tree.children) ? 'safe' : 'unsafe';
    return { ...result, valid: result.valid && !hasRepeatedTagAssociation,
      structuralValidity: result.structuralValidity, parsedTreeAvailable: Boolean(result.tree),
      anchorValidation, expectedTopology,
      errors, markerValid: !errors.some(error => !['ambiguous-text-segmentation', 'tag-text-slot-mismatch',
        'tag-count-mismatch', 'lost-translatable-content', 'tag-whitespace-mismatch'].includes(error)),
      text: String(output), protectedSlots: strategyInput.protectedSlots, decodeEntities: true };
  }
  if (strategy !== 'E' && strategy !== 'F') return { valid: true, text: String(output), errors: [] };
  if (!nonce) return { valid: false, text: String(output), errors: ['missing-marker-namespace'], markerSurvival: false };
  const result = inspectPairedOutput(output, markers, nonce, strategy === 'F' ? 'placeholder' : 'paired', strategy === 'F' ? strategyInput.literalMarkup : []);
  const structural = validateMarkedTopology({
    validation: { ...result, protectedSlots: strategyInput.protectedSlots, decodeEntities: strategy === 'E' },
    output: String(output), root: strategyInput.target, protectedSlots: strategyInput.protectedSlots,
  });
  return { ...structural, text: String(output).replace(result.pattern, '') };
}
