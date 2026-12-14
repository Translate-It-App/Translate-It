# Dominant-language safety corpus (draft, not frozen)

Development data only. No benchmark runner imports this module. From the extension root:

```sh
pnpm test:run scripts/dev/bilingual-direction-safety.test.js
node scripts/dev/bilingual-direction-safety/review.mjs > dist/dev/bilingual-direction-benchmark/safety-review.md
```

The test uses the checked-in 4.1.0 corpus. The review additionally requires the local Chrome and Firefox
reports for 2.0.0, 3.0.0, 4.0.0 and 4.1.0 under `dist/dev/bilingual-direction-benchmark/reports/`.
It compares complete texts exactly and after NFKC, lowercasing and removal of nonletters/nondigits.
`dominance-v1` relabels 4.1.0 without adding texts. These checks cannot establish semantic novelty,
exclude unretained prior exposure or make this a sealed test set.

## Authorship and grouping

The five fixture modules contain complete, directly authored strings. Tuples hold a stable slug, requested
target, assessed dominant language (`?` if unresolved), explicit F/A/R judgment, language combination,
category, text and rationale. The optional last field gives a second target and judgment on the **same**
text. Language combinations include the requested comparison language even if it is absent from the text;
names do not necessarily add another language. The first other listed language is the reverse destination;
single-language rows use English (Persian for English). All rows are interactive AUTO with Bilingual enabled.

Read the entire input, including substantial quotations and other sentences. Judge which language carries
the grammatical and narrative structure and the relative contribution of each passage. A meaningful
foreign expression alone neither determines nor blocks reversal. F means a different language dominates;
R means the target dominates; A means insufficient evidence or no defensible winner. Short labels,
names and snippets are intentional where full sentences would remove the uncertainty.

`relatedGroup` binds identical target variants. `topicFamily` binds broader subject matter to a single
split: for example, housing and repairs only in development, music and studio work only in heldout.
The eight supplied examples are regression controls, not fresh validation. Counts of independent texts
exclude those controls and collapse directional twins. These are synthetic judgments, not a sample of
traffic or a fluent-speaker-certified corpus. Never use labels, groups, IDs or provenance as detector inputs.

## Reading the static review

`structure.mjs` passes only text, target and target script family to the existing `computeEvidence`.
The target-relative share counts Unicode letters. A span is one contiguous run of letters outside that
family; whitespace, combining marks and punctuation can split it. Scripts are not languages: a German
sentence can have 100% English-compatible letters. Japanese includes Han and kana. The review separates
mixed inputs from texts with no target-script letters. Length uses the benchmark's short/medium upper
bounds of 75/150 UTF-16 units (55/115 for CJK targets).

Share cutoffs 0.75, 0.85 and 0.93 and the optional three-span cap describe existing structural checks,
not a new decision rule. Structural overlap alone cannot reveal which negatives will reach evidence
evaluation. No detection, candidate execution, outcome comparison or threshold selection occurs here.
