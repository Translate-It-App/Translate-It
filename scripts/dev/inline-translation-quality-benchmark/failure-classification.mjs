import { createStrategyInput, parseStrategyOutput } from './strategies.mjs';

const categories = [
  'missing-markers', 'modified-markers', 'duplicate-markers', 'unknown-markers',
  'invalid-nesting', 'reordered-inline-elements', 'missing-leading-text-slot',
  'missing-trailing-text-slot', 'missing-intermediate-text-slot',
  'newly-required-text-slot', 'whitespace-only-differences', 'punctuation-relocation',
  'protected-token-corruption', 'ambiguous-formatting-associations',
  'unsupported-original-topology', 'unsupported-parsing', 'provider-or-transport-failure',
  'skipped-rate-limited',
];

export function classifyFailure(run, fixture, document) {
  const skipped = run.status === 'skipped-rate-limited';
  const outputAvailable = run.status === 'complete' && Array.isArray(run.output);
  const result = { ...run, categories: [], validationErrors: [], outputAvailable, attempted: !skipped, skipped };
  if (skipped) {
    result.categories.push('skipped-rate-limited');
    return result;
  }
  if (!outputAvailable) {
    result.categories.push('provider-or-transport-failure');
    return result;
  }
  const root = document.createElement('main');
  root.innerHTML = fixture.html;
  const paragraph = root.querySelector(fixture.targetSelector);
  const input = createStrategyInput(run.strategy, root, paragraph);
  if (input.input !== run.input) {
    result.categories.push('ambiguous-formatting-associations');
    result.validationErrors = ['input-mismatch'];
    return result;
  }
  const output = run.output.join('');
  const validation = parseStrategyOutput(input, output);
  result.validationErrors = validation.errors ?? [];
  const errors = new Set(result.validationErrors);
  const add = (condition, category) => { if (condition) result.categories.push(category); };
  const markerEdges = validation.markerEdges;
  const expectedIds = validation.expectedIds;
  const hasMarkerCounts = markerEdges && Array.isArray(expectedIds);
  add(hasMarkerCounts
    ? expectedIds.some(id => (markerEdges[id]?.OPEN ?? 0) === 0 || (markerEdges[id]?.CLOSE ?? 0) === 0)
    : [...errors].some(error => /missing.*marker/u.test(error)), 'missing-markers');
  add(errors.has('modified-markers'), 'modified-markers');
  add(hasMarkerCounts
    ? expectedIds.some(id => (markerEdges[id]?.OPEN ?? 0) > 1 || (markerEdges[id]?.CLOSE ?? 0) > 1)
    : errors.has('duplicate-marker'), 'duplicate-markers');
  add(errors.has('unexpected-marker') || errors.has('unknown-markers'), 'unknown-markers');
  add(errors.has('invalid-nesting') || errors.has('malformed-or-nested-markers') || errors.has('invalid-tag-nesting'), 'invalid-nesting');
  add(errors.has('reordered-markers') || errors.has('marker-association-mismatch') || errors.has('tag-topology-mismatch'), 'reordered-inline-elements');
  add(errors.has('unsupported-original-topology'), 'unsupported-original-topology');
  add([...errors].some(error => /protected/u.test(error)), 'protected-token-corruption');
  add([...errors].some(error => /ambiguous-text-segmentation|text-slot-mismatch|tag-count-mismatch|tag-text-slot-mismatch|repeated-tag-association-ambiguity/u.test(error)), 'ambiguous-formatting-associations');
  if (validation.tree) {
    const sourceElements = [...paragraph.querySelectorAll('*')];
    const sourceIds = new Map(sourceElements.map((element, index) => [element, String(index + 1)]));
    const assignDIds = (sourceParent, translatedParent) => {
      const sourceAnchors = [...sourceParent.children];
      const translatedAnchors = translatedParent.children.filter(node => !('text' in node));
      if (sourceAnchors.length !== translatedAnchors.length) return false;
      for (let index = 0; index < sourceAnchors.length; index++) {
        const sourceNode = sourceAnchors[index];
        const translatedNode = translatedAnchors[index];
        if (sourceNode.localName !== translatedNode.tag || !assignDIds(sourceNode, translatedNode)) return false;
         translatedNode.id = sourceIds.get(sourceNode);
      }
      return true;
    };
    const unsupported = run.strategy === 'D' && !assignDIds(paragraph, validation.tree);
    if (unsupported) add(true, 'unsupported-parsing');
    else {
      const inspectSlots = (sourceParent, translatedParent) => {
        const sourceChildren = [...sourceParent.childNodes];
        const translatedChildren = translatedParent.children;
        const sourceElements = sourceChildren.filter(node => node.nodeType === 1);
        let sourceIndex = 0;
        let translatedIndex = 0;
        let anchorIndex = 0;
        while (sourceIndex < sourceChildren.length || translatedIndex < translatedChildren.length) {
          let sourceGap = 0;
          let translatedGap = 0;
          while (sourceChildren[sourceIndex]?.nodeType === 3) { sourceGap++; sourceIndex++; }
          while (translatedChildren[translatedIndex] && 'text' in translatedChildren[translatedIndex]) { translatedGap++; translatedIndex++; }
          const sourceHasText = sourceGap > 0;
          const translatedHasText = translatedGap > 0;
          if (sourceHasText && !translatedHasText) {
            add(anchorIndex === 0, 'missing-leading-text-slot');
            add(anchorIndex === sourceElements.length, 'missing-trailing-text-slot');
            add(anchorIndex > 0 && anchorIndex < sourceElements.length, 'missing-intermediate-text-slot');
          }
          if (!sourceHasText && translatedHasText) add(true, 'newly-required-text-slot');
          if (sourceIndex === sourceChildren.length && translatedIndex === translatedChildren.length) break;
          const sourceNode = sourceChildren[sourceIndex];
          const translatedNode = translatedChildren[translatedIndex];
          if (!sourceNode || sourceNode.nodeType !== 1 || !translatedNode || 'text' in translatedNode
            || sourceIds.get(sourceNode) !== String(translatedNode.id ?? '')) {
            if (run.strategy === 'D') add(true, 'unsupported-parsing');
            return;
          }
          inspectSlots(sourceNode, translatedNode);
          sourceIndex++;
          translatedIndex++;
          anchorIndex++;
        }
      };
      inspectSlots(paragraph, validation.tree);
    }
  } else if (run.strategy === 'D') add(true, 'unsupported-parsing');
  add([...errors].some(error => /whitespace/u.test(error)), 'whitespace-only-differences');
  if (!result.categories.length && !validation.valid) result.categories.push('ambiguous-formatting-associations');
  if (validation.valid) result.categories.push('structurally-valid');
  return result;
}

export function summarizeFailures(records) {
  const counts = Object.fromEntries([...categories, 'structurally-valid'].map(category => [
    category, records.filter(record => record.categories.includes(category)).length,
  ]));
  const examples = Object.fromEntries(Object.keys(counts).map(category => [
    category, records.filter(record => record.categories.includes(category)).slice(0, 3).map(record => ({
      provider: record.provider, fixture: record.fixture, strategy: record.strategy,
      status: record.status, errors: record.validationErrors,
      output: record.output?.join('').slice(0, 220) ?? null,
    })),
  ]));
  return {
    total: records.length,
    attempted: records.filter(record => record.attempted !== false).length,
    skipped: records.filter(record => record.skipped === true).length,
    counts,
    examples,
    records,
  };
}
