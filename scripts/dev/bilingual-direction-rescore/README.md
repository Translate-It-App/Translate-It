# Dominant-language reassessment v1

From the extension root, run `node scripts/dev/bilingual-direction-rescore/rescore.mjs`.
Requires the original local 4.1.0 `dist/dev/bilingual-direction-benchmark/reports/{chrome,firefox}.json`.
The script checks the frozen build fingerprints, exact input file hashes, row alignment and decision consistency.
It uses only the frozen `scoreCandidate` scorer and recorded decisions, not candidate evaluation or detection.
Per-browser Markdown and JSON go to `dist/dev/bilingual-direction-benchmark/dominance-v1/`, outside `reports/`.
Run `pnpm test:run scripts/dev/bilingual-direction-rescore.test.js` without browser artifacts.

`dominance-v1.jsonl` contains one review per ID. The dedicated reviewers received complete texts, requested
targets and numeric positions, not original labels, candidate results or detector metadata. Regression controls
were reviewed individually. The original direction was joined afterward. This is an AI-assisted assessment
of synthetic language examples, not fluent-speaker validation or a newly sealed holdout.

Assess the whole utterance: which language supplies the grammar, events, instructions and surrounding context?
A quotation can be central, subordinate or balanced against its frame. Neither script nor meaningful content
alone decides. `dominantLanguage: null` means unresolved (`AMBIGUOUS`); `uncertainty: null` means no specific
reservation was recorded. The requested target determines direction only after language assessment.
Keep policy and baseline-preservation expectations unchanged. Do not edit this overlay in response to scores;
version future reviews separately.

Original and revised metrics use the same denominator conventions. Inspect the forward count before interpreting
false reversals. The split and overlapping subset tables must not be added together. The named single-span
families include both sides of each pair; the separate one-span subset uses captured span evidence, not labels.
