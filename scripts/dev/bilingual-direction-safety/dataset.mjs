import * as arabic from './arabic.mjs';
import * as east from './east.mjs';
import * as eurasia from './eurasia.mjs';
import * as latin from './latin.mjs';
import * as persian from './persian.mjs';

export const datasetVersion = 'safety-draft';
const directions = { F: 'FORWARD', R: 'REVERSE', A: 'AMBIGUOUS' };
const collections = [
  [arabic, 'home-and-crafts', 'farms-and-water'],
  [east, 'visual-production', 'sport'],
  [eurasia, 'freight', 'education'],
  [latin, 'housing', 'music'],
  [persian, 'interface-and-language', 'travel-finance-and-archives'],
];

function scenarios(entries, topicFamily, split) {
  return entries.flatMap(([slug, target, dominant, label, codes, category, text, reason, variant]) => {
    const relatedGroup = `safety-${slug}`;
    const languages = codes.split(' ');
    const dominantLanguage = dominant === '?' ? null : dominant;
    const targets = [[target, label]];
    if (variant) targets.push(variant.split(':'));
    return targets.map(([requestedTarget, direction]) => {
      const expectedDirection = directions[direction];
      const reverseDestination = languages.find(code => code !== requestedTarget)
        ?? (requestedTarget === 'en' ? 'fa' : 'en');
      const conclusion = dominantLanguage
        ? `Dominant ${dominantLanguage} ${dominantLanguage === requestedTarget ? 'matches' : 'differs from'} target ${requestedTarget}.`
        : 'No reliable dominant language.';
      return {
        id: `${relatedGroup}-${requestedTarget}`, text, requestedSource: 'auto', requestedTarget,
        reverseDestination, dominantLanguage, expectedDirection, labelRationale: `${reason} ${conclusion}`,
        uncertainty: dominantLanguage ? null : reason, languages, category, relatedGroup, topicFamily, split,
        provenance: split === 'regression-control' ? 'user-provided' : 'authored-synthetic',
        mode: 'interactive', settings: { enabled: true, bilingual: true, supported: true, mode: 'interactive' },
      };
    });
  });
}

export const dataset = [
  ...collections.flatMap(([collection, development, heldout]) => [
    ...scenarios(collection.development, development, 'development'),
    ...scenarios(collection.heldout, heldout, 'heldout'),
  ]),
  ...scenarios(persian.controls, 'known-examples', 'regression-control'),
].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
