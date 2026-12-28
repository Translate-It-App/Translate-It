import { createStrategyInput, parseStrategyOutput } from './strategies.mjs';
import { reconstructValidatedOutput, restoreValidatedSpans } from './reconstruction.mjs';

function textTargets(root) {
  const nodes = [];
  const walk = node => {
    for (const child of node.childNodes) child.nodeType === 3 ? nodes.push(child) : walk(child);
  };
  walk(root);
  return nodes.map((node, index) => ({ id: String(index + 1), node, original: node.nodeValue }));
}

function snapshot(root) {
  return {
    html: root.innerHTML,
    targets: textTargets(root),
    elements: [...root.querySelectorAll('*')].map(node => ({
      node,
      attributes: [...node.attributes].map(({ name, value }) => [name, value]),
    })),
  };
}

function sameDOM(root, before) {
  const elements = [...root.querySelectorAll('*')];
  return root.innerHTML === before.html
    && elements.length === before.elements.length
    && before.elements.every((item, index) => elements[index] === item.node
      && JSON.stringify([...item.node.attributes].map(({ name, value }) => [name, value])) === JSON.stringify(item.attributes))
    && before.targets.every(({ node, original }) => node.nodeValue === original);
}

export function evaluateReplayEntry(run, fixture, document) {
  if (!fixture) return { status: 'unsupported', reason: 'fixture-not-found' };
  const root = document.createElement('main');
  root.innerHTML = fixture.html;
  const paragraph = root.querySelector(fixture.targetSelector);
  const input = createStrategyInput(run.strategy, root, paragraph);
  const beforeValidation = snapshot(paragraph);
  if (input.input !== run.input) {
    return {
      status: 'excluded-input-mismatch',
      inputMatches: false,
      markerSurvival: 'not-evaluated',
      reconstructionAttempted: false,
      reconstruction: 'not-attempted',
      restoration: 'not-attempted',
      domUnchanged: sameDOM(paragraph, beforeValidation),
    };
  }

  const output = run.output.join('');
  const validation = parseStrategyOutput(input, output);
  const markerSurvival = input.markers.length
    ? validation.markerSurvival === true ? 'survived' : 'invalid'
    : 'not-applicable';
  const result = {
    status: validation.valid ? 'structurally-valid' : 'structurally-invalid',
    inputMatches: true,
    errors: validation.errors,
    markerSurvival,
    output,
  };
  if (!['D', 'E', 'F'].includes(run.strategy)) {
    return { ...result, reconstruction: 'not-applicable', restoration: 'not-applicable' };
  }
  if (!validation.valid) {
    return {
      ...result,
      reconstructionAttempted: false,
      reconstruction: 'not-attempted',
      restoration: 'not-attempted',
      domUnchanged: sameDOM(paragraph, beforeValidation),
    };
  }

  document.body.append(root);
  const before = snapshot(paragraph);
  const protectedNodes = [...paragraph.querySelectorAll('code,[translate="no"]')]
    .map(node => ({ node, original: node.textContent }));
  const reconstructionAttempted = true;
  const reconstruction = reconstructValidatedOutput({
    validation, output, root: paragraph, targets: before.targets, protectedNodes,
  });
  if (!reconstruction.applied) {
    const domUnchanged = sameDOM(paragraph, before);
    root.remove();
    return {
      ...result,
      reconstructionAttempted,
      reconstruction: `rejected-${reconstruction.reason}`,
      restoration: 'not-attempted',
      domUnchanged,
    };
  }
  const identityAttributesPreservedDuringApplication = [...paragraph.querySelectorAll('*')].length === before.elements.length
    && before.elements.every((item, index) => [...paragraph.querySelectorAll('*')][index] === item.node
      && JSON.stringify([...item.node.attributes].map(({ name, value }) => [name, value])) === JSON.stringify(item.attributes));
  const restored = restoreValidatedSpans(reconstruction.targets, reconstruction.originals);
  const exactRestoration = restored.restored && sameDOM(paragraph, before);
  root.remove();
  return {
    ...result,
    reconstructionAttempted,
    reconstruction: 'success',
    identityAttributesPreservedDuringApplication,
    restoration: restored.restored ? 'complete' : 'failed',
    exactRestoration,
  };
}
